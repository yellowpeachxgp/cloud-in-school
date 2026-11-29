import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { REPO_ROOT } from "../../packages/contracts/src/index.mjs";

const migrationsDir = path.join(REPO_ROOT, "packages/db/migrations");
const ownerLabel = "cis.cloud-in-school.pg-migration-owner";
const containerIdPattern = /^[a-f0-9]{64}$/;
const cleanupWait = new Int32Array(new SharedArrayBuffer(4));
const startPostgres = [
  "set -eu",
  "initdb -D /tmp/pgdata --auth-local=trust --auth-host=reject >/dev/null",
  "trap 'pg_ctl -D /tmp/pgdata -m immediate stop >/dev/null 2>&1 || true' EXIT",
  "pg_ctl -D /tmp/pgdata -o \"-k /tmp -c listen_addresses=''\" -w start >/dev/null"
].join("\n");

export function postgresMigrationRuntime(t) {
  for (const docker of ["/usr/local/bin/docker", "/opt/homebrew/bin/docker", "docker"]) {
    for (const image of ["postgres:17-alpine", "postgres:15-alpine"]) {
      const probe = spawnSync(docker, ["image", "inspect", image], { stdio: "ignore", timeout: 5_000 });
      if (probe.status === 0) return { docker, image };
    }
  }
  const reason = "缺少本地 PostgreSQL 17/15 Docker 镜像，无法执行真实迁移";
  if (process.env.CIS_REQUIRE_POSTGRES_MIGRATIONS === "1") assert.fail(reason);
  t.skip(reason);
  return null;
}

function inspectOwnedContainer(run, name, owner, timedOut) {
  const format = '[{{json .Id}},{{json .Name}},{{json (index .Config.Labels "' + ownerLabel + '")}}]';
  // CLI 超时后，守护进程可能仍在登记容器。仅在名称尚未出现时短暂重查。
  for (const delay of timedOut ? [0, 100, 400, 1_000] : [0]) {
    if (delay) Atomics.wait(cleanupWait, 0, 0, delay);
    let identity;
    try {
      identity = JSON.parse(run(["container", "inspect", "--format", format, name]));
    } catch (error) {
      if (error.status === 1 && String(error.stderr).trimEnd().endsWith("No such container: " + name)) continue;
      throw error;
    }
    const [id, actualName, actualOwner] = identity;
    if (actualName !== "/" + name || actualOwner !== owner) return undefined;
    assert.match(id, containerIdPattern, "Docker inspect 未返回完整的容器 ID");
    return id;
  }
  return undefined;
}

export function runPostgresMigrationContainer({ docker, image }, version, script, timeout = 60_000, execute = execFileSync) {
  const name = "cis-cloud-in-school-r0-3-pg-" + version + "-" + randomUUID();
  const owner = randomUUID();
  const run = (args, limit = 15_000) => execute(docker, args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: limit
  });

  let container;
  let operationError;
  try {
    const created = run([
      "create", "--pull=never", "--name", name, "--label", ownerLabel + "=" + owner,
      "--network", "none",
      "--tmpfs", "/var/lib/postgresql/data",
      "--user", "postgres",
      "--volume", migrationsDir + ":/migrations:ro",
      image, "sh", "-c", startPostgres + "\n" + script
    ]).trim();
    assert.match(created, containerIdPattern, "Docker create 未返回完整的容器 ID");
    container = created;
    return run(["start", "--attach", container], timeout);
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    try {
      // 创建响应未返回 ID 时，确认精确名称和本次标签后也只按完整 ID 删除。
      const ownedId = container ?? inspectOwnedContainer(run, name, owner, operationError?.code === "ETIMEDOUT");
      if (ownedId) run(["rm", "--force", "--volumes", ownedId]);
    } catch (cleanupError) {
      if (operationError) throw new AggregateError([operationError, cleanupError], "迁移容器操作和清理均失败");
      throw cleanupError;
    }
  }
}

export function verifyPostgresMigration(t, version, script, timeout) {
  const runtime = postgresMigrationRuntime(t);
  if (!runtime) return;
  const output = runPostgresMigrationContainer(runtime, version, script, timeout);
  const marker = "PG_MIGRATION_" + version + "_VERIFIED_OK";
  assert.ok(output.split(/\r?\n/).includes(marker), "缺少 PostgreSQL 迁移通过标记 " + marker);
  t.diagnostic(marker + " (" + runtime.image + ")");
}
