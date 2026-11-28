#!/usr/bin/env node
// W6-05 cloud host artifact proof helper. The cloud repository is zero-dependency
// Node ESM and has no transpilation step; its reproducible host artifact is therefore
// a deterministic ZIP of the exact runnable host inputs (API sources, package sources,
// and package.json), with fixed ZIP timestamps and sorted entries.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writePluginPackageZip } from "../../packages/plugin-sdk/src/package-zip.mjs";
import { sha256Hex } from "../../packages/crypto/src/index.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function walkFiles(root, filter = () => true) {
  const result = [];
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile() && filter(full)) {
        result.push(full);
      }
    }
  }
  if (fs.existsSync(root)) visit(root);
  return result;
}

export function cloudHostArtifactEntries(repoRoot = REPO_ROOT) {
  const files = [path.join(repoRoot, "package.json")];
  for (const root of [path.join(repoRoot, "apps/api/src"), path.join(repoRoot, "packages")]) {
    files.push(...walkFiles(root, (file) => file.endsWith(".mjs") && !/(^|[\\\/])test([\\\/]|$)/.test(file)));
  }
  const unique = [...new Set(files)].sort();
  return unique.map((full) => [
    path.relative(repoRoot, full).split(path.sep).join("/"),
    fs.readFileSync(full)
  ]);
}

export function buildCloudHostArtifact(repoRoot = REPO_ROOT) {
  const entries = cloudHostArtifactEntries(repoRoot);
  const bytes = writePluginPackageZip(entries);
  return {
    bytes,
    sha256: sha256Hex(bytes),
    size_bytes: bytes.length,
    entry_count: entries.length,
    format: "cloud-host-runtime-zip/v1"
  };
}

export function writeCloudHostArtifact(outDir, repoRoot = REPO_ROOT) {
  const artifact = buildCloudHostArtifact(repoRoot);
  fs.mkdirSync(outDir, { recursive: true });
  const zipPath = path.join(outDir, "cloud-host-runtime.zip");
  fs.writeFileSync(zipPath, artifact.bytes);
  const proof = {
    format: artifact.format,
    zip_path: zipPath,
    zip_sha256: artifact.sha256,
    size_bytes: artifact.size_bytes,
    entry_count: artifact.entry_count
  };
  fs.writeFileSync(path.join(outDir, "cloud-host-runtime.sha256.json"), JSON.stringify(proof, null, 2) + "\n", "utf8");
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outIndex = process.argv.indexOf("--out");
  const outDir = path.resolve(outIndex >= 0 ? process.argv[outIndex + 1] : path.join(REPO_ROOT, "build/host-artifact"));
  const proof = writeCloudHostArtifact(outDir, REPO_ROOT);
  process.stdout.write(JSON.stringify({ ok: true, ...proof }, null, 2) + "\n");
}
