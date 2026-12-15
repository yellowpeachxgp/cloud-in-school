import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { CloudDatabaseStore } from "../packages/db/src/index.mjs";
import { rehearseRestore } from "./rehearse-restore.mjs";

// 合成内容只进入新的临时目录。这里测单写者快照阻塞，不访问网络，也不启动任务和账务。
const root = fs.mkdtempSync(path.join(os.tmpdir(), "cis-capacity-"));
const interval = 250;
const recoveryBudget = 60_000;
try {
  for (const size of [700_000, 3_500_000, 7_000_000]) {
    const file = path.join(root, "synthetic-" + size + ".json");
    const store = new CloudDatabaseStore({ snapshotPath: file, requireDurableSnapshot: true, adminSsoSubjects: [] });
    const user = store.findOrCreateCloudUser({ issuer: "https://example.org", subject: "fixture" });
    store.flushSnapshotStrictSync();
    const row = { cloud_user_id: user.id, category: "TEST", body: "x".repeat(768), status: "READ" };
    const count = Math.max(1, Math.ceil((size - fs.statSync(file).size) / (JSON.stringify(row).length + 32)));
    for (let i = 0; i < count; i++) {
      const id = "fixture-" + i;
      store.notifications.set(id, { ...row, id });
    }
    const writes = [];
    let maxDelay = 0;
    for (let i = 0; i < 32; i++) {
      const start = performance.now();
      const wake = new Promise(resolve => setTimeout(() => resolve(performance.now()), 1));
      store.notifications.get("fixture-0").body = "更新" + i;
      store.flushSnapshotStrictSync();
      writes.push(Math.ceil(performance.now() - start));
      maxDelay = Math.max(maxDelay, Math.ceil((await wake) - start - 1));
    }
    const result = rehearseRestore(file, root);
    // 演练对两次重开后的全部通知逐字段核对。再确认被比较的数据确实包含末次写入。
    if (result.counts.notifications !== count ||
        new Map(JSON.parse(fs.readFileSync(file)).notifications).get("fixture-0")?.body !== "更新31") {
      throw new Error("末次提交未恢复");
    }
    writes.sort((a, b) => a - b);
    const p95 = writes[Math.ceil(writes.length * 0.95) - 1];
    const passed = maxDelay < interval && result.elapsedMs <= recoveryBudget;
    console.log(JSON.stringify({ bytes: result.bytes, writes: writes.length, p95, maxDelay,
      recoveryMs: result.elapsedMs, lastWriteRecovered: true, passed }));
    if (!passed) process.exitCode = 1;
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
