import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";
import { REPO_ROOT } from "../packages/contracts/src/index.mjs";
import { buildW605ExamplePlugins } from "../tools/plugin-w605/build-example-plugins.mjs";
import {
  artifactMapForInstall,
  decodePackZipBase64,
  assertSameRuntimeEvidence,
  captureCloudRuntimeEvidence,
  createPluginUser,
  fixtureZipPath,
  installUnpackedPlugin,
  invokeCommand,
  lifecycle,
  unpackPackZipFile
} from "./helpers/plugin-w605.mjs";

let fixtureRoot = null;
let fixtures = null;

function trustRoot() {
  return {
    [fixtures.official.publisher_id]: fixtures.official.public_key_base64,
    [fixtures.unofficial.publisher_id]: fixtures.unofficial.public_key_base64
  };
}

function newPluginApp(extra = {}) {
  return createCampusCloudApp({
    requireAdminAccess: false,
    pluginTrustedPublisherKeys: trustRoot(),
    ...extra
  });
}

function unpackGenerated(plugin, version) {
  return unpackPackZipFile(fixtureZipPath(fixtureRoot, plugin.plugin_id, version));
}

async function installGenerated(app, headers, plugin, version, options = {}) {
  return installUnpackedPlugin(app, headers, unpackGenerated(plugin, version), options);
}

before(() => {
  // Plugin packages are generated fresh by the real dis-plugin CLI toolchain into
  // a temporary directory OUTSIDE the host repository tree, exactly the position
  // a third-party plugin developer is in. The host never ships, embeds, or reads
  // these bytes from its own source tree.
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dis-w605-acceptance-fixtures-"));
  fixtures = buildW605ExamplePlugins(fixtureRoot);
});

after(() => {
  if (fixtureRoot) fs.rmSync(fixtureRoot, { recursive: true, force: true });
});

