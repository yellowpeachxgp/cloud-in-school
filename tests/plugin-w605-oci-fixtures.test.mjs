import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const tool = fileURLToPath(new URL("./helpers/plugin-w605-oci-fixtures.mjs", import.meta.url));

test("AC-35 只开放专用挂载夹具，保留受限原件", (t) => {
  const evidence = mkdtempSync(join(tmpdir(), "cis-ac35-fixtures-"));
  t.after(() => rmSync(evidence, { recursive: true, force: true }));
  const inputs = join(evidence, "proof-inputs");
  mkdirSync(join(inputs, "packages"), { recursive: true, mode: 0o700 });
  const lifecycle = join(evidence, "lifecycle-r2.mjs");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyPath = join(inputs, "second-publisher-test-public.key");
  const sources = new Map([
    [lifecycle, "export {};\n"],
    [join(inputs, "source-fixture-summary.json"), "{}\n"],
    [publicKeyPath, publicKey.export({ format: "der", type: "spki" }).toString("base64") + "\n"],
    [join(inputs, "packages/org.thirdparty.study-room-1.0.0.zip"), "装配测试数据一"],
    [join(inputs, "packages/org.thirdparty.study-room-1.1.0.zip"), "装配测试数据二"]
  ]);
  for (const [source, bytes] of sources) writeFileSync(source, bytes, { mode: 0o600 });
  const restricted = join(inputs, "private-evidence.txt");
  writeFileSync(restricted, "归档中与容器无关的材料", { mode: 0o600 });

  const stage = (dir) => spawnSync(process.execPath, [tool, "stage", inputs, lifecycle, dir], { encoding: "utf8" });
  const mode = (file) => statSync(file).mode & 0o777;
  const mount = join(evidence, "runtime-fixtures");
  const result = stage(mount);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(mount).sort(), Array.from(sources.keys(), (file) => basename(file)).sort());
  for (const source of sources.keys()) {
    const staged = join(mount, basename(source));
    assert.deepEqual(readFileSync(staged), readFileSync(source));
    assert.equal(mode(staged), 0o644);
    assert.equal(mode(source), 0o600);
  }
  assert.equal(mode(mount), 0o755);
  assert.equal(mode(evidence), 0o700);
  assert.equal(mode(restricted), 0o600);

  writeFileSync(publicKeyPath, privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"));
  const rejected = join(evidence, "rejected");
  assert.equal(stage(rejected).status, 1);
  assert.equal(existsSync(rejected), false);
  assert.equal(mode(publicKeyPath), 0o600);
});
