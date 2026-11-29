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
const activeReceipts = new Set();
const phaseLabels = {
  image: "检查本地镜像",
  create: "创建迁移容器",
  start: "运行迁移容器",
  inspect: "查询容器归属",
  remove: "回收迁移容器",
  receipt: "处理迁移收据",
  command: "执行测试命令"
};
const categoryLabels = {
  deadline: "超出硬截止",
  signalled: "进程被信号终止",
  unavailable: "命令不可用",
  "output-limit": "输出超过上限",
  "command-failed": "命令执行失败",
  "name-conflict": "容器同名冲突",
  "not-found": "目标容器不可见",
  "invalid-response": "响应格式异常",
  "owner-mismatch": "归属不符",
  "receipt-io": "收据读写失败",
  "invalid-receipt": "收据身份或权限无效"
};
const startPostgres = [
  "set -eu",
  "initdb -D /tmp/pgdata --auth-local=trust --auth-host=reject >/dev/null",
  "trap 'pg_ctl -D /tmp/pgdata -m immediate stop >/dev/null 2>&1 || true' EXIT",
  "pg_ctl -D /tmp/pgdata -o \"-k /tmp -c listen_addresses=''\" -w start >/dev/null"
].join("\n");

class MigrationCommandError extends Error {
  constructor(phase, status, category) {
    super(phaseLabels[phase] + "失败（退出状态 " + (status ?? "未知") + "，" + categoryLabels[category] + "）");
    this.phase = phase;
    this.status = status;
    this.category = category;
    delete this.stack;
  }
}

function commandPhase([command, action]) {
  if (command === "container" && action === "inspect") return "inspect";
  if (command === "rm") return "remove";
  if (command === "image" || command === "create" || command === "start") return command;
  return "command";
}

function classifyCommandFailure(phase, args, error, stderr = "") {
  if (error instanceof MigrationCommandError) return error;
  const { status: reportedStatus, code, signal } = error ?? {};
  const status = Number.isInteger(reportedStatus) ? reportedStatus : Number.isInteger(code) ? code : null;
  let category = "command-failed";
  if (code === "ETIMEDOUT") category = "deadline";
  else if (signal) category = "signalled";
  else if (code === "ENOENT" || code === "EACCES") category = "unavailable";
  else if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") category = "output-limit";
  else if (status === 1 && (phase === "inspect" || phase === "remove") &&
           stderr.trimEnd().endsWith("No such container: " + args.at(-1))) category = "not-found";
  else if (status === 1 && phase === "create") {
    const name = args.indexOf("--name");
    if (name !== -1 && stderr.includes('The container name "/' + args[name + 1] + '" is already in use')) {
      category = "name-conflict";
    }
  }
  return new MigrationCommandError(phase, status, category);
}