test("W6-05 AC-34 cloud: official repair-club example completes load -> slot render -> open_url/show_data -> permission-gated upgrade -> rollback -> uninstall", async () => {
  const plugin = fixtures.official;
  const pluginId = plugin.plugin_id;
  const app = newPluginApp();
  const { user, headers } = createPluginUser(app, "w605_official_user");

  // Content honesty evidence is part of the signed artifact bytes that get
  // installed: the visible card carries UNVERIFIED/SIMULATED badges and the
  // signup action is labeled as a simulated demo link, never a real entry.
  const unpackedV1 = unpackGenerated(plugin, "1.0.0");
  const cardJson = JSON.parse(unpackedV1.artifactMap["cards/repair-club-booking-card.json"].toString("utf8"));
  const badgeValues = cardJson.nodes.filter((node) => node.kind === "Badge").map((node) => node.value);
  assert.ok(badgeValues.includes("UNVERIFIED"), "visible card must carry the UNVERIFIED badge");
  assert.ok(badgeValues.includes("SIMULATED"), "visible card must carry the SIMULATED badge");
  const actionNode = cardJson.nodes.find((node) => node.kind === "ActionButton");
  const actionNodeIndex = cardJson.nodes.findIndex((node) => node.kind === "ActionButton");
  assert.equal(cardJson.nodes.length <= 6, true, "campus.services maxNodes=6 must not truncate the official card");
  assert.equal(actionNodeIndex >= 0 && actionNodeIndex < 6, true, "open_url action must remain inside the rendered node budget");
  assert.match(actionNode.label, /非真实入口/);
  assert.match(actionNode.value, /SIMULATED/);
  const dataPackJson = JSON.parse(unpackedV1.artifactMap["assets/service-data.json"].toString("utf8"));
  assert.equal(dataPackJson.signup_link_status, "SIMULATED_DEMO_LINK_NOT_REAL_ENTRY");
  assert.match(dataPackJson.note, /演示用示例链接（非真实入口）/);
  assert.equal(dataPackJson.service.signup_url, "https://repair-club.example/appointment");

  const installV1 = await installUnpackedPlugin(app, headers, unpackedV1);
  assert.equal(installV1.status, 201, JSON.stringify(installV1.body));
  assert.equal(installV1.body.data.active_version, "1.0.0");
  assert.deepEqual(installV1.body.data.granted_permissions, ["ui.slot.render", "network.request"]);

  const renderedV1 = app.pluginBroker.getResolvedUiSlotDescriptors(user.id, "campus.services", { schoolId: "haut" });
  assert.ok(renderedV1.some((slot) => slot.plugin_id === pluginId && slot.title === "计算机服务社维修预约"));
  assert.equal(renderedV1.find((slot) => slot.plugin_id === pluginId)?.plugin_version, "1.0.0");

  const openUrl = await invokeCommand(app, headers, pluginId, "open-signup", {
    payload: { note: "user-controlled input is never echoed" }
  });
  assert.equal(openUrl.status, 200, JSON.stringify(openUrl.body));
  assert.equal(openUrl.body.data.output.type, "open_url");
  assert.equal(openUrl.body.data.output.url, "https://repair-club.example/appointment");

  const showData = await invokeCommand(app, headers, pluginId, "show-service-data");
  assert.equal(showData.status, 200, JSON.stringify(showData.body));
  assert.equal(showData.body.data.output.type, "show_data");
  assert.match(showData.body.data.output.data_text, /计算机服务社维修预约/);
  assert.match(showData.body.data.output.data_text, /清灰保养/);
  assert.match(showData.body.data.output.data_text, /20 元/);
  assert.match(showData.body.data.output.data_text, /UNVERIFIED/);
  assert.match(showData.body.data.output.data_text, /SIMULATED_DEMO_LINK_NOT_REAL_ENTRY/);

  const upgrade = await installGenerated(app, headers, plugin, "1.1.0");
  assert.equal(upgrade.status, 201, JSON.stringify(upgrade.body));
  assert.equal(upgrade.body.data.status, "PENDING_PERMISSION_REVIEW");
  assert.equal(upgrade.body.data.active_version, "1.0.0");
  assert.equal(upgrade.body.data.pending_version, "1.1.0");
  assert.deepEqual(upgrade.body.data.granted_permissions, ["ui.slot.render", "network.request"]);
  assert.deepEqual(upgrade.body.data.pending_permissions, ["storage.scoped"]);

  const oldVersionStillRendered = app.pluginBroker.getResolvedUiSlotDescriptors(user.id, "campus.services", { schoolId: "haut" })
    .find((slot) => slot.plugin_id === pluginId);
  assert.equal(oldVersionStillRendered?.plugin_version, "1.0.0");

  const readInstallation = () => app.inject({
    method: "GET", url: "/api/v1/plugins/" + pluginId + "/installation?school_id=haut", headers
  });
  const pending = await readInstallation();
  assert.equal(pending.status, 200);
  assert.equal(pending.headers.etag, upgrade.headers.etag);
  assert.deepEqual(pending.body.data.pending_permissions, ["storage.scoped"]);
  const preference = () => app.pluginBroker.getPluginStorage(user.id, pluginId, "queue-preference", { schoolId: "haut" });
  const cache = () => app.pluginBroker.getPluginStorage(user.id, pluginId, "card-cache", { schoolId: "haut", cache: true });
  assert.throws(preference, { code: "PLUGIN_PERMISSION_DENIED" });
  assert.throws(cache, { code: "PLUGIN_PERMISSION_DENIED" });
  const confirm = await lifecycle(app, { ...headers, "If-Match": pending.headers.etag }, pluginId, { action: "ENABLE" });
  assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
  assert.equal(confirm.body.data.active_version, "1.1.0");
  assert.deepEqual(confirm.body.data.granted_permissions, ["ui.slot.render", "network.request", "storage.scoped"]);

  app.pluginBroker.putPluginStorage(user.id, pluginId, "queue-preference", { notify: true }, { schoolId: "haut" });
  app.pluginBroker.putPluginStorage(user.id, pluginId, "card-cache", { warm: true }, { schoolId: "haut", cache: true });
  assert.equal(app.pluginBroker.pluginDataCounts(confirm.body.data.installation_id).storage_entries, 1);
  assert.equal(app.pluginBroker.pluginDataCounts(confirm.body.data.installation_id).cache_entries, 1);

  assert.equal(preference().plugin_version, "1.1.0");
  assert.deepEqual(preference().value, { notify: true });
  assert.deepEqual(cache().value, { warm: true });
  const rollback = await lifecycle(app, { ...headers, "If-Match": confirm.headers.etag }, pluginId, { action: "ROLLBACK" });
  assert.equal(rollback.status, 200, JSON.stringify(rollback.body));
  assert.equal(rollback.body.data.active_version, "1.0.0");
  assert.deepEqual(rollback.body.data.granted_permissions, ["ui.slot.render", "network.request"]);
  assert.equal((await readInstallation()).headers.etag, rollback.headers.etag);
  assert.throws(preference, { code: "PLUGIN_PERMISSION_DENIED" });
  assert.throws(cache, { code: "PLUGIN_PERMISSION_DENIED" });

  const uninstall = await lifecycle(app, headers, pluginId, { action: "UNINSTALL" });
  assert.equal(uninstall.status, 200, JSON.stringify(uninstall.body));
  assert.equal(uninstall.body.data.status, "UNINSTALLED");
  assert.equal(uninstall.body.data.cleanup.permission_grants >= 1, true);
  assert.equal(uninstall.body.data.cleanup.storage_entries, 1);
  assert.equal(uninstall.body.data.cleanup.cache_entries, 1);
  assert.equal(app.pluginBroker.getResolvedUiSlotDescriptors(user.id, "campus.services", { schoolId: "haut" }).length, 0);
});

