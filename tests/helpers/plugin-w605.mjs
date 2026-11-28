import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { REPO_ROOT } from "../../packages/contracts/src/index.mjs";
import { unpackPluginPackage } from "../../packages/plugin-sdk/src/package-zip.mjs";
import { buildCloudHostArtifact } from "../../tools/plugin-w605/build-host-artifact.mjs";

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

export function cloudZeroHostProof() {
  const artifact = buildCloudHostArtifact(REPO_ROOT);
  return {
    git_tree: gitOutput(["rev-parse", "HEAD^{tree}"]),
    tracked_diff_names: gitOutput(["diff", "--name-only"]).split("\n").filter(Boolean).sort(),
    staged_diff_names: gitOutput(["diff", "--cached", "--name-only"]).split("\n").filter(Boolean).sort(),
    artifact_format: artifact.format,
    artifact_sha256: artifact.sha256,
    artifact_size_bytes: artifact.size_bytes,
    artifact_entry_count: artifact.entry_count
  };
}

export function assertSameZeroHostProof(before, after, assert) {
  assert.equal(after.git_tree, before.git_tree, "git rev-parse HEAD^{tree} must be unchanged");
  assert.deepEqual(after.tracked_diff_names, before.tracked_diff_names, "tracked host working-tree diff must be unchanged");
  assert.deepEqual(after.staged_diff_names, before.staged_diff_names, "staged host diff must be unchanged");
  assert.equal(after.artifact_sha256, before.artifact_sha256, "cloud deterministic host artifact SHA-256 must be unchanged");
  assert.equal(after.artifact_size_bytes, before.artifact_size_bytes);
  assert.equal(after.artifact_entry_count, before.artifact_entry_count);
}

export function fixtureZipPath(fixtureRoot, pluginId, version) {
  return path.join(fixtureRoot, pluginId + "-" + version + ".zip");
}
