import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../packages/contracts/src/index.mjs";
import {
  postgresMigrationReceiptRoot,
  postgresMigrationRuntime,
  runPostgresDockerCommand,
  runPostgresMigrationContainer
} from "./helpers/postgres-migration.mjs";

function fixtureFiles(t) {
  // 临时目录只存模拟收据和进程启动标记。真实容器收据由分支日志目录管理。
  const parent = path.join(REPO_ROOT, ".data");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const directory = mkdtempSync(path.join(parent, "pg-migration-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

async function containerExists(docker, id) {
  try {
    await runPostgresDockerCommand(docker, ["container", "inspect", "--format", "{{.Id}}", id]);
    return true;
  } catch (error) {
    if (error.status === 1 && String(error.stderr).trimEnd().endsWith("No such container: " + id)) return false;
    throw error;
  }
}

async function removeFixture(docker, id) {
  if (id && await containerExists(docker, id)) {
    await runPostgresDockerCommand(docker, ["rm", "--force", "--volumes", id]);
  }
}

test("PostgreSQL 迁移容器：超过旧窗口的真实创建在硬截止内完成并回收", async (t) => {
  const runtime = await postgresMigrationRuntime(t);
  if (!runtime) return;
  const receiptRoot = postgresMigrationReceiptRoot();
  const version = "late-create";
  const oldLookupEndMs = 15_000 + 1_500;
  const removedIds = [];
  let createdId;
  let elapsedMs;
  async function execute(docker, args, options) {
    if (args[0] === "create") {
      const startedAt = performance.now();
      // 先等过旧窗口，再真正发出创建请求。软截止期间保持等待。
      const output = await runPostgresDockerCommand("sh", [
        "-c", 'sleep "$1" && shift && exec "$@"', "cis-delayed-create", "18", docker, ...args
      ], options);
      createdId = output.trim();
      elapsedMs = Math.floor(performance.now() - startedAt);
      return output;
    }
    if (createdId && args[0] === "rm") removedIds.push(args.at(-1));
    return runPostgresDockerCommand(docker, args, options);
  }
  try {
    const output = await runPostgresMigrationContainer(runtime, version, "echo PG_LATE_CREATE_OK", { execute });
    assert.match(output, /PG_LATE_CREATE_OK/);
    assert.ok(createdId);
    assert.ok(elapsedMs > oldLookupEndMs);
    assert.deepEqual(removedIds, [createdId]);
    assert.equal(await containerExists(runtime.docker, createdId), false);
    assert.deepEqual(readdirSync(path.join(receiptRoot, version)), []);
    t.diagnostic("迟到创建耗时 " + elapsedMs + " 毫秒，旧查询窗口约 " + oldLookupEndMs + " 毫秒");
  } finally {
    await removeFixture(runtime.docker, createdId);
  }
});

test("PostgreSQL 迁移容器：创建回执缺失时按精确归属回收", async (t) => {
  const runtime = await postgresMigrationRuntime(t);
  if (!runtime) return;
  const receiptRoot = postgresMigrationReceiptRoot();
  const version = "missing-id";
  let createdId;
  const removedIds = [];
  async function execute(docker, args, options) {
    const output = await runPostgresDockerCommand(docker, args, options);
    if (args[0] === "create") {
      createdId = output.trim();
      return "";
    }
    if (createdId && args[0] === "rm") removedIds.push(args.at(-1));
    return output;
  }
  try {
    await assert.rejects(() => runPostgresMigrationContainer(runtime, version, "", { execute }),
      /Docker create 未返回完整的容器 ID/);
    assert.ok(createdId);
    assert.deepEqual(removedIds, [createdId]);
    assert.equal(await containerExists(runtime.docker, createdId), false);
    assert.deepEqual(readdirSync(path.join(receiptRoot, version)), []);
  } finally {
    await removeFixture(runtime.docker, createdId);
  }
});

test("PostgreSQL 迁移容器：创建结果不可确认时显式失败并保留收据", async (t) => {
  const runtime = { docker: "fixture-docker", image: "postgres:17-alpine" };
  const receiptRoot = fixtureFiles(t);
  const version = "unknown-create";
  const lostResponse = new Error("模拟 Docker 创建命令结束时连接中断");
  let name;
  function execute(_docker, args) {
    if (args[0] === "create") {
      name = args[args.indexOf("--name") + 1];
      throw lostResponse;
    }
    assert.deepEqual(args.slice(0, 2), ["container", "inspect"]);
    assert.equal(args.at(-1), name);
    throw new Error("模拟 Docker 查无容器");
  }
  await assert.rejects(() => runPostgresMigrationContainer(runtime, version, "", { receiptRoot, execute }), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.message, /迁移容器待核对/);
    assert.equal(error.errors[0], lostResponse);
    assert.ok(error.message.includes("name=" + name));
    return true;
  });
  const directory = path.join(receiptRoot, version);
  const entries = readdirSync(directory);
  assert.equal(entries.length, 1);
  assert.equal(JSON.parse(readFileSync(path.join(directory, entries[0]), "utf8")).name, name);
});

test("PostgreSQL 迁移容器：不返回的进程有界失败，收据跨次确认迟到容器", async (t) => {
  const runtime = await postgresMigrationRuntime(t);
  if (!runtime) return;
  const receiptRoot = postgresMigrationReceiptRoot();
  const version = "hung-create";
  const startedFile = path.join(fixtureFiles(t), "fixture-started");
  const createHardMs = 1_800;
  const warnings = [];
  let createArgs;
  function execute(docker, args, options) {
    if (args[0] !== "create") {
      assert.equal(createArgs, undefined, "硬截止后本轮直接留下待核对收据");
      return runPostgresDockerCommand(docker, args, options);
    }
    createArgs = args;
    return runPostgresDockerCommand(process.execPath, [
      "--input-type=commonjs", "-e",
      "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(process.argv[1], 'started'); setInterval(() => {}, 1000);",
      startedFile
    ], options);
  }

  const startedAt = performance.now();
  await assert.rejects(() => runPostgresMigrationContainer(runtime, version, "", {
    createSoftMs: 100, createHardMs, execute, warn: (message) => warnings.push(message)
  }), (error) => {
    assert.match(error.message, /state=pending-verification/);
    assert.match(error.message, /收据=hung-create\//);
    assert.equal(error.errors[0].code, "ETIMEDOUT");
    return true;
  });
  const elapsedMs = Math.floor(performance.now() - startedAt);
  assert.equal(readFileSync(startedFile, "utf8"), "started");
  assert.ok(elapsedMs >= createHardMs - 5 && elapsedMs < 8_000, "创建卡死未在预期窗口内退出");
  const name = createArgs[createArgs.indexOf("--name") + 1];
  const owner = createArgs[createArgs.indexOf("--label") + 1].split("=")[1];
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes("name=" + name) && warnings[0].includes("owner=" + owner));
  const directory = path.join(receiptRoot, version);
  const file = path.join(directory, owner + ".json");
  const receipt = readFileSync(file, "utf8");
  assert.deepEqual(JSON.parse(receipt), { name, owner, state: "pending-verification" });
  assert.equal(statSync(file).mode & 0o777, 0o600);

  function inspectScope(args) {
    assert.deepEqual(args.slice(0, 2), ["container", "inspect"]);
    assert.equal(args.at(-1), name);
  }
  await assert.rejects(() => runPostgresMigrationContainer(runtime, version, "", {
    execute(docker, args, options) {
      inspectScope(args);
      return runPostgresDockerCommand(docker, args, options);
    }
  }), /迁移容器仍待核对/);
  assert.equal(readFileSync(file, "utf8"), receipt);

  await assert.rejects(() => runPostgresMigrationContainer(runtime, version, "", {
    execute(_docker, args) {
      inspectScope(args);
      return JSON.stringify(["a".repeat(64), "/" + name, "fixture-foreign-owner"]);
    }
  }), /迁移容器仍待核对/);
  assert.equal(readFileSync(file, "utf8"), receipt);

  // 在超时失败以后才登记目标，复用收据的真实名称和标签。
  const lateId = (await runPostgresDockerCommand(runtime.docker, createArgs)).trim();
  let nextId;
  const removedIds = [];
  try {
    const output = await runPostgresMigrationContainer(runtime, version, "echo PG_RECEIPT_RECOVERED_OK", {
      async execute(docker, args, options) {
        const result = await runPostgresDockerCommand(docker, args, options);
        if (args[0] === "create") nextId = result.trim();
        if (args[0] === "rm") removedIds.push(args.at(-1));
        return result;
      }
    });
    assert.match(output, /PG_RECEIPT_RECOVERED_OK/);
    assert.ok(nextId);
    assert.deepEqual(removedIds, [lateId, nextId]);
    assert.equal(await containerExists(runtime.docker, lateId), false);
    assert.equal(await containerExists(runtime.docker, nextId), false);
    assert.deepEqual(readdirSync(directory), []);
    t.diagnostic("卡死创建在 " + elapsedMs + " 毫秒失败，软提示、私有收据及跨次精确回收均已验证");
  } finally {
    await removeFixture(runtime.docker, lateId);
    await removeFixture(runtime.docker, nextId);
  }
});

test("PostgreSQL 迁移容器：创建遇到同名冲突时保留归属标签不同的容器", async (t) => {
  const runtime = await postgresMigrationRuntime(t);
  if (!runtime) return;
  const version = "name-conflict";
  let holderName;
  let holderId;
  async function execute(docker, args, options) {
    if (args[0] === "create") {
      holderName = args[args.indexOf("--name") + 1];
      const result = await runPostgresDockerCommand(docker, args, options);
      holderId = result.trim();
      return result;
    }
    if (args[0] === "start") {
      // 两次创建都经过收据流程。同名请求复用名称，由运行器分配独立归属标签。
      await assert.rejects(() => runPostgresMigrationContainer(runtime, version, "", { name: holderName }),
        (error) => error.status === 1 && String(error.stderr).includes("already in use"));
      assert.equal(await containerExists(docker, holderId), true);
    }
    return runPostgresDockerCommand(docker, args, options);
  }
  try {
    const output = await runPostgresMigrationContainer(runtime, version, "echo PG_CONFLICT_HOLDER_OK", { execute });
    assert.match(output, /PG_CONFLICT_HOLDER_OK/);
    assert.ok(holderId);
    assert.equal(await containerExists(runtime.docker, holderId), false);
  } finally {
    await removeFixture(runtime.docker, holderId);
  }
});

test("PostgreSQL 迁移容器：无网络和主机端口，脚本非零退出后清理", async (t) => {
  const runtime = await postgresMigrationRuntime(t);
  if (!runtime) return;
  let createdId;
  async function execute(docker, args, options) {
    const result = await runPostgresDockerCommand(docker, args, options);
    if (args[0] === "create") {
      createdId = result.trim();
      const config = await runPostgresDockerCommand(docker, [
        "container", "inspect", "--format",
        "[{{json .HostConfig.NetworkMode}},{{json .HostConfig.PortBindings}}]", createdId
      ]);
      const [network, publishedPorts] = JSON.parse(config);
      assert.equal(network, "none");
      assert.deepEqual(publishedPorts ?? {}, {});
    }
    return result;
  }
  const sqlScript = [
    "listen_addresses=$(psql -X -h /tmp -U postgres -Atc 'SHOW listen_addresses')",
    "test -z \"$listen_addresses\"",
    "exit 17"
  ].join("\n");
  try {
    await assert.rejects(() => runPostgresMigrationContainer(runtime, "script-failure", sqlScript, { execute }),
      (error) => error.status === 17);
    assert.ok(createdId);
    assert.equal(await containerExists(runtime.docker, createdId), false);
  } finally {
    await removeFixture(runtime.docker, createdId);
  }
});