test("W6-05 AC-35 cloud: second-publisher example completes lifecycle with plugin bytes outside the host tree and host inputs unchanged", async () => {
  // Runtime non-interference baseline: canonical host input snapshot plus the
  // full-coverage untracked/modified source audit, captured before the lifecycle.
  const beforeEvidence = captureCloudRuntimeEvidence();

  const plugin = fixtures.unofficial;
  const pluginId = plugin.plugin_id;
  // The plugin zip bytes exist only inside the external temporary fixture root,
  // never in the host tree; the lifecycle below is exactly what a third-party
  // publisher can do without any host source or input modification.
  assert.equal(fixtureZipPath(fixtureRoot, pluginId, "1.0.0").startsWith(REPO_ROOT), false);
  const app = createCampusCloudApp({
    requireAdminAccess: false,
    pluginTrustedPublisherKeys: { [plugin.publisher_id]: plugin.public_key_base64 }
  });
  const { user, headers } = createPluginUser(app, "w605_unofficial_user");

  const installV1 = await installGenerated(app, headers, plugin, "1.0.0");
  assert.equal(installV1.status, 201, JSON.stringify(installV1.body));
  assert.ok(app.pluginBroker.getResolvedUiSlotDescriptors(user.id, "campus.services", { schoolId: "haut" })
    .some((slot) => slot.plugin_id === pluginId && slot.plugin_version === "1.0.0"));

  const invoke = await invokeCommand(app, headers, pluginId, "open-signup");
  assert.equal(invoke.status, 200, JSON.stringify(invoke.body));
  assert.equal(invoke.body.data.output.type, "open_url");
  assert.equal(invoke.body.data.output.url, "https://thirdparty.example/study-room");

  const upgrade = await installGenerated(app, headers, plugin, "1.1.0");
  assert.equal(upgrade.body.data.status, "PENDING_PERMISSION_REVIEW");
  assert.equal(upgrade.body.data.active_version, "1.0.0");
  const confirm = await lifecycle(app, { ...headers, "If-Match": upgrade.headers.etag }, pluginId, { action: "ENABLE" });
  assert.equal(confirm.body.data.active_version, "1.1.0");
  const rollback = await lifecycle(app, headers, pluginId, { action: "ROLLBACK" });
  assert.equal(rollback.body.data.active_version, "1.0.0");
  assert.deepEqual(rollback.body.data.granted_permissions, ["ui.slot.render", "network.request"]);
  const uninstall = await lifecycle(app, headers, pluginId, { action: "UNINSTALL" });
  assert.equal(uninstall.body.data.status, "UNINSTALLED");

  const afterEvidence = captureCloudRuntimeEvidence();
  assertSameRuntimeEvidence(beforeEvidence, afterEvidence, assert);
  console.log("[W6-05 AC-35 cloud zero-host-runtime-evidence]", JSON.stringify({
    input_snapshot_format: afterEvidence.input_snapshot_format,
    input_snapshot_digest: afterEvidence.input_snapshot_digest,
    input_snapshot_entry_count: afterEvidence.input_snapshot_entry_count,
    plugin_id: pluginId,
    publisher_id: plugin.publisher_id,
    plugin_bytes_location: "external-temp-dir-outside-host-tree",
    result: "UNCHANGED"
  }));
});

