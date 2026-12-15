import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CloudDatabaseStore } from "../packages/db/src/index.mjs";
import { rehearseRestore } from "../scripts/rehearse-restore.mjs";

test("恢复演练只在私有副本刷盘，两次冷启动后原件不变，拒绝歧义提交与等长损坏", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cis-recovery-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "snapshot.json");
  const store = new CloudDatabaseStore({ snapshotPath: source, requireDurableSnapshot: true });
  store.findOrCreateCloudUser({ issuer: "https://example.org", subject: "restore-fixture" });
  store.flushSnapshotSync();
  const before = fs.readFileSync(source);
  const result = rehearseRestore(source, root);
  assert.equal(result.counts.users, 1);
  assert.deepEqual(fs.readdirSync(root), ["snapshot.json"]);
  fs.writeFileSync(source + ".intent", "{}");
  assert.throws(() => rehearseRestore(source, root), /待确认提交/);
  fs.unlinkSync(source + ".intent");
  const shard = source + ".ciphertext/aa";
  fs.mkdirSync(shard, { recursive: true });
  fs.writeFileSync(path.join(shard, "a".repeat(64) + ".bin"), "损坏");
  assert.throws(() => rehearseRestore(source, root), /侧车摘要/);
  assert.deepEqual(fs.readFileSync(source), before);
  assert.ok(!fs.readdirSync(root).some(name => name.startsWith("cis-restore-")));
});
