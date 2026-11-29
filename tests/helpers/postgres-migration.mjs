import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../../packages/contracts/src/index.mjs";

const migrationsDir = path.join(REPO_ROOT, "packages/db/migrations");
const containerPrefix = "cis-cloud-in-school-r0-3-pg-";
const ownerLabel = "cis.cloud-in-school.pg-migration-owner";
const containerIdPattern = /^[a-f0-9]{64}$/;
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const pendingVerification = "pending-verification";
const startPostgres = [
  "set -eu",
  "initdb -D /tmp/pgdata --auth-local=trust --auth-host=reject >/dev/null",
  "trap 'pg_ctl -D /tmp/pgdata -m immediate stop >/dev/null 2>&1 || true' EXIT",
  "pg_ctl -D /tmp/pgdata -o \"-k /tmp -c listen_addresses=''\" -w start >/dev/null"
].join("\n");

export function runPostgresDockerCommand(command, args, { deadlineMs = 15_000, softWaitMs, onWait } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let softTimer;
    let deadlineTimer;
    function finish(callback, value) {
      if (settled) return;
      settled = true;
      clearTimeout(softTimer);
      clearTimeout(deadlineTimer);
      callback(value);
    }
    const child = execFile(command, args, { encoding: "utf8", killSignal: "SIGKILL" }, (error, stdout, stderr) => {
      if (error) {
        error.status = typeof error.code === "number" ? error.code : null;
        error.stderr = stderr;
        finish(reject, error);
      } else {
        finish(resolve, stdout);
      }
    });
    child.stdin?.end();
    if (onWait) softTimer = setTimeout(onWait, softWaitMs);
    deadlineTimer = setTimeout(() => {
      const error = Object.assign(new Error("Docker 命令超过 " + deadlineMs + " 毫秒硬截止"), { code: "ETIMEDOUT" });
      finish(reject, error);
      try {
        child.kill("SIGKILL");
      } catch (killError) {
        error.cause = killError;
      }
      // 子进程或继承了管道的进程仍未退出时，门禁也能结束。
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
    }, deadlineMs);
  });
}

export async function postgresMigrationRuntime(t) {
  for (const docker of ["/usr/local/bin/docker", "/opt/homebrew/bin/docker", "docker"]) {
    for (const image of ["postgres:17-alpine", "postgres:15-alpine"]) {
      try {
        await runPostgresDockerCommand(docker, ["image", "inspect", image], { deadlineMs: 5_000 });
        return { docker, image };
      } catch {
        // 继续尝试已有的 Docker 入口和镜像。
      }
    }
  }
  const reason = "缺少可用的本地 PostgreSQL 17/15 Docker 镜像或 Docker 未响应";
  if (process.env.CIS_REQUIRE_POSTGRES_MIGRATIONS === "1") assert.fail(reason);
  t.skip(reason);
  return null;
}

export function postgresMigrationReceiptRoot() {
  const campusRoot = process.env.CIS_CAMPUS_ROOT;
  if (campusRoot) {
    const branch = path.relative(path.join(campusRoot, "build", "cloud-in-school"), REPO_ROOT);
    if (branch && !path.isAbsolute(branch) && !branch.split(path.sep).includes("..")) {
      return path.join(campusRoot, "logs", "cloud-in-school", branch, "postgres-migration-receipts");
    }
  }
  return path.join(REPO_ROOT, ".data", "postgres-migration-receipts");
}

function isScopedContainerName(name, version) {
  const prefix = containerPrefix + version + "-";
  return typeof name === "string" && name.startsWith(prefix) && uuidPattern.test(name.slice(prefix.length));
}

function describeReceipt({ name, owner, state }) {
  return "name=" + name + " owner=" + owner + " state=" + state;
}

function retainReceipt(directory, version, receipt, ...errors) {
  const filename = receipt.owner + ".json";
  const file = path.join(directory, filename);
  let result;
  try {
    writeFileSync(file + ".tmp", JSON.stringify(receipt) + "\n", { flag: "wx", mode: 0o600, flush: true });
    renameSync(file + ".tmp", file);
    result = "收据=" + version + "/" + filename;
  } catch (error) {
    errors.push(error);
    result = "收据写入失败";
  }
  return new AggregateError(errors, "迁移容器待核对 " + describeReceipt(receipt) + " " + result);
}

async function inspectOwnedContainer(run, { name, owner }) {
  const format = '[{{json .Id}},{{json .Name}},{{json (index .Config.Labels "' + ownerLabel + '")}}]';
  const [id, actualName, actualOwner] = JSON.parse(await run(["container", "inspect", "--format", format, name]));
  if (actualName !== "/" + name || actualOwner !== owner) return undefined;
  assert.match(id, containerIdPattern, "Docker inspect 未返回完整的容器 ID");
  return id;
}