test("W6-05 AC-35 cloud supplement: committed reference fixtures are valid signed packages installable through the public API", async () => {
  // The committed base64 fixtures in examples/ are reproducibility evidence shared
  // with the Android end. They are test data, never host runtime inputs; this test
  // proves the exact committed bytes remain valid, installable packages.
  const fixtureDir = path.join(REPO_ROOT, "examples/w605-plugin-fixtures");
  const fixtureManifest = JSON.parse(fs.readFileSync(path.join(fixtureDir, "fixture-manifest.json"), "utf8"));
  const publisherKeys = JSON.parse(fs.readFileSync(path.join(fixtureDir, "publisher-keys.json"), "utf8")).publishers;
  const pluginId = fixtureManifest.unofficial.plugin_id;
  const publisherId = fixtureManifest.unofficial.publisher_id;
  const publicKey = publisherKeys[publisherId];
  assert.equal(typeof publicKey, "string");
  const app = createCampusCloudApp({
    requireAdminAccess: false,
    pluginTrustedPublisherKeys: { [publisherId]: publicKey }
  });
  const { user, headers } = createPluginUser(app, "w605_committed_fixture_user");
  const unpackStatic = (version) => decodePackZipBase64(path.join(fixtureDir, pluginId + "-" + version + ".zip.base64"));

  const installV1 = await installUnpackedPlugin(app, headers, unpackStatic("1.0.0"));
  assert.equal(installV1.status, 201, JSON.stringify(installV1.body));
  assert.ok(app.pluginBroker.getResolvedUiSlotDescriptors(user.id, "campus.services", { schoolId: "haut" })
    .some((slot) => slot.plugin_id === pluginId && slot.plugin_version === "1.0.0"));
  const invoke = await invokeCommand(app, headers, pluginId, "open-signup");
  assert.equal(invoke.status, 200, JSON.stringify(invoke.body));
  assert.equal(invoke.body.data.output.url, "https://thirdparty.example/study-room");
  const uninstall = await lifecycle(app, headers, pluginId, { action: "UNINSTALL" });
  assert.equal(uninstall.body.data.status, "UNINSTALLED");
});

