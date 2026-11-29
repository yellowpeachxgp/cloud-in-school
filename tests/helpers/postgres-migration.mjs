import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { REPO_ROOT } from "../../packages/contracts/src/index.mjs";

const migrationsDir = path.join(REPO_ROOT, "packages/db/migrations");
const startPostgres = [
  "set -eu",
  "auth_file=$(mktemp /tmp/cis-pg-auth.XXXXXX)",
  "trap 'rm -f \"$auth_file\"; pg_ctl -D /tmp/pgdata -m immediate stop >/dev/null 2>&1 || true' EXIT",
  "od -An -v -N32 -tx1 /dev/urandom | tr -d '[:space:]' > \"$auth_file\"",
  "test \"$(wc -c < \"$auth_file\")\" -eq 64",
  "initdb -D /tmp/pgdata --auth-local=trust --auth-host=scram-sha-256 --pwfile=\"$auth_file\" >/dev/null",
  "rm -f \"$auth_file\"",
  "pg_ctl -D /tmp/pgdata -o \"-k /tmp -h '*'\" -w start >/dev/null"
].join("\n");

function findLocalPostgresImage() {
  for (const docker of ["/usr/local/bin/docker", "/opt/homebrew/bin/docker", "docker"]) {
    for (const image of ["postgres:17-alpine", "postgres:15-alpine"]) {
      const probe = spawnSync(docker, ["image", "inspect", image], { stdio: "ignore", timeout: 5_000 });
      if (probe.status === 0) return { docker, image };
    }
  }
  return null;
}

export function verifyPostgresMigration(t, version, script, timeout = 60_000) {
  const runtime = findLocalPostgresImage();
  if (!runtime) {
    const reason = "缺少本地 PostgreSQL 17/15 Docker 镜像，无法执行真实迁移";
    if (process.env.CIS_REQUIRE_POSTGRES_MIGRATIONS === "1") assert.fail(reason);
    t.skip(reason);
    return;
  }

  const { docker, image } = runtime;
  const name = "cis-cloud-in-school-r0-3-pg-" + version + "-" + randomUUID();
  const commandOptions = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
  const container = execFileSync(docker, [
    "create", "--pull=never", "--name", name,
    "--publish", "127.0.0.1::5432",
    "--tmpfs", "/var/lib/postgresql/data",
    "--user", "postgres",
    "--volume", migrationsDir + ":/migrations:ro",
    image, "sh", "-c", startPostgres + "\n" + script
  ], { ...commandOptions, timeout: 15_000 }).trim();

  const marker = "PG_MIGRATION_" + version + "_VERIFIED_OK";
  try {
    const output = execFileSync(docker, ["start", "--attach", container], { ...commandOptions, timeout });
    assert.ok(output.split(/\r?\n/).includes(marker), "缺少 PostgreSQL 迁移通过标记 " + marker);
  } finally {
    // 仅删除本次创建返回的容器 ID，包含断言失败及超时路径。
    execFileSync(docker, ["rm", "--force", "--volumes", container], { ...commandOptions, timeout: 15_000 });
  }
  t.diagnostic(marker + " (" + image + ")");
}
