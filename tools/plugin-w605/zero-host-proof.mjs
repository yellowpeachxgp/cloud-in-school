#!/usr/bin/env node
// W6-05 AC-35 strict zero-host-modification proof (cloud).
//
// The cloud host is zero-dependency Node ESM without a compile step, so the
// honest comparison target is the canonical host INPUT SNAPSHOT (see
// snapshot-host-inputs.mjs) rather than a build artifact. This script replaces
// the retired same-commit HEAD^{tree} self-proof, which carried no probative
// force because the plugin fixtures lived inside the very tree being hashed.
//
// Evidence produced:
//   E1 cross-tree input isolation: snapshot a pristine main checkout (no W6-05)
//      before and after injecting the third-party plugin zips at several
//      in-repo locations. Because host inputs are a positive closed-world
//      enumeration that plugin packages can never enter, the digest must stay
//      identical and no injected path may appear in the entries.
//   E2 determinism: the same tree snapshot twice yields the same digest.
//   E3 zero host special-casing: byte-scan every host input file for the
//      plugin ids and publisher ids of the W6-05 examples; any hit means the
//      host carries plugin-specific adaptation and the proof fails.
// The runtime half of the proof (full lifecycle executed with plugin zips that
// never exist inside the host tree, before/after snapshot unchanged) lives in
// tests/plugin-w605-stage2-acceptance.test.mjs and runs in the cloud gate.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { snapshotCloudHostInputs } from "./snapshot-host-inputs.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const PLUGIN_SPECIFIC_MARKERS = [
  "cn.edu.haut.repair-club",
  "org.thirdparty.study-room",
  "org.thirdparty.weak-open-url-probe",
  "w605-official-repair-club-example",
  "w605-third-party-example-publisher"
];

function parseArgs(argv) {
  const args = { mainSha: null, pluginDir: null, evidenceDir: null, workDir: null, repoGitDir: null };
  for (let i = 2; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === "--main-sha") args.mainSha = value;
    else if (key === "--plugin-dir") args.pluginDir = value;
    else if (key === "--evidence-dir") args.evidenceDir = value;
    else if (key === "--work-dir") args.workDir = value;
    else if (key === "--repo-git-dir") args.repoGitDir = value;
    else throw new Error("unknown argument: " + key);
  }
  if (!args.mainSha || !args.pluginDir || !args.evidenceDir) {
    throw new Error("usage: zero-host-proof.mjs --main-sha SHA --plugin-dir DIR --evidence-dir DIR [--work-dir DIR] [--repo-git-dir DIR]");
  }
  return args;
}

function git(gitDir, args) {
  return execFileSync("git", ["--git-dir=" + gitDir, ...args], { encoding: "utf8" }).trim();
}

function scanHostInputSpecialCasing(repoRoot) {
  const snapshot = snapshotCloudHostInputs(repoRoot);
  const hits = [];
  for (const entry of snapshot.entries) {
    const content = fs.readFileSync(path.join(repoRoot, entry.path));
    for (const marker of PLUGIN_SPECIFIC_MARKERS) {
      if (content.includes(marker)) {
        hits.push({ path: entry.path, marker });
      }
    }
  }
  return { hits, digest: snapshot.digest_sha256, entry_count: snapshot.entry_count };
}