test("W6-05 AC-36 cloud: plugin errors, cross-account access, signature substitution, malicious input, and rollback/host-storage tamper fail closed", async () => {
  const official = fixtures.official;
  const unofficial = fixtures.unofficial;

  // 插件出错/恶意输入：未知声明式命令类型与未声明命令都被拒绝；声明式响应不回显 payload。
  {
    const app = newPluginApp();
    const { headers } = createPluginUser(app, "w605_failure_user");
    assert.equal((await installGenerated(app, headers, unofficial, "1.0.0")).status, 201);
    const unsupported = await invokeCommand(app, headers, unofficial.plugin_id, "unsupportedProbe", {
      payload: { attack: "MALICIOUS_PAYLOAD_NEVER_ECHO" }
    });
    assert.equal(unsupported.status, 400);
    assert.equal(unsupported.body.error.code, "PLUGIN_COMMAND_UNSUPPORTED");
    const undeclared = await invokeCommand(app, headers, unofficial.plugin_id, "notDeclared", {});
    assert.equal(undeclared.status, 400);
    assert.equal(undeclared.body.error.code, "BAD_REQUEST");
    const safeInvoke = await invokeCommand(app, headers, unofficial.plugin_id, "open-signup", {
      payload: { attack: "MALICIOUS_PAYLOAD_NEVER_ECHO", script: "process.exit(1)" }
    });
    assert.equal(safeInvoke.status, 200);
    assert.equal(JSON.stringify(safeInvoke.body).includes("MALICIOUS_PAYLOAD_NEVER_ECHO"), false);
  }

  // 跨端对齐负例：open_url 携带 fragment 或 userInfo 时，与 Android 同样拒绝。
  {
    const app = newPluginApp();
    const { headers } = createPluginUser(app, "w605_url_alignment_user");
    assert.equal((await installGenerated(app, headers, unofficial, "1.0.0")).status, 201);
    const fragmentProbe = await invokeCommand(app, headers, unofficial.plugin_id, "probe-fragment-url");
    assert.equal(fragmentProbe.status, 403, JSON.stringify(fragmentProbe.body));
    assert.equal(fragmentProbe.body.error.code, "PLUGIN_PERMISSION_DENIED");
    const userinfoProbe = await invokeCommand(app, headers, unofficial.plugin_id, "probe-userinfo-url");
    assert.equal(userinfoProbe.status, 403, JSON.stringify(userinfoProbe.body));
    assert.equal(userinfoProbe.body.error.code, "PLUGIN_PERMISSION_DENIED");
  }

  // 跨端对齐负例：open_url 即便声明的 required_permission 已授予，只要未授予
  // network.request 就必须拒绝（Android 端同一规则以最严端为准）。
  {
    const weakProbe = fixtures.weak_probe;
    const app = newPluginApp();
    const { headers } = createPluginUser(app, "w605_weak_probe_user");
    const install = await installUnpackedPlugin(app, headers, unpackGenerated(weakProbe, "1.0.0"));
    assert.equal(install.status, 201, JSON.stringify(install.body));
    assert.deepEqual(install.body.data.granted_permissions, ["ui.slot.render"]);
    const denied = await invokeCommand(app, headers, weakProbe.plugin_id, "open-signup");
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.error.code, "PLUGIN_PERMISSION_DENIED");
    assert.match(denied.body.error.message, /network\.request/);
  }

  // 权限不足：逐项撤销 network.request 后 open_url 立即拒绝，show_data 仍按剩余授权可用。
  {
    const app = newPluginApp();
    const { headers } = createPluginUser(app, "w605_permission_user");
    assert.equal((await installGenerated(app, headers, official, "1.0.0")).status, 201);
    const revoke = await lifecycle(app, headers, official.plugin_id, {
      action: "REVOKE_PERMISSION",
      permission: "network.request"
    });
    assert.equal(revoke.status, 200);
    const denied = await invokeCommand(app, headers, official.plugin_id, "open-signup", {
      requested_origin: "https://repair-club.example"
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, "PLUGIN_PERMISSION_DENIED");
    const stillAllowed = await invokeCommand(app, headers, official.plugin_id, "show-service-data");
    assert.equal(stillAllowed.status, 200);
  }

  // 跨账号访问：用户 B 无法调用用户 A 的插件安装实例，也看不到槽位。
  {
    const app = newPluginApp();
    const userA = createPluginUser(app, "w605_scope_user_a");
    const userB = createPluginUser(app, "w605_scope_user_b");
    assert.equal((await installGenerated(app, userA.headers, official, "1.0.0")).status, 201);
    const crossUser = await invokeCommand(app, userB.headers, official.plugin_id, "open-signup");
    assert.equal(crossUser.status, 403);
    assert.equal(crossUser.body.error.code, "PLUGIN_PERMISSION_DENIED");
    assert.equal(app.pluginBroker.getResolvedUiSlotDescriptors(userB.user.id, "campus.services", { schoolId: "haut" }).length, 0);
  }

  // 签名替换：安装请求携带第二发布者公钥不能覆盖宿主按 publisher/key_id 配置的信任根。
  {
    const app = newPluginApp();
    const { headers } = createPluginUser(app, "w605_signature_user");
    const replaced = await installGenerated(app, headers, official, "1.0.0", {
      publicKeyBase64: unofficial.public_key_base64
    });
    assert.equal(replaced.status, 400);
    assert.equal(replaced.body.error.code, "PLUGIN_SIGNATURE_INVALID");
    assert.equal(app.pluginBroker.packages.has(official.plugin_id + "@1.0.0"), false);
  }

  // 升级/回滚反例：确认升级后，篡改回滚目标版本；ROLLBACK 拒绝且当前 1.1.0 不变。
  {
    const app = newPluginApp();
    const { user, headers } = createPluginUser(app, "w605_rollback_tamper_user");
    assert.equal((await installGenerated(app, headers, official, "1.0.0")).status, 201);
    const upgrade = await installGenerated(app, headers, official, "1.1.0");
    assert.equal(upgrade.status, 201);
    const confirm = await lifecycle(app, { ...headers, "If-Match": upgrade.headers.etag }, official.plugin_id, { action: "ENABLE" });
    assert.equal(confirm.status, 200);
    const pkgV1 = app.pluginBroker.packages.get(official.plugin_id + "@1.0.0");
    pkgV1.artifactMap["assets/service-data.json"] = Buffer.from("tampered rollback target", "utf8").toString("base64");
    const rollback = await lifecycle(app, headers, official.plugin_id, { action: "ROLLBACK" });
    assert.equal(rollback.status, 400);
    assert.equal(rollback.body.error.code, "PLUGIN_SIGNATURE_INVALID");
    const installation = app.pluginBroker._findInstallation(user.id, official.plugin_id, "haut")?.installation;
    assert.equal(installation?.active_version, "1.1.0");
    assert.deepEqual(installation?.granted_permissions, ["ui.slot.render", "network.request", "storage.scoped"]);
  }

  // 宿主持久化故障/篡改：活动包摘要不匹配时 invoke 与 UI 描述符 fail-closed，另一插件不受影响。
  {
    const app = newPluginApp();
    const { user, headers } = createPluginUser(app, "w605_host_failure_user");
    assert.equal((await installGenerated(app, headers, official, "1.0.0")).status, 201);
    assert.equal((await installGenerated(app, headers, unofficial, "1.0.0")).status, 201);
    const activePkg = app.pluginBroker.packages.get(official.plugin_id + "@1.0.0");
    activePkg.artifactMap["assets/service-data.json"] = Buffer.from("host storage corruption", "utf8").toString("base64");
    const denied = await invokeCommand(app, headers, official.plugin_id, "show-service-data");
    assert.equal(denied.status, 400);
    assert.equal(denied.body.error.code, "PLUGIN_SIGNATURE_INVALID");
    const slots = app.pluginBroker.getResolvedUiSlotDescriptors(user.id, "campus.services", { schoolId: "haut" });
    assert.equal(slots.some((slot) => slot.plugin_id === official.plugin_id), false);
    assert.equal(slots.some((slot) => slot.plugin_id === unofficial.plugin_id), true);
    assert.equal(activePkg.security_state, "COMPROMISED");
  }
});