async function removeOwnedContainer(run, id) {
  try {
    await run(["rm", "--force", "--volumes", id]);
  } catch (error) {
    // 只有完整 ID 已有归属证据时，Docker 确认该 ID 已消失才算清理完成。
    if (error.status !== 1 || !String(error.stderr).trimEnd().endsWith("No such container: " + id)) throw error;
  }
}

async function recoverReceipts(run, directory, version) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    assert.ok(entry.isFile() && entry.name.endsWith(".json"), "迁移收据目录存在待核查文件 " + entry.name);
    const file = path.join(directory, entry.name);
    let receipt;
    try {
      receipt = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    const { name, owner, state } = receipt;
    assert.ok(
      state === pendingVerification && uuidPattern.test(owner) && entry.name === owner + ".json" &&
      isScopedContainerName(name, version),
      "迁移收据身份无效 " + entry.name
    );
    try {
      const id = await inspectOwnedContainer(run, receipt);
      assert.ok(id, "Docker 容器归属与收据不符");
      await removeOwnedContainer(run, id);
    } catch (error) {
      // 查询暂时查无对象仍缺少创建完成的证据，保留收据并失败。
      throw new Error("迁移容器仍待核对 " + describeReceipt(receipt) + " 收据=" + version + "/" + entry.name, { cause: error });
    }
    rmSync(file, { force: true });
  }
}

export async function runPostgresMigrationContainer({ docker, image }, version, script, {
  timeout = 60_000,
  createSoftMs = 15_000,
  createHardMs = 45_000,
  execute = runPostgresDockerCommand,
  warn = console.warn,
  receiptRoot = postgresMigrationReceiptRoot(),
  name = containerPrefix + version + "-" + randomUUID()
} = {}) {
  assert.match(version, /^[a-z0-9-]+$/, "迁移测试标识无效");
  assert.ok(isScopedContainerName(name, version), "容器名称需属于当前迁移用例");
  const directory = path.join(receiptRoot, version);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dir = lstatSync(directory);
  assert.ok(dir.isDirectory() && (dir.mode & 0o077) === 0, "迁移收据目录需由当前测试独占");
  const run = (args, deadlineMs) => execute(docker, args, { deadlineMs });
  await recoverReceipts(run, directory, version);

  const owner = randomUUID();
  const receipt = { name, owner, state: pendingVerification };
  let container;
  let operationError;
  try {
    const created = (await execute(docker, [
      "create", "--pull=never", "--name", name, "--label", ownerLabel + "=" + owner,
      "--network", "none",
      "--tmpfs", "/var/lib/postgresql/data",
      "--user", "postgres",
      "--volume", migrationsDir + ":/migrations:ro",
      image, "sh", "-c", startPostgres + "\n" + script
    ], {
      deadlineMs: createHardMs,
      softWaitMs: createSoftMs,
      onWait: () => warn("PG_MIGRATION_CREATE_WAIT name=" + name + " owner=" + owner + " 已等待 " + createSoftMs + " 毫秒")
    })).trim();
    assert.match(created, containerIdPattern, "Docker create 未返回完整的容器 ID");
    container = created;
    return await run(["start", "--attach", container], timeout);
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    if (!container && operationError?.code === "ETIMEDOUT") {
      // 截止只终止本次客户端。守护进程可能迟到登记，留给下一轮按精确身份核对。
      throw retainReceipt(directory, version, receipt, operationError);
    }
    try {
      const ownedId = container ?? await inspectOwnedContainer(run, receipt);
      if (ownedId) {
        await removeOwnedContainer(run, ownedId);
      } else {
        assert.ok(operationError?.status === 1 && String(operationError.stderr).includes("already in use"),
          "无法确认本次 Docker 创建结果");
      }
    } catch (cleanupError) {
      throw retainReceipt(directory, version, receipt, ...(operationError ? [operationError, cleanupError] : [cleanupError]));
    }
  }
}

export async function verifyPostgresMigration(t, version, script, timeout) {
  const runtime = await postgresMigrationRuntime(t);
  if (!runtime) return;
  const output = await runPostgresMigrationContainer(runtime, version, script, { timeout });
  const marker = "PG_MIGRATION_" + version + "_VERIFIED_OK";
  assert.ok(output.split(/\r?\n/).includes(marker), "缺少 PostgreSQL 迁移通过标记 " + marker);
  t.diagnostic(marker + " (" + runtime.image + ")");
}
