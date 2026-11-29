#!/usr/bin/env node
// W6-05 cloud host input snapshot ("参考输入快照").
//
// Honest scope: cloud-in-school is zero-dependency Node ESM with no compile or
// bundling step, so there is no "host build artifact" produced by a build chain.
// What this tool emits instead is a deterministic, canonicalized REFERENCE INPUT
// SNAPSHOT of exactly the files the cloud host reads at runtime:
//   - package.json
//   - apps/                     (host application source, executed directly)
//   - packages/                 (host libraries, executed directly)
//   - contracts/                (contract YAML/JSON read at runtime)
//   - examples/hello-campus-plugin, examples/parcel-station-plugin
//     (the two bundled reference plugins that apps/api loads by path)
//
// examples/w605-plugin-fixtures and any other test data are deliberately NOT
// host inputs: the host never reads them, so they can never appear here.
// The snapshot is not a build artifact and is never labeled as one.
//
// Canonicalization rules (snapshot format cloud-host-input-snapshot/v1):
//   - only regular files are accepted; symlinks, sockets, devices or any other
//     entry type abort the snapshot with an honest error instead of being
//     silently dropped;
//   - file modes are canonicalized to the executable bit only: 0755 when any
//     executable bit is set, 0644 otherwise;
//   - entries are sorted by posix path; content digests are sha256;
//   - the snapshot digest is sha256 over the canonical JSON-lines manifest,
//     so identical input sets always produce identical digests regardless of
//     file timestamps, ordering, or the machine performing the snapshot.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sha256Hex } from "../../packages/crypto/src/index.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const SNAPSHOT_FORMAT = "cloud-host-input-snapshot/v1";

// Positive closed-world enumeration of host runtime inputs. Anything outside
// this list (tests, tools, docs, fixtures, test data) is not part of the host.
export const HOST_INPUT_ROOTS = Object.freeze([
  "package.json",
  "apps",
  "packages",
  "contracts",
  "examples/hello-campus-plugin",
  "examples/parcel-station-plugin"
]);

function walkRegularFiles(root, repoRoot, entries) {
  if (!fs.existsSync(root)) {
    throw new Error("host input root is missing: " + path.relative(repoRoot, root));
  }
  const stat = fs.lstatSync(root);
  if (stat.isFile()) {
    entries.push(root);
    return;
  }
  if (!stat.isDirectory()) {
    throw new Error("host input root is not a regular file or directory: " + path.relative(repoRoot, root));
  }
  for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      walkRegularFiles(full, repoRoot, entries);
    } else if (entry.isFile()) {
      entries.push(full);
    } else {
      // Honest failure: never silently drop a symlink/socket/fifo/other type.
      throw new Error(
        "non-regular file type inside host inputs cannot be canonicalized: " +
        path.relative(repoRoot, full)
      );
    }
  }
}

export function hostInputEntries(repoRoot = REPO_ROOT) {
  const files = [];
  for (const rel of HOST_INPUT_ROOTS) {
    walkRegularFiles(path.join(repoRoot, rel), repoRoot, files);
  }
  const unique = [...new Set(files)].sort();
  return unique.map((full) => {
    const content = fs.readFileSync(full);
    const mode = fs.statSync(full).mode;
    const executable = (mode & 0o111) !== 0;
    return {
      path: path.relative(repoRoot, full).split(path.sep).join("/"),
      type: "file",
      mode: executable ? "0755" : "0644",
      sha256: sha256Hex(content),
      size_bytes: content.length
    };
  });
}

export function canonicalSnapshotManifest(entries) {
  return entries
    .map((entry) => [entry.path, entry.type, entry.mode, entry.sha256, String(entry.size_bytes)].join("	"))
    .join("\n") + "\n";
}

export function snapshotCloudHostInputs(repoRoot = REPO_ROOT) {
  const entries = hostInputEntries(repoRoot);
  const manifestText = canonicalSnapshotManifest(entries);
  return {
    format: SNAPSHOT_FORMAT,
    honest_nature: "reference-input-snapshot",
    not_a_build_artifact: true,
    digest_sha256: sha256Hex(Buffer.from(manifestText, "utf8")),
    entry_count: entries.length,
    entries,
    input_roots: [...HOST_INPUT_ROOTS],
    excluded: [
      {
        path: "examples/w605-plugin-fixtures",
        reason: "tested third-party plugin packages are test data, never host runtime inputs"
      },
      {
        path: "tests/",
        reason: "test harness code is not executed by the running host"
      },
      {
        path: "tools/",
        reason: "development and CI tooling is not executed by the running host"
      },
      {
        path: "docs/",
        reason: "documentation is not read by the running host"
      }
    ]
  };
}

export function writeCloudHostInputSnapshot(outDir, repoRoot = REPO_ROOT) {
  const snapshot = snapshotCloudHostInputs(repoRoot);
  fs.mkdirSync(outDir, { recursive: true });
  const manifestPath = path.join(outDir, "cloud-host-input-snapshot.json");
  const { entries, ...header } = snapshot;
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ ...header, entries }, null, 2) + "\n",
    "utf8"
  );
  return { ...header, manifest_path: manifestPath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outIndex = process.argv.indexOf("--out");
  const outDir = path.resolve(outIndex >= 0 ? process.argv[outIndex + 1] : path.join(REPO_ROOT, "build/host-input-snapshot"));
  const proof = writeCloudHostInputSnapshot(outDir, REPO_ROOT);
  process.stdout.write(JSON.stringify({ ok: true, ...proof }, null, 2) + "\n");
}