export function runPostgresDockerCommand(command, args, {
  deadlineMs = 15_000, softWaitMs, onWait, phase = commandPhase(args)
} = {}) {
  const safePhase = Object.hasOwn(phaseLabels, phase) ? phase : "command";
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
    let child;
    try {
      child = execFile(command, args, { encoding: "utf8", killSignal: "SIGKILL" }, (error, stdout, stderr) => {
        if (error) finish(reject, classifyCommandFailure(safePhase, args, error, stderr));
        else finish(resolve, stdout);
      });
    } catch (error) {
      finish(reject, classifyCommandFailure(safePhase, args, error));
      return;
    }
    child.stdin?.end();
    if (onWait) softTimer = setTimeout(onWait, softWaitMs);
    deadlineTimer = setTimeout(() => {
      finish(reject, new MigrationCommandError(safePhase, null, "deadline"));
      try {
        child.kill("SIGKILL");
      } catch {
        // 客户端终止状态由待核对收据保守处理。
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

function campusReceiptRoots(campusRoot, repoRoot) {
  if (!campusRoot) return {};
  const branch = path.relative(path.join(campusRoot, "build", "cloud-in-school"), repoRoot);
  if (!branch || path.isAbsolute(branch) || branch.split(path.sep).includes("..")) return {};
  const scope = path.join("cloud-in-school", branch, "postgres-migration-receipts");
  return { current: path.join(campusRoot, "artifacts", scope), legacy: path.join(campusRoot, "logs", scope) };
}

export function postgresMigrationReceiptRoot(campusRoot = process.env.CIS_CAMPUS_ROOT, repoRoot = REPO_ROOT) {
  return campusReceiptRoots(campusRoot, repoRoot).current ?? path.join(repoRoot, ".data", "postgres-migration-receipts");
}

function isScopedContainerName(name, version) {
  const prefix = containerPrefix + version + "-";
  return typeof name === "string" && name.startsWith(prefix) && uuidPattern.test(name.slice(prefix.length));
}

function withReceiptStorage(action) {
  try {
    return action();
  } catch (error) {
    throw error instanceof MigrationCommandError ? error : new MigrationCommandError("receipt", null, "receipt-io");
  }
}

function invalidReceipt() {
  return new MigrationCommandError("receipt", null, "invalid-receipt");
}

function persistReceipt(file, receipt) {
  withReceiptStorage(() => {
    writeFileSync(file + ".tmp", JSON.stringify(receipt) + "\n", { flag: "wx", mode: 0o600, flush: true });
    renameSync(file + ".tmp", file);
  });
}

function readReceipts(directory, version, optional = false) {
  return withReceiptStorage(() => {
    let entries;
    try {
      const dir = lstatSync(directory);
      if (!dir.isDirectory() || (dir.mode & 0o077) !== 0) throw invalidReceipt();
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if (optional && error.code === "ENOENT") return [];
      throw error;
    }
    const records = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) throw invalidReceipt();
      const file = path.join(directory, entry.name);
      let json;
      try {
        json = readFileSync(file, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
      let receipt;
      try {
        receipt = JSON.parse(json);
      } catch {
        throw invalidReceipt();
      }
      if (receipt?.state !== pendingVerification || !uuidPattern.test(receipt.owner) ||
          entry.name !== receipt.owner + ".json" || !isScopedContainerName(receipt.name, version)) throw invalidReceipt();
      records.push({ file, receipt: { name: receipt.name, owner: receipt.owner, state: receipt.state } });
    }
    return records;
  });
}

function moveLegacyReceipts(receiptRoot, directory, version) {
  const roots = campusReceiptRoots(process.env.CIS_CAMPUS_ROOT, REPO_ROOT);
  if (receiptRoot !== roots.current) return;
  const pending = readReceipts(path.join(roots.legacy, version), version, true);
  if (pending.length === 0) return;
  const current = new Map(readReceipts(directory, version).map(({ receipt }) => [receipt.owner, receipt]));
  for (const { file, receipt } of pending) {
    const existing = current.get(receipt.owner);
    if (existing) {
      if (existing.name !== receipt.name) throw invalidReceipt();
    } else {
      persistReceipt(path.join(directory, receipt.owner + ".json"), receipt);
    }
    withReceiptStorage(() => rmSync(file, { force: true }));
  }
}

function pendingError(receipt, version, errors) {
  const { name, owner, state } = receipt;
  const error = new AggregateError(errors, "迁移容器待核对 name=" + name + " owner=" + owner +
    " state=" + state + " 收据=" + version + "/" + owner + ".json");
  delete error.stack;
  return error;
}

async function inspectOwnedContainer(run, { name, owner }) {
  const format = '[{{json .Id}},{{json .Name}},{{json (index .Config.Labels "' + ownerLabel + '")}}]';
  const output = await run(["container", "inspect", "--format", format, name]);
  let identity;
  try {
    identity = JSON.parse(output);
  } catch {
    throw new MigrationCommandError("inspect", null, "invalid-response");
  }
  if (!Array.isArray(identity) || identity.length !== 3 || typeof identity[0] !== "string" || !containerIdPattern.test(identity[0])) {
    throw new MigrationCommandError("inspect", null, "invalid-response");
  }
  const [id, actualName, actualOwner] = identity;
  if (actualName !== "/" + name || actualOwner !== owner) return undefined;
  return id;
}

async function removeOwnedContainer(run, id) {
  try {
    await run(["rm", "--force", "--volumes", id]);
  } catch (error) {
    // 完整 ID 已有归属证据，Docker 确认该 ID 已消失时可以关闭收据。
    if (error.status !== 1 || error.category !== "not-found") throw error;
  }
}

async function recoverReceipts(run, directory, version) {
  for (const { file, receipt } of readReceipts(directory, version)) {
    // 同进程的同名冲突夹具仍在持有它自己的收据。
    if (activeReceipts.has(file)) continue;
    try {
      const id = await inspectOwnedContainer(run, receipt);
      if (!id) throw new MigrationCommandError("inspect", null, "owner-mismatch");
      await removeOwnedContainer(run, id);
      withReceiptStorage(() => rmSync(file, { force: true }));
    } catch (error) {
      throw pendingError(receipt, version, [error]);
    }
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
  if (typeof version !== "string" || !/^[a-z0-9-]+$/.test(version) || !isScopedContainerName(name, version)) {
    throw invalidReceipt();
  }
  const directory = path.join(receiptRoot, version);
  withReceiptStorage(() => mkdirSync(directory, { recursive: true, mode: 0o700 }));
  const run = async (args, options) => {
    const phase = commandPhase(args);
    try {
      return await execute(docker, args, { ...options, phase });
    } catch (error) {
      throw classifyCommandFailure(phase, args, error);
    }
  };
  moveLegacyReceipts(receiptRoot, directory, version);
  await recoverReceipts(run, directory, version);

  const owner = randomUUID();
  const receipt = { name, owner, state: pendingVerification };
  const file = path.join(directory, owner + ".json");
  // 创建请求发出前先落盘，覆盖测试进程来不及执行清理的中止。
  persistReceipt(file, receipt);
  activeReceipts.add(file);
  let container;
  let operationError;
  try {
    const output = await run([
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
    });
    const created = typeof output === "string" ? output.trim() : "";
    if (!containerIdPattern.test(created)) throw new MigrationCommandError("create", null, "invalid-response");
    container = created;
    return await run(["start", "--attach", container], { deadlineMs: timeout });
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    try {
      if (!container && operationError?.category === "deadline") {
        // 守护进程可能迟到登记，由已持久化的收据交给下一轮核对。
        throw pendingError(receipt, version, [operationError]);
      }
      try {
        const ownedId = container ?? await inspectOwnedContainer(run, receipt);
        if (ownedId) await removeOwnedContainer(run, ownedId);
        else if (operationError?.category !== "name-conflict") {
          throw new MigrationCommandError("inspect", null, "owner-mismatch");
        }
        withReceiptStorage(() => rmSync(file, { force: true }));
      } catch (cleanupError) {
        throw pendingError(receipt, version, operationError ? [operationError, cleanupError] : [cleanupError]);
      }
    } finally {
      activeReceipts.delete(file);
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
