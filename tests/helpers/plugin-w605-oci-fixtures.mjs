#!/usr/bin/env node
// AC-35 冷镜像原件继续由现有驱动加载，并用原生命周期断言验收。
// 在受限证据目录下只装配这五份合成输入，再把新目录只读挂到 /proof。
// node "$fixtureTool" stage "$original/proof-inputs" "$evidence/lifecycle-r2.mjs" "$receipts/runtime-fixtures"
// entrypoint=$(node "$fixtureTool" entrypoint)
// 将原容器命令末尾的 /proof/lifecycle-r2.mjs 换成 --input-type=module --eval "$entrypoint"。
// 保留镜像用户、--network none、--read-only 以及原回执检查。
import { createPublicKey } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const PUBLIC_KEY = "second-publisher-test-public.key";
const LIFECYCLE = "lifecycle-r2.mjs";
const PROOF_INPUTS = [
  "source-fixture-summary.json",
  PUBLIC_KEY,
  "packages/org.thirdparty.study-room-1.0.0.zip",
  "packages/org.thirdparty.study-room-1.1.0.zip"
];

function stageFixtures(proofDir, lifecycle, mountDir) {
  const sources = PROOF_INPUTS.map((name) => [basename(name), join(proofDir, name)]);
  sources.push([LIFECYCLE, lifecycle]);
  mkdirSync(mountDir, { mode: 0o700 });
  try {
    for (const [name, source] of sources) {
      if (!lstatSync(source).isFile()) throw new Error("夹具必须是常规文件 " + name);
      const data = readFileSync(source);
      if (name === PUBLIC_KEY) {
        const encoded = data.toString("utf8").trim();
        const key = createPublicKey({ key: Buffer.from(encoded, "base64"), format: "der", type: "spki" });
        if (key.asymmetricKeyType !== "ed25519" || key.export({ format: "der", type: "spki" }).toString("base64") !== encoded) {
          throw new Error("第二发行者夹具必须是 Ed25519 验签公钥");
        }
      }
      const dest = join(mountDir, name);
      writeFileSync(dest, data, { flag: "wx", mode: 0o600 });
      chmodSync(dest, 0o644);
    }
    chmodSync(mountDir, 0o755);
  } catch (error) {
    rmSync(mountDir, { recursive: true, force: true });
    throw error;
  }
}

function containerEntrypoint() {
  const names = PROOF_INPUTS.map((name) => basename(name)).concat(LIFECYCLE);
  return `
import { lstatSync, readdirSync, readFileSync } from "node:fs";

if (process.getuid() === 0) throw new Error("AC-35 必须以镜像的非 root 用户验收");
const names = ${JSON.stringify(names)};
if (readdirSync("/proof").some((name) => !names.includes(name))) {
  throw new Error("AC-35 挂载含有白名单之外的文件");
}
for (const name of names) {
  const file = "/proof/" + name;
  try {
    if (!lstatSync(file).isFile()) throw new Error("NOT_REGULAR_FILE");
    readFileSync(file);
  } catch (error) {
    throw new Error("AC-35 夹具读取失败 " + name + " " + (error.code ?? error.message));
  }
}
console.error("AC35_OCI_FIXTURES_READABLE=" + names.length);
await import("/proof/${LIFECYCLE}");
`;
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "stage" && args.length === 3) stageFixtures(...args);
  else if (command === "entrypoint" && args.length === 0) process.stdout.write(containerEntrypoint());
  else throw new Error("用法 node plugin-w605-oci-fixtures.mjs stage <夹具目录> <生命周期脚本> <新挂载目录> 或 entrypoint");
} catch (error) {
  console.error("AC-35 夹具准备失败 " + (error.code ?? error.message));
  process.exitCode = 1;
}
