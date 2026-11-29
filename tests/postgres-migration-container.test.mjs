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

test("PostgreSQL 迁移容器：实际创建后模拟 ID 响应丢失，重查并清理", (t) => {
  const runtime = postgresMigrationRuntime(t);
  if (!runtime) return;
  const lostResponse = Object.assign(new Error("模拟 Docker 创建响应超时"), { code: "ETIMEDOUT" });
  let createdId;
  let lookupMissed = false;
  function execute(docker, args, options) {
    if (args[0] === "create") {
      createdId = execFileSync(docker, args, options).trim();
      throw lostResponse;
    }
    if (args[0] === "container" && args[1] === "inspect" && !lookupMissed) {
      lookupMissed = true;
      throw Object.assign(new Error("模拟首次查询尚未看到容器"), {
        status: 1, stderr: "Error: No such container: " + args.at(-1)
      });
    }
    return execFileSync(docker, args, options);
  }
  try {
    assert.throws(() => runPostgresMigrationContainer(runtime, "lost-id", "", undefined, execute),
      (error) => error === lostResponse);
    assert.ok(createdId);
    assert.ok(lookupMissed);
    assert.equal(containerExists(runtime.docker, createdId), false);
  } finally {
    removeFixture(runtime.docker, createdId);
  }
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
