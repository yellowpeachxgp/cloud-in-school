import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CloudDatabaseStore } from "../packages/db/src/index.mjs";
import { rehearseRestore } from "../scripts/rehearse-restore.mjs";
import { data, first, shiftFixture } from "./helpers/service-shifts.mjs";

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
  assert.equal(result.counts.shiftOrganizations, 0);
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

test("服务社恢复演练核对正式报名快照，群数相同也能发现周版本、候补顺序、审计和回执漂移", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cis-shifts-restore-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "snapshot.json");
  const f = await shiftFixture(t, true);
  const rules = { ...(await f.get(f.owner)).rules, days: [1], waitlist_capacity: 2 };
  await f.mutate(f.owner, null, { action: "CONFIGURE", rules });
  const join = { action: "JOIN", shift_id: (await f.publish()).shifts[0].shift_id };
  for (const [person, status] of [[f.a, "ENROLLED"], [f.b, "WAITLISTED"], [f.c, "WAITLISTED"]]) {
    assert.equal(data(await f.write(person, first, join)).status, status);
  }
  const { store } = f.app;
  const before = store.snapshotFs.readFileSync(store.snapshotPath);
  fs.writeFileSync(source, before, { flag: "wx", mode: 0o600 });
  const report = rehearseRestore(source, root);
  assert.equal(report.counts.shiftOrganizations, 1);
  assert.doesNotMatch(JSON.stringify(report), /member_id|registration_id|reason|signature/);
  const strict = CloudDatabaseStore.prototype.flushSnapshotStrictSync;
  const fault = t.mock.method(CloudDatabaseStore.prototype, "flushSnapshotStrictSync");
  for (const change of [
    org => { org.weeks[0].version++; },
    org => {
      const rows = org.weeks[0].registrations;
      [rows[1], rows[2]] = [rows[2], rows[1]];
    },
    org => { org.weeks[0].history.at(-1).after.status = "ENROLLED"; },
    org => { org.receipts.at(-1).data.status = "ENROLLED"; }
  ]) {
    let pass = 0;
    fault.mock.mockImplementation(function () {
      if (++pass === 2) change(this.shiftOrganizations.values().next().value);
      strict.call(this);
    });
    assert.throws(() => rehearseRestore(source, root), /领域内容不一致/);
    assert.equal(pass, 2);
    assert.ok(fs.readFileSync(source).equals(before));
    assert.deepEqual(fs.readdirSync(root), ["snapshot.json"]);
  }
});

test("排班为空时副本写者丢失整个排班字段也不能签收", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cis-shifts-empty-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "snapshot.json");
  new CloudDatabaseStore({ snapshotPath: source, requireDurableSnapshot: true }).flushSnapshotStrictSync();
  const before = fs.readFileSync(source);
  const strict = CloudDatabaseStore.prototype.flushSnapshotStrictSync;
  t.mock.method(CloudDatabaseStore.prototype, "flushSnapshotStrictSync", function () {
    assert.notEqual(this.snapshotPath, source);
    strict.call(this);
    const copy = JSON.parse(fs.readFileSync(this.snapshotPath));
    delete copy.shiftOrganizations;
    fs.writeFileSync(this.snapshotPath, JSON.stringify(copy));
  });
  assert.throws(() => rehearseRestore(source, root), /领域内容不一致/);
  assert.ok(fs.readFileSync(source).equals(before));
  assert.deepEqual(fs.readdirSync(root), ["snapshot.json"]);
});

test("刷盘故障及记录数不变的内容漂移不能签收", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cis-recovery-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "snapshot.json");
  const store = new CloudDatabaseStore({ snapshotPath: source, requireDurableSnapshot: true });
  const user = store.findOrCreateCloudUser({ issuer: "https://example.org", subject: "restore-drift" });
  store.flushSnapshotStrictSync();
  const before = fs.readFileSync(source);
  const strict = CloudDatabaseStore.prototype.flushSnapshotStrictSync;
  const fault = t.mock.method(CloudDatabaseStore.prototype, "flushSnapshotStrictSync", function () {
    throw new Error("模拟严格刷盘失败");
  });
  assert.throws(() => rehearseRestore(source, root), /模拟严格刷盘失败/);
  fault.mock.mockImplementation(function () {
    this.users.get(user.id).status = "DISABLED";
    strict.call(this);
  });
  assert.throws(() => rehearseRestore(source, root), /领域内容不一致/);
  assert.deepEqual(fs.readFileSync(source), before);
  assert.deepEqual(fs.readdirSync(root), ["snapshot.json"]);
});

test("演练中断后跨越保存和清扫周期仍无遗留文件", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cis-recovery-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "snapshot.json");
  const store = new CloudDatabaseStore({ snapshotPath: source, requireDurableSnapshot: true });
  store.flushSnapshotStrictSync();
  const original = CloudDatabaseStore.prototype.migrateAndRecoverState;
  t.mock.method(CloudDatabaseStore.prototype, "migrateAndRecoverState", function () {
    original.call(this);
    this.saveSnapshot();
    this._scheduleSyncCiphertextSweepRetry();
    throw new Error("模拟恢复中断");
  });
  assert.throws(() => rehearseRestore(source, root), /模拟恢复中断/);
  await new Promise(resolve => setTimeout(resolve, 650));
  assert.deepEqual(fs.readdirSync(root), ["snapshot.json"]);
});

for (const suffix of [".ciphertext", ".content-artifacts"]) {
  test("拒绝相同长度的副本损坏 " + suffix, async t => {
    const { createHash } = await import("node:crypto");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cis-recovery-test-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const source = path.join(root, "snapshot.json");
    new CloudDatabaseStore({ snapshotPath: source, requireDurableSnapshot: true }).flushSnapshotStrictSync();
    const data = Buffer.from([1, 2, 3]);
    const hash = createHash("sha256").update(data).digest("hex");
    const shard = path.join(source + suffix, hash.slice(0, 2));
    fs.mkdirSync(shard, { recursive: true });
    fs.writeFileSync(path.join(shard, hash + ".bin"), data);
    const write = fs.writeFileSync;
    t.mock.method(fs, "writeFileSync", (dest, body, ...args) =>
      write(dest, String(dest).endsWith(".bin") ? Buffer.from([1, 2, 4]) : body, ...args));
    assert.throws(() => rehearseRestore(source, root), /副本侧车摘要/);
    assert.deepEqual(fs.readFileSync(path.join(shard, hash + ".bin")), data);
  });
}
