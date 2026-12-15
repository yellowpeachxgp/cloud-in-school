import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { CloudDatabaseStore } from "../packages/db/src/index.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const domains = ["users", "schoolBindings", "reservationPlans", "reservationJobs", "scheduleEvents",
  "reservationOrders", "financeOperations", "refundRequests", "syncDevices", "syncBlobs",
  "reservationAttempts", "consents", "encryptedCredentials", "idempotencyRecords", "notifications", "schoolReservations",
  "contentPackSubmissions", "contentPackVersions", "shiftOrganizations"];

// 演练只允许下面的显式严格提交。构造过程即使抛错，也不能遗留能重新创建目录的回调。
class RehearsalStore extends CloudDatabaseStore {
  saveSnapshot() { this.pendingRecoveryChanges = true; }
  _scheduleSyncCiphertextSweepRetry() {
    this.sweepFailed = true;
    return 0;
  }
}

function verifyReferences(store) {
  if (store.sweepFailed) throw new Error("清扫副本失败");
  for (const row of store.syncBlobs.values()) {
    if (row.change_kind === "UPSERT") store.readSyncCiphertextVerified(row.ciphertext_sha256, row.ciphertext_size_bytes);
  }
  for (const row of store.contentPackSubmissions.values()) {
    if (row.artifact_retain !== false && row.artifact_sha256) {
      store.readContentPackArtifactVerified(row.artifact_sha256, row.artifact_size_bytes);
    }
  }
  for (const row of store.contentPackVersions.values()) {
    store.readContentPackArtifactVerified(row.artifact_sha256, row.artifact_size_bytes);
  }
}

function readFile(file) {
  if (!fs.lstatSync(file).isFile()) throw new Error("拒绝非常规文件");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { return fs.readFileSync(fd); } finally { fs.closeSync(fd); }
}

// 仅在新建的私有临时目录运行恢复代码。禁止把线上路径传给会迁移、清扫或刷盘的存储对象。
export function rehearseRestore(source, scratch) {
  const start = performance.now();
  const pending = source + ".intent";
  const ensureStable = () => {
    if (fs.lstatSync(pending, { throwIfNoEntry: false })) throw new Error("存在待确认提交");
  };
  ensureStable();
  const bytes = readFile(source);
  // 旧版快照尚无排班字段。仅给对照基线补空数组，首轮仍用原始字节加载，
  // 显式空值或错误类型不能视为缺失，两次刷盘后的副本都必须写出排班数组。
  const raw = { shiftOrganizations: [], ...JSON.parse(bytes) };
  const root = fs.mkdtempSync(path.join(scratch, "cis-restore-"));
  try {
    const target = path.join(root, "snapshot.json");
    fs.writeFileSync(target, bytes, { flag: "wx", mode: 0o600 });
    let files = 0;
    for (const suffix of [".ciphertext", ".content-artifacts"]) {
      const base = source + suffix;
      if (!fs.lstatSync(base, { throwIfNoEntry: false })) continue;
      if (!fs.lstatSync(base).isDirectory()) throw new Error("侧车目录无效");
      for (const shard of fs.readdirSync(base)) {
        const folder = path.join(base, shard);
        if (!/^[a-f0-9]{2}$/.test(shard) || !fs.lstatSync(folder).isDirectory()) throw new Error("分片目录无效");
        for (const file of fs.readdirSync(folder)) {
          const data = readFile(path.join(folder, file));
          if (file !== digest(data) + ".bin" || !file.startsWith(shard)) throw new Error("侧车摘要不一致");
          const output = path.join(target + suffix, shard);
          fs.mkdirSync(output, { recursive: true, mode: 0o700 });
          fs.writeFileSync(path.join(output, file), data, { flag: "wx", mode: 0o600 });
          if (digest(readFile(path.join(output, file))) + ".bin" !== file) throw new Error("副本侧车摘要不一致");
          files++;
        }
      }
    }
    ensureStable();
    if (!readFile(source).equals(bytes) || !readFile(target).equals(bytes)) throw new Error("复制期间快照发生变化");
    const counts = {};
    for (let pass = 0; pass < 2; pass++) {
      const store = new RehearsalStore({ snapshotPath: target, requireDurableSnapshot: true, adminSsoSubjects: [] });
      for (const key of domains) {
        const rows = raw[key];
        if (!Array.isArray(rows) || rows.length !== store[key].size || rows.some(([id]) => !store[key].has(id))) {
          throw new Error("恢复前后记录标识集合不一致");
        }
        counts[key] = rows.length;
      }
      verifyReferences(store);
      store.flushSnapshotStrictSync();
      verifyReferences(store);
      const restored = JSON.parse(readFile(target));
      for (const key of domains) {
        // 空领域也必须保留字段。排班按群比较完整内容，群内报名次序、版本、审计及幂等回执均不可漂移。
        if (!Array.isArray(restored[key]) || restored[key].length !== counts[key] ||
            !isDeepStrictEqual(new Map(raw[key]), new Map(restored[key]))) {
          throw new Error("领域内容不一致，需核实恢复或迁移产生的变化");
        }
      }
    }
    ensureStable();
    if (!readFile(source).equals(bytes)) throw new Error("演练期间快照发生变化");
    return { counts, bytes: bytes.length, sidecars: files, elapsedMs: Math.ceil(performance.now() - start) };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) throw new Error();
    console.log(JSON.stringify(rehearseRestore(process.argv[2], process.argv[3])));
  } catch {
    console.error("恢复演练未通过。检查快照稳定性、待确认提交、目录权限、侧车摘要与数据兼容性。");
    process.exitCode = 1;
  }
}