function main() {
  const args = parseArgs(process.argv);
  const repoGitDir = args.repoGitDir
    ? path.resolve(args.repoGitDir)
    : execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  const workDir = args.workDir
    ? path.resolve(args.workDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), "w605-cloud-zero-host-proof-"));
  const evidenceDir = path.resolve(args.evidenceDir);
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(evidenceDir, { recursive: true });

  const zips = fs.readdirSync(args.pluginDir).filter((name) => name.endsWith(".zip"));
  if (zips.length === 0) throw new Error("no .zip plugin packages in " + args.pluginDir);

  const treeA = path.join(workDir, "tree-a");
  const cleanup = () => {
    try {
      if (fs.existsSync(treeA)) git(repoGitDir, ["worktree", "remove", "--force", treeA]);
      git(repoGitDir, ["worktree", "prune"]);
    } catch {
      // best-effort cleanup; evidence must not depend on it
    }
  };

  try {
    cleanup();
    git(repoGitDir, ["worktree", "add", "--detach", treeA, args.mainSha]);

    const evidence = {
      proof: "w605-cloud-zero-host-proof/v2",
      methodology: "pristine-main input snapshot before/after plugin zip injection + determinism + host-input special-casing scan; HEAD^{tree} self-proof retired",
      main_sha: args.mainSha,
      plugin_zip_count: zips.length
    };

    // E2 determinism first: same pristine tree, two independent computations.
    const snap1 = snapshotCloudHostInputs(treeA);
    const snap2 = snapshotCloudHostInputs(treeA);
    evidence.determinism = {
      first_digest: snap1.digest_sha256,
      second_digest: snap2.digest_sha256,
      identical: snap1.digest_sha256 === snap2.digest_sha256
    };
    if (!evidence.determinism.identical) {
      evidence.verdict = "FAIL_NON_DETERMINISTIC_SNAPSHOT";
      finish(evidence, evidenceDir);
      return 1;
    }

    // E1a: inject plugin zips at non-input locations (the committed fixture
    // location, the repo root, and tools/) and re-snapshot. Host inputs are a
    // positive closed-world enumeration that plugin packages can never enter,
    // so the digest must stay identical and no injected path may appear.
    const injectionRoots = [
      "examples/w605-plugin-fixtures",
      "w605-plugin-fixtures",
      "tools/w605-plugin-fixtures"
    ];
    for (const rel of injectionRoots) {
      const target = path.join(treeA, rel);
      fs.mkdirSync(target, { recursive: true });
      for (const zip of zips) {
        fs.copyFileSync(path.join(args.pluginDir, zip), path.join(target, zip));
      }
    }
    const snapAfter = snapshotCloudHostInputs(treeA);
    const injectedPathsInSnapshot = snapAfter.entries.filter((entry) =>
      injectionRoots.some((rel) => entry.path.startsWith(rel + "/"))
    ).map((entry) => entry.path);
    evidence.cross_tree = {
      digest_before_injection: snap1.digest_sha256,
      digest_after_injection: snapAfter.digest_sha256,
      identical: snap1.digest_sha256 === snapAfter.digest_sha256,
      injected_paths_in_snapshot: injectedPathsInSnapshot,
      note: "plugin zips are test data outside the positive closed-world host input enumeration; equality proves injection cannot enter or alter host runtime inputs"
    };

    // E1b sensitivity control: the comparison instrument must not be vacuous.
    // Flip one byte of an existing host input file inside the injected tree and
    // verify the digest changes; a snapshot that cannot detect input mutation
    // would prove nothing. The mutated tree is throwaway evidence scratch only.
    const sensorTarget = path.join(treeA, "package.json");
    const originalPackage = fs.readFileSync(sensorTarget, "utf8");
    fs.writeFileSync(sensorTarget, originalPackage + "\n", "utf8");
    const snapMutated = snapshotCloudHostInputs(treeA);
    fs.writeFileSync(sensorTarget, originalPackage, "utf8");
    evidence.sensitivity_control = {
      digest_before_mutation: snapAfter.digest_sha256,
      digest_after_mutation: snapMutated.digest_sha256,
      mutation_detected: snapMutated.digest_sha256 !== snapAfter.digest_sha256,
      mutated_input: "package.json (one appended newline, restored afterwards)"
    };

    // Untracked audit of the injected tree: only the injection directories may appear.
    const status = execFileSync("git", ["-C", treeA, "status", "--porcelain", "-uall"], { encoding: "utf8" });
    const unexpected = status.split("\n").filter(Boolean).filter((line) =>
      !injectionRoots.some((rel) => line.startsWith("?? " + rel + "/"))
    );
    evidence.untracked_audit = {
      line_count: status.split("\n").filter(Boolean).length,
      unexpected_lines: unexpected,
      clean: unexpected.length === 0
    };

    // E3: scan the branch checkout host inputs for plugin-specific markers.
    const scan = scanHostInputSpecialCasing(REPO_ROOT);
    evidence.host_input_special_casing = {
      scanned_entry_count: scan.entry_count,
      markers: PLUGIN_SPECIFIC_MARKERS,
      hits: scan.hits,
      clean: scan.hits.length === 0
    };

    const pass = evidence.cross_tree.identical &&
      injectedPathsInSnapshot.length === 0 &&
      evidence.sensitivity_control.mutation_detected &&
      evidence.untracked_audit.clean &&
      evidence.host_input_special_casing.clean;
    evidence.verdict = pass ? "PASS_INPUTS_EQUAL" : "FAIL";
    finish(evidence, evidenceDir);
    return pass ? 0 : 1;
  } finally {
    cleanup();
  }
}

function finish(evidence, evidenceDir) {
  const out = path.join(evidenceDir, "cloud-zero-host-proof-evidence.json");
  fs.writeFileSync(out, JSON.stringify(evidence, null, 2) + "\n", "utf8");
  process.stdout.write("[cloud-zero-host-proof] verdict=" + evidence.verdict + " evidence=" + out + "\n");
}

process.exitCode = main();
