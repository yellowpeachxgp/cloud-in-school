import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { REPO_ROOT } from "../../packages/contracts/src/index.mjs";
import { unpackPluginPackage } from "../../packages/plugin-sdk/src/package-zip.mjs";
import { snapshotCloudHostInputs } from "../../tools/plugin-w605/snapshot-host-inputs.mjs";

export function decodePackZipBase64(file) {
  return unpackPluginPackage(Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64"));
}

export function unpackPackZipFile(file) {
  return unpackPluginPackage(fs.readFileSync(file));
}

export function artifactMapForInstall(unpacked) {
  return Object.fromEntries(
    Object.entries(unpacked.artifactMap).map(([artifactPath, bytes]) => [
      artifactPath,
      Buffer.isBuffer(bytes) ? bytes.toString("utf8") : String(bytes)
    ])
  );
}

export async function installUnpackedPlugin(app, headers, unpacked, { schoolId = "haut", publicKeyBase64 = null } = {}) {
  return app.inject({
    method: "POST",
    url: "/api/v1/plugins/install",
    headers,
    body: {
      manifest: unpacked.manifest,
      artifact_map: artifactMapForInstall(unpacked),
      school_id: schoolId,
      ...(publicKeyBase64 ? { public_key_base64: publicKeyBase64 } : {})
    }
  });
}

export function createPluginUser(app, subject, displayName = "W6-05 Plugin User") {
  const user = app.store.findOrCreateCloudUser({
    issuer: "https://sso.xpeach.codes/t/acme",
    subject,
    displayName
  });
  const session = app.identity.issueDeviceSession(user, "Android");
  return { user, headers: { authorization: "Bearer " + session.access_token } };
}

export async function invokeCommand(app, headers, pluginId, commandName, body = {}) {
  return app.inject({
    method: "POST",
    url: "/api/v1/plugins/" + pluginId + "/commands/" + commandName + "/invoke",
    headers,
    body
  });
}

export async function lifecycle(app, headers, pluginId, body) {
  return app.inject({
    method: "POST",
    url: "/api/v1/plugins/" + pluginId + "/lifecycle",
    headers,
    body
  });
}

function gitOutput(args) {
  return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}

// Runtime non-interference evidence: the canonical host input snapshot digest
// plus the full-coverage untracked/modified source audit. This never inspects
// HEAD^{tree}: it is not a self-referential tree hash but a measure of whether
// executing the plugin lifecycle writes anything into the host source/input
// tree. The zero-host build-input proof itself lives in
// tools/plugin-w605/zero-host-proof.mjs.
export function captureCloudRuntimeEvidence() {
  const snapshot = snapshotCloudHostInputs(REPO_ROOT);
  return {
    input_snapshot_format: snapshot.format,
    input_snapshot_digest: snapshot.digest_sha256,
    input_snapshot_entry_count: snapshot.entry_count,
    untracked_or_modified: gitOutput(["status", "--porcelain", "-uall"]).split("\n").filter(Boolean).sort()
  };
}

export function assertSameRuntimeEvidence(before, after, assert) {
  assert.equal(after.input_snapshot_format, before.input_snapshot_format);
  assert.equal(
    after.input_snapshot_digest,
    before.input_snapshot_digest,
    "cloud host input snapshot digest must be unchanged by the plugin lifecycle"
  );
  assert.equal(after.input_snapshot_entry_count, before.input_snapshot_entry_count);
  assert.deepEqual(
    after.untracked_or_modified,
    before.untracked_or_modified,
    "no untracked or modified source file may appear during the plugin lifecycle"
  );
}

export function fixtureZipPath(fixtureRoot, pluginId, version) {
  return path.join(fixtureRoot, pluginId + "-" + version + ".zip");
}
