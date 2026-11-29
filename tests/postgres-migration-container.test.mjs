import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { postgresMigrationRuntime, runPostgresMigrationContainer } from "./helpers/postgres-migration.mjs";

const dockerOptions = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 };

function containerExists(docker, id) {
  try {
    execFileSync(docker, ["container", "inspect", "--format", "{{.Id}}", id], dockerOptions);
    return true;
  } catch (error) {
    if (error.status === 1 && String(error.stderr).trimEnd().endsWith("No such container: " + id)) return false;
    throw error;
  }
}

function removeFixture(docker, id) {
  if (id && containerExists(docker, id)) {
    execFileSync(docker, ["rm", "--force", "--volumes", id], dockerOptions);
  }
}

test("PostgreSQL 迁移容器：等待超过旧查询窗口的实际创建并回收所属 ID", (t) => {
  const runtime = postgresMigrationRuntime(t);
  if (!runtime) return;
  const oldLookupEndMs = 15_000 + 1_500;
  const removedIds = [];
  let createdId;
  let elapsedMs;
  function execute(docker, args, options) {
    if (args[0] === "create") {
      const startedAt = performance.now();
      // 旧创建等待时间及最终短查询窗口过去后，才真正向 Docker 发出创建命令。
      createdId = execFileSync("sh", [
        "-c", 'sleep "$1" && shift && exec "$@"', "cis-delayed-create", "18", docker, ...args
      ], options).trim();
      elapsedMs = Math.floor(performance.now() - startedAt);
      // 丢弃已结束的 Docker 命令的 ID 输出，检验按创建归属收尾。
      return "";
    }
    if (args[0] === "rm") removedIds.push(args.at(-1));
    return execFileSync(docker, args, options);
  }
  try {
    assert.throws(() => runPostgresMigrationContainer(runtime, "late-create", "", undefined, execute),
      /Docker create 未返回完整的容器 ID/);
    assert.ok(createdId);
    assert.ok(elapsedMs > oldLookupEndMs);
    assert.deepEqual(removedIds, [createdId]);
    assert.equal(containerExists(runtime.docker, createdId), false);
    t.diagnostic("迟到创建耗时 " + elapsedMs + " 毫秒，旧查询窗口约 " + oldLookupEndMs + " 毫秒");
  } finally {
    removeFixture(runtime.docker, createdId);
  }
});

test("PostgreSQL 迁移容器：创建结果不可确认时显式失败", (t) => {
  const runtime = postgresMigrationRuntime(t);
  if (!runtime) return;
  const lostResponse = new Error("模拟 Docker 创建命令结束时连接中断");
  let name;
  function execute(docker, args, options) {
    if (args[0] === "create") {
      name = args[args.indexOf("--name") + 1];
      throw lostResponse;
    }
    assert.notEqual(args[0], "rm", "创建结果不明时不得发起删除");
    return execFileSync(docker, args, options);
  }
  assert.throws(() => runPostgresMigrationContainer(runtime, "unknown-create", "", undefined, execute), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.message, /Docker 创建结果或清理状态无法确认/);
    assert.equal(error.errors[0], lostResponse);
    assert.ok(error.errors[1].message.includes(name));
    return true;
  });
});

test("PostgreSQL 迁移容器：创建遇到同名冲突时保留归属标签不同的容器", (t) => {
  const runtime = postgresMigrationRuntime(t);
  if (!runtime) return;
  let otherId;
  function execute(docker, args, options) {
    if (args[0] === "create") {
      const otherArgs = [...args];
      const labelIndex = args.indexOf("--label") + 1;
      otherArgs[labelIndex] = args[labelIndex].split("=", 1)[0] + "=r0-3-fixture-other-owner";
      otherId = execFileSync(docker, otherArgs, options).trim();
    }
    return execFileSync(docker, args, options);
  }
  try {
    assert.throws(() => runPostgresMigrationContainer(runtime, "name-conflict", "", undefined, execute),
      (error) => error.status === 1 && String(error.stderr).includes("already in use"));
    assert.ok(otherId);
    assert.equal(containerExists(runtime.docker, otherId), true);
  } finally {
    removeFixture(runtime.docker, otherId);
  }
});

test("PostgreSQL 迁移容器：无网络和主机端口，脚本非零退出后清理", (t) => {
  const runtime = postgresMigrationRuntime(t);
  if (!runtime) return;
  let createdId;
  function execute(docker, args, options) {
    const result = execFileSync(docker, args, options);
    if (args[0] === "create") {
      createdId = result.trim();
      const config = execFileSync(docker, [
        "container", "inspect", "--format",
        "[{{json .HostConfig.NetworkMode}},{{json .HostConfig.PortBindings}}]", createdId
      ], dockerOptions);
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
    assert.throws(() => runPostgresMigrationContainer(runtime, "script-failure", sqlScript, undefined, execute),
      (error) => error.status === 17);
    assert.ok(createdId);
    assert.equal(containerExists(runtime.docker, createdId), false);
  } finally {
    removeFixture(runtime.docker, createdId);
  }
});
