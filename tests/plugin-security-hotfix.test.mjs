import test from "node:test";
import { SnapshotFs } from "./helpers/snapshot-fs.mjs";
import { bindPluginCenter, pluginCenterRows, renderPluginCenter } from "../apps/console/src/plugin-center.mjs";
import assert from "node:assert/strict";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";
import { generateEd25519KeyPair } from "../packages/crypto/src/index.mjs";
import { buildSignedPluginManifest } from "../packages/plugin-sdk/src/index.mjs";

function createUserSession(app, subject) {
  const user = app.store.findOrCreateCloudUser({
    issuer: "https://sso.xpeach.codes/t/acme",
    subject,
    displayName: "Plugin Security Tester"
  });
  const session = app.identity.issueDeviceSession(user, "Android");
  return {
    user,
    headers: { authorization: `Bearer ${session.access_token}` }
  };
}

function trustedPluginAppOptions(keyPair, extra = {}) {
  return {
    requireAdminAccess: false,
    ...extra,
    pluginTrustedPublisherKeys: {
      "dis-plugin-root-2026": keyPair.publicKeyBase64
    }
  };
}

function signedTestPlugin({ keyPair, version, permissions }) {
  const artifact = `export async function execute(ctx) {\n  return { version: \"${version}\", payload: ctx.payload };\n}\n`;
  const artifactMap = { "dist/index.mjs": artifact };
  const draft = {
    schema_version: "dis-extension/v2",
    plugin_id: "org.example.permission-hotfix",
    name: "Permission Hotfix Fixture",
    version,
    min_host_api: 2,
    max_host_api: 2,
    permissions,
    allowed_origins: ["https://plugin.example.com"],
    ui_slots: [
      {
        slot_id: "campus.services",
        card_id: "org.example.permission-hotfix.card",
        title: "Permission Hotfix Fixture",
        subtitle: "signed test fixture",
        action_command: "ping"
      }
    ],
    commands: [
      {
        // Cross-end alignment (W6-05 review): open_url inherently requires the
        // network.request grant on both ends, so this permission-upgrade fixture
        // must not use open_url with only ui.slot.render granted. show_data keeps
        // every permission-delta assertion of this test unchanged.
        name: "ping",
        description: "Declarative ping fixture",
        required_permission: "ui.slot.render",
        type: "show_data",
        artifact_path: "dist/index.mjs"
      }
    ]
  };
  return {
    artifact,
    manifest: buildSignedPluginManifest({
      manifestDraft: draft,
      artifactMap,
      privateKeyBase64: keyPair.privateKeyBase64
    })
  };
}

async function installSignedFixture(app, headers, fixture, publicKeyBase64) {
  return app.inject({
    method: "POST",
    url: "/api/v1/plugins/install",
    headers,
    body: {
      manifest: fixture.manifest,
      artifact_map: { "dist/index.mjs": fixture.artifact }
    }
  });
}

async function invokePingWithOrigin(app, headers) {
  return app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/commands/ping/invoke",
    headers,
    body: { requested_origin: "https://plugin.example.com" }
  });
}

async function invokePing(app, headers) {
  return app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/commands/ping/invoke",
    headers,
    body: {}
  });
}

test("AC-11/AC-12: upgrade permission deltas require review, stay fail-closed, and rollback shrinks grants", async () => {
  const keyPair = generateEd25519KeyPair();
  const app = createCampusCloudApp(trustedPluginAppOptions(keyPair));
  const { headers, user } = createUserSession(app, "plugin_permission_hotfix_user");
  const v1Permissions = ["ui.slot.render"];
  const v2Permissions = [
    "ui.slot.render",
    "network.request",
    "account.session",
    "location.coarse"
  ];
  const v1 = signedTestPlugin({ keyPair, version: "1.0.0", permissions: v1Permissions });
  const v2 = signedTestPlugin({ keyPair, version: "1.1.0", permissions: v2Permissions });

  const installV1 = await installSignedFixture(app, headers, v1, keyPair.publicKeyBase64);
  assert.equal(installV1.status, 201);
  assert.equal(installV1.body.data.status, "ENABLED");
  assert.equal(installV1.body.data.active_version, "1.0.0");
  assert.deepEqual(installV1.body.data.granted_permissions, v1Permissions);

  const installV2 = await installSignedFixture(app, headers, v2, keyPair.publicKeyBase64);
  assert.equal(installV2.status, 201);
  assert.equal(installV2.body.data.status, "PENDING_PERMISSION_REVIEW");
  assert.equal(installV2.body.data.active_version, "1.0.0", "old version must continue until review");
  assert.equal(installV2.body.data.pending_version, "1.1.0");
  assert.deepEqual(installV2.body.data.pending_permissions, [
    "network.request",
    "account.session",
    "location.coarse"
  ]);
  assert.deepEqual(installV2.body.data.granted_permissions, v1Permissions);

  const oldVersionStillActive = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/commands/ping/invoke",
    headers,
    body: {}
  });
  assert.equal(oldVersionStillActive.status, 200);
  assert.equal(oldVersionStillActive.body.data.version, "1.0.0");
  const pendingSlots = app.pluginBroker.getResolvedUiSlotDescriptors(user.id, "campus.services");
  assert.equal(
    pendingSlots.find((slot) => slot.plugin_id === "org.example.permission-hotfix")?.plugin_version,
    "1.0.0"
  );

  const deniedBeforeReview = await invokePingWithOrigin(app, headers);
  assert.equal(deniedBeforeReview.status, 403);
  assert.equal(deniedBeforeReview.body.error.code, "PLUGIN_PERMISSION_DENIED");

  const confirm = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/lifecycle",
    headers: { ...headers, "if-match": installV2.headers.etag },
    body: { action: "ENABLE" }
  });
  assert.equal(confirm.status, 200);
  assert.equal(confirm.body.data.status, "ENABLED");
  assert.equal(confirm.body.data.active_version, "1.1.0");
  assert.equal(confirm.body.data.pending_version, null);
  assert.deepEqual(confirm.body.data.granted_permissions, v2Permissions);

  const allowedAfterReview = await invokePingWithOrigin(app, headers);
  assert.equal(allowedAfterReview.status, 200);

  const rollback = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/lifecycle",
    headers,
    body: { action: "ROLLBACK" }
  });
  assert.equal(rollback.status, 200);
  assert.equal(rollback.body.data.active_version, "1.0.0");
  assert.deepEqual(rollback.body.data.granted_permissions, v1Permissions);

  const deniedAfterRollback = await invokePingWithOrigin(app, headers);
  assert.equal(deniedAfterRollback.status, 403);
  assert.equal(deniedAfterRollback.body.error.code, "PLUGIN_PERMISSION_DENIED");
});

test("S1 edge: disable/enable pauses and resumes review without activating the upgrade", async () => {
  const keyPair = generateEd25519KeyPair();
  const app = createCampusCloudApp(trustedPluginAppOptions(keyPair));
  const { headers } = createUserSession(app, "plugin_permission_pause_user");
  const v1 = signedTestPlugin({ keyPair, version: "1.0.0", permissions: ["ui.slot.render"] });
  const v2 = signedTestPlugin({
    keyPair,
    version: "1.1.0",
    permissions: ["ui.slot.render", "network.request"]
  });

  await installSignedFixture(app, headers, v1, keyPair.publicKeyBase64);
  const pending = await installSignedFixture(app, headers, v2, keyPair.publicKeyBase64);
  assert.equal(pending.body.data.status, "PENDING_PERMISSION_REVIEW");

  const disabled = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/lifecycle",
    headers,
    body: { action: "DISABLE" }
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.data.status, "DISABLED");
  assert.equal(disabled.body.data.pending_version, "1.1.0");

  const restagedWhileDisabled = await installSignedFixture(app, headers, v2, keyPair.publicKeyBase64);
  assert.equal(restagedWhileDisabled.status, 201);
  assert.equal(restagedWhileDisabled.body.data.status, "DISABLED");
  assert.equal(restagedWhileDisabled.body.data.active_version, "1.0.0");
  assert.equal(restagedWhileDisabled.body.data.pending_version, "1.1.0");
  assert.deepEqual(restagedWhileDisabled.body.data.granted_permissions, ["ui.slot.render"]);

  const resumed = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/lifecycle",
    headers: { ...headers, "if-match": restagedWhileDisabled.headers.etag },
    body: { action: "ENABLE" }
  });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.data.status, "PENDING_PERMISSION_REVIEW");
  assert.equal(resumed.body.data.active_version, "1.0.0");
  assert.equal(resumed.body.data.pending_version, "1.1.0");
  assert.deepEqual(resumed.body.data.granted_permissions, ["ui.slot.render"]);
});

test("W6-HOTFIX regression: pre-disabled upgrade cannot invoke until the two-step enable confirmation", async () => {
  const keyPair = generateEd25519KeyPair();
  const app = createCampusCloudApp(trustedPluginAppOptions(keyPair));
  const { headers } = createUserSession(app, "plugin_permission_pre_disabled_user");
  const v1Permissions = ["ui.slot.render"];
  const v2Permissions = ["ui.slot.render", "network.request"];
  const v1 = signedTestPlugin({ keyPair, version: "1.0.0", permissions: v1Permissions });
  const v2 = signedTestPlugin({ keyPair, version: "1.1.0", permissions: v2Permissions });

  const installV1 = await installSignedFixture(app, headers, v1, keyPair.publicKeyBase64);
  assert.equal(installV1.status, 201);
  assert.equal(installV1.body.data.status, "ENABLED");

  const disabledBeforeUpgrade = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/lifecycle",
    headers,
    body: { action: "DISABLE" }
  });
  assert.equal(disabledBeforeUpgrade.status, 200);
  assert.equal(disabledBeforeUpgrade.body.data.status, "DISABLED");
  assert.equal(disabledBeforeUpgrade.body.data.pending_version, null);

  const upgradeWhileDisabled = await installSignedFixture(app, headers, v2, keyPair.publicKeyBase64);
  assert.equal(upgradeWhileDisabled.status, 201);
  assert.equal(upgradeWhileDisabled.body.data.status, "DISABLED");
  assert.equal(upgradeWhileDisabled.body.data.active_version, "1.0.0");
  assert.equal(upgradeWhileDisabled.body.data.pending_version, "1.1.0");
  assert.deepEqual(upgradeWhileDisabled.body.data.pending_permissions, ["network.request"]);
  assert.deepEqual(upgradeWhileDisabled.body.data.granted_permissions, v1Permissions);

  const invokeWhileDisabled = await invokePing(app, headers);
  assert.equal(invokeWhileDisabled.status, 403);
  assert.equal(invokeWhileDisabled.body.error.code, "PLUGIN_PERMISSION_DENIED");

  const firstEnable = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/lifecycle",
    headers: { ...headers, "if-match": upgradeWhileDisabled.headers.etag },
    body: { action: "ENABLE" }
  });
  assert.equal(firstEnable.status, 200);
  assert.equal(firstEnable.body.data.status, "PENDING_PERMISSION_REVIEW");
  assert.equal(firstEnable.body.data.active_version, "1.0.0");
  assert.equal(firstEnable.body.data.pending_version, "1.1.0");
  assert.deepEqual(firstEnable.body.data.pending_permissions, ["network.request"]);
  assert.deepEqual(firstEnable.body.data.granted_permissions, v1Permissions);

  const newPermissionStillDenied = await invokePingWithOrigin(app, headers);
  assert.equal(newPermissionStillDenied.status, 403);
  assert.equal(newPermissionStillDenied.body.error.code, "PLUGIN_PERMISSION_DENIED");

  const secondEnable = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/lifecycle",
    headers: { ...headers, "if-match": firstEnable.headers.etag },
    body: { action: "ENABLE" }
  });
  assert.equal(secondEnable.status, 200);
  assert.equal(secondEnable.body.data.status, "ENABLED");
  assert.equal(secondEnable.body.data.active_version, "1.1.0");
  assert.equal(secondEnable.body.data.pending_version, null);
  assert.deepEqual(secondEnable.body.data.pending_permissions, []);
  assert.deepEqual(secondEnable.body.data.granted_permissions, v2Permissions);

  const allowedAfterExplicitConfirmation = await invokePingWithOrigin(app, headers);
  assert.equal(allowedAfterExplicitConfirmation.status, 200);
  assert.equal(allowedAfterExplicitConfirmation.body.data.version, "1.1.0");
});

test("W6-HOTFIX regression: pre-disabled reinstall or same-permission upgrade stays disabled", async () => {
  const keyPair = generateEd25519KeyPair();
  const app = createCampusCloudApp(trustedPluginAppOptions(keyPair));
  const { headers } = createUserSession(app, "plugin_permission_disabled_reinstall_user");
  const permissions = ["ui.slot.render"];
  const v1 = signedTestPlugin({ keyPair, version: "1.0.0", permissions });
  const v101 = signedTestPlugin({ keyPair, version: "1.0.1", permissions });

  const installV1 = await installSignedFixture(app, headers, v1, keyPair.publicKeyBase64);
  assert.equal(installV1.status, 201);
  assert.equal(installV1.body.data.status, "ENABLED");

  const disabled = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/lifecycle",
    headers,
    body: { action: "DISABLE" }
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.data.status, "DISABLED");

  const reinstallSameVersion = await installSignedFixture(app, headers, v1, keyPair.publicKeyBase64);
  assert.equal(reinstallSameVersion.status, 201);
  assert.equal(reinstallSameVersion.body.data.status, "DISABLED");
  assert.equal(reinstallSameVersion.body.data.active_version, "1.0.0");
  assert.equal(reinstallSameVersion.body.data.pending_version, null);

  const invokeAfterReinstall = await invokePing(app, headers);
  assert.equal(invokeAfterReinstall.status, 403);
  assert.equal(invokeAfterReinstall.body.error.code, "PLUGIN_PERMISSION_DENIED");

  const samePermissionUpgrade = await installSignedFixture(app, headers, v101, keyPair.publicKeyBase64);
  assert.equal(samePermissionUpgrade.status, 201);
  assert.equal(samePermissionUpgrade.body.data.status, "DISABLED");
  assert.equal(samePermissionUpgrade.body.data.active_version, "1.0.1");
  assert.equal(samePermissionUpgrade.body.data.previous_version, "1.0.0");
  assert.equal(samePermissionUpgrade.body.data.pending_version, null);
  assert.deepEqual(samePermissionUpgrade.body.data.granted_permissions, permissions);

  const invokeAfterUpgrade = await invokePing(app, headers);
  assert.equal(invokeAfterUpgrade.status, 403);
  assert.equal(invokeAfterUpgrade.body.error.code, "PLUGIN_PERMISSION_DENIED");

  const explicitEnable = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/lifecycle",
    headers: { ...headers, "if-match": samePermissionUpgrade.headers.etag },
    body: { action: "ENABLE" }
  });
  assert.equal(explicitEnable.status, 200);
  assert.equal(explicitEnable.body.data.status, "ENABLED");
  assert.equal(explicitEnable.body.data.active_version, "1.0.1");
});

test("W6-HOTFIX regression: pre-disabled rollback stays disabled until explicit enable", async () => {
  const keyPair = generateEd25519KeyPair();
  const app = createCampusCloudApp(trustedPluginAppOptions(keyPair));
  const { headers } = createUserSession(app, "plugin_permission_disabled_rollback_user");
  const permissions = ["ui.slot.render"];
  const v1 = signedTestPlugin({ keyPair, version: "1.0.0", permissions });
  const v2 = signedTestPlugin({ keyPair, version: "1.1.0", permissions });

  await installSignedFixture(app, headers, v1, keyPair.publicKeyBase64);
  const upgradeBeforeDisable = await installSignedFixture(app, headers, v2, keyPair.publicKeyBase64);
  assert.equal(upgradeBeforeDisable.status, 201);
  assert.equal(upgradeBeforeDisable.body.data.status, "ENABLED");
  assert.equal(upgradeBeforeDisable.body.data.active_version, "1.1.0");
  assert.equal(upgradeBeforeDisable.body.data.previous_version, "1.0.0");

  const disabled = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/lifecycle",
    headers,
    body: { action: "DISABLE" }
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.data.status, "DISABLED");

  const rollback = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/lifecycle",
    headers,
    body: { action: "ROLLBACK" }
  });
  assert.equal(rollback.status, 200);
  assert.equal(rollback.body.data.status, "DISABLED");
  assert.equal(rollback.body.data.active_version, "1.0.0");
  assert.equal(rollback.body.data.previous_version, "1.1.0");
  assert.equal(rollback.body.data.pending_version, null);
  assert.deepEqual(rollback.body.data.granted_permissions, permissions);

  const invokeAfterRollback = await invokePing(app, headers);
  assert.equal(invokeAfterRollback.status, 403);
  assert.equal(invokeAfterRollback.body.error.code, "PLUGIN_PERMISSION_DENIED");

  const explicitEnable = await app.inject({
    method: "POST",
    url: "/api/v1/plugins/org.example.permission-hotfix/lifecycle",
    headers: { ...headers, "if-match": rollback.headers.etag },
    body: { action: "ENABLE" }
  });
  assert.equal(explicitEnable.status, 200);
  assert.equal(explicitEnable.body.data.status, "ENABLED");
  assert.equal(explicitEnable.body.data.active_version, "1.0.0");
});

function pluginCommitScenario(t) {
  const keyPair = generateEd25519KeyPair();
  const snapshotFs = new SnapshotFs();
  const options = trustedPluginAppOptions(keyPair, {
    redisEnabled: false, referencePluginSources: [],
    storeOptions: { snapshotFs, snapshotPath: "/cis-plugins/store.json", requireDurableSnapshot: true }
  });
  function open() {
    const app = createCampusCloudApp(options);
    t.after(() => clearTimeout(app.store._snapshotFlushTimer));
    return app;
  }
  const app = open();
  const { user, headers } = createUserSession(app, "extension-member");
  const operator = createUserSession(app, "extension-operator");
  app.store.setUserRoles(operator.user.id, ["OPERATIONS_ADMIN"]);
  app.store.flushSnapshotStrictSync();
  const id = "org.example.permission-hotfix";
  const url = "/api/v1/plugins/" + id + "/lifecycle";
  const install = (version = "1.0.0", permissions = ["ui.slot.render"]) =>
    installSignedFixture(app, headers, signedTestPlugin({ keyPair, version, permissions }), keyPair.publicKeyBase64);
  const change = (body, extra = {}) => app.inject({ method: "POST", url, headers: { ...headers, ...extra }, body });
  const stop = reason => app.inject({ method: "POST", url, headers: operator.headers,
    body: { action: "DISABLE", scope: "global", reason } });
  const own = (current = app) => current.pluginBroker._findInstallation(user.id, id)?.installation;
  const center = (current = app) => renderPluginCenter(pluginCenterRows(current.store, current.pluginBroker, user.id));
  function restart(current = app) {
    clearTimeout(current.store._snapshotFlushTimer);
    snapshotFs.crash();
    return open();
  }
  return { app, user, headers, id, url, install, change, stop, own, center, restart };
}

test("H01 旧页面恢复不可确认权限，状态、版本、授权及目标清单改变均拒绝", async t => {
  const ctx = pluginCommitScenario(t);
  const { app, install, change, own, center } = ctx;
  const initial = await install();
  assert.equal(initial.status, 201);
  assert.match(initial.headers.etag, /^"[a-f0-9]{64}"$/);
  const paused = await change({ action: "DISABLE" });
  const html = center();
  const match = html.match(/data-command="([^"]+)" data-if-match="([^"]+)">恢复我的安装/);
  assert.ok(match);
  const button = { textContent: "恢复我的安装", dataset: {
    extension: ctx.id, command: match[1].replaceAll("&quot;", '"'), ifMatch: match[2].replaceAll("&quot;", '"')
  } };
  assert.equal(button.dataset.ifMatch, paused.headers.etag);
  const message = {};
  const panel = { dataset: {}, querySelector: selector => selector === "#extension-result" ? message : {},
    querySelectorAll: () => [button] };
  const bind = Function("document", "window", "return (" + bindPluginCenter.toString() + ")")(
    { getElementById: () => panel }, { confirm: () => true });
  let stale;
  bind(async (url, options) => {
    assert.equal(url, ctx.url);
    assert.equal(options.headers["If-Match"], paused.headers.etag);
    stale = await change(JSON.parse(options.body), options.headers);
    throw Object.assign(new Error(), { status: stale.status });
  });
  const resume = tag => change({ action: "ENABLE" }, { "if-match": tag });
  const staged = await install("1.1.0", ["ui.slot.render", "network.request"]);
  assert.equal(staged.body.data.status, "DISABLED");
  assert.equal((await resume(paused.headers.etag)).status, 412);
  const pending = await resume(staged.headers.etag);
  assert.equal(pending.body.data.status, "PENDING_PERMISSION_REVIEW");
  await button.onclick();
  assert.equal(stale.status, 412);
  assert.match(message.textContent, /重新核对/);
  assert.equal((await change({ action: "ENABLE" })).status, 428);
  for (const tag of [staged.headers.etag, "*", "W/" + pending.headers.etag, pending.headers.etag + ", *"]) {
    assert.equal((await resume(tag)).status, 412);
  }
  assert.match(center(), /目标版本 1\.1\.0 · 目标权限 ui\.slot\.render、network\.request/);
  const target = app.store.pluginVersions.get(ctx.id + "@1.1.0").manifest;
  const original = target.permissions;
  target.permissions = [...original, "storage.scoped"];
  assert.equal((await resume(pending.headers.etag)).status, 412);
  target.permissions = original;
  const grant = app.store.pluginPermissionGrants.get(own().installation_id + ":ui.slot.render");
  grant.revoked_at = new Date().toISOString();
  assert.equal((await resume(pending.headers.etag)).status, 412);
  grant.revoked_at = null;
  const revoked = await change({ action: "REVOKE_PERMISSION", permission: "ui.slot.render" });
  assert.equal(revoked.status, 200);
  assert.equal((await resume(pending.headers.etag)).status, 412);
  assert.deepEqual(own().granted_permissions, []);
  assert.equal(own().active_version, "1.0.0");
  assert.equal(own().status, "PENDING_PERMISSION_REVIEW");
  assert.equal((await resume(revoked.headers.etag)).status, 200);
  assert.equal(ctx.own(ctx.restart()).active_version, "1.1.0");
});

test("H01 全站停用发布前失败保持隔离，重试后仅审计保存原因，重启不泄露", async t => {
  const { app, install, id, user, headers, stop, center, own, change, restart } = pluginCommitScenario(t);
  assert.equal((await install()).status, 201);
  const reason = "仅限内部的合成停用说明";
  const audits = current => current.store.auditEvents.filter(row => row.action === "PLUGIN_KILL_SWITCH_DISABLE");
  app.store._persistFaultInject = "tmp_open";
  for (let n = 0; n < 2; n++) {
    const failed = await stop(reason);
    assert.equal(failed.status, 503);
    assert.equal(failed.body.code, "STORAGE_PERSISTENCE_FAILED");
    assert.equal(failed.body.error.detail.runtime_isolated, true);
    assert.equal(failed.body.error.detail.persistence_pending, true);
    assert.equal(audits(app).length, 0);
    assert.equal(own().status, "ENABLED");
    assert.match(center(), /运行期已隔离，全站停用待持久化/);
    assert.match(center(), /重试保存全站停用/);
    assert.doesNotMatch(center(), /全站已停用|仅限内部/);
    assert.equal((await invokePing(app, headers)).status, 403);
    assert.deepEqual(app.pluginBroker.getResolvedUiSlotDescriptors(user.id), []);
  }
  app.store._persistFaultInject = null;
  app.store.flushSnapshotStrictSync();
  assert.ok(!app.store.pluginRuntimeStates.get(id)?.kill_switch);
  assert.equal((await invokePing(app, headers)).status, 403);
  assert.equal((await install()).status, 403);
  assert.throws(() => app.pluginBroker.putPluginStorage(user.id, id, "test", {}, { cache: true }),
    { code: "PLUGIN_PERMISSION_DENIED" });
  const saved = await stop(reason);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.kill_switch_reason, "ADMIN_KILL_SWITCH");
  assert.equal((await stop("重复停用")).body.data.disabled_installations, 0);
  assert.equal(audits(app).length, 1);
  assert.equal(audits(app)[0].detail.reason, reason);
  const personal = await change({ action: "DISABLE" });
  assert.equal(personal.status, 200);
  assert.equal(personal.body.data.disabled_reason, "ADMIN_KILL_SWITCH");
  assert.doesNotMatch(JSON.stringify([saved.body, personal.body, own(), center()]), /仅限内部/);
  const restored = restart();
  assert.match(center(restored), /全站已停用/);
  assert.doesNotMatch(center(restored), /待持久化|仅限内部/);
  assert.equal(audits(restored).length, 1);
  assert.equal(audits(restored)[0].detail.reason, reason);
  assert.equal(own(restored).disabled_reason, "ADMIN_KILL_SWITCH");
  assert.equal((await invokePing(restored, headers)).status, 403);
});

for (const action of ["安装", "暂停", "撤权", "升级"]) {
  for (const fault of ["tmp_open", "verify_content", null]) {
    test("H01 个人" + action + "的快照与重启结果一致，" + (fault || "正常提交"), async t => {
      const { app, id, headers, install, change, own, restart } = pluginCommitScenario(t);
      if (action !== "安装") assert.equal((await install()).status, 201);
      const { store } = app;
      const previous = structuredClone(own());
      const previousGrants = structuredClone([...store.pluginPermissionGrants]);
      const previousAudit = store.auditEvents.slice();
      store._persistFaultInject = fault;
      const response = await ({
        安装: () => install(),
        暂停: () => change({ action: "DISABLE" }),
        撤权: () => change({ action: "REVOKE_PERMISSION", permission: "ui.slot.render" }),
        升级: () => install("1.1.0", ["ui.slot.render", "network.request"])
      })[action]();
      store._persistFaultInject = null;
      const published = fault !== "tmp_open";
      if (fault) {
        assert.equal(response.status, 503);
        assert.equal(response.body.code, published ? "STORAGE_COMMIT_UNKNOWN" : "STORAGE_PERSISTENCE_FAILED");
        assert.equal(response.body.ok, false);
        if (!published) {
          assert.deepEqual(own(), previous);
          assert.deepEqual([...store.pluginPermissionGrants], previousGrants);
          assert.deepEqual(store.auditEvents, previousAudit);
          // 无关写入也不能把回滚掉的登记、权限或暂停状态重新发布。
          store.flushSnapshotStrictSync();
        } else {
          assert.equal(store.storageCommitUnknown, true);
          await assert.rejects(app.pluginBroker.invokePluginCommand({
            pluginId: id, userId: own().cloud_user_id, commandName: "ping"
          }), { code: "STORAGE_COMMIT_UNKNOWN" });
        }
      } else {
        assert.equal(response.status, action === "安装" || action === "升级" ? 201 : 200);
        assert.equal(response.headers.etag, app.pluginBroker.installationETag(own()));
      }
      const restored = restart();
      for (const current of [app, restored]) {
        const row = own(current);
        const registry = current.pluginBroker.listAvailablePlugins().find(entry => entry.plugin_id === id);
        if (!published && action === "安装") {
          assert.equal(row, undefined);
          assert.equal(registry, undefined);
          assert.equal(current.store.pluginPublishers.size, 0);
          assert.equal(current.store.installedPlugins.has(id), false);
          assert.equal(current.store.pluginVersions.size, 0);
          assert.equal(current.store.pluginPermissionGrants.size, 0);
          assert.equal(current.pluginBroker.ownerKeyByPlugin.has(id), false);
          assert.equal(current.pluginBroker.ownerUserByPlugin.has(id), false);
          continue;
        }
        const upgraded = action === "升级" && published;
        const paused = action === "暂停" && published;
        const revoked = action === "撤权" && published;
        assert.deepEqual(registry.available_versions, upgraded ? ["1.0.0", "1.1.0"] : ["1.0.0"]);
        assert.equal(registry.latest_version, upgraded ? "1.1.0" : "1.0.0");
        assert.equal(row.status, paused ? "DISABLED" : upgraded ? "PENDING_PERMISSION_REVIEW" : "ENABLED");
        assert.equal(row.active_version, "1.0.0");
        assert.equal(row.pending_version, upgraded ? "1.1.0" : null);
        assert.deepEqual(row.granted_permissions, revoked ? [] : ["ui.slot.render"]);
        const grant = current.store.pluginPermissionGrants.get(row.installation_id + ":ui.slot.render");
        assert.equal(Boolean(grant.revoked_at), revoked);
        assert.equal(current.store.auditEvents.filter(event => event.action === "REVOKE_PLUGIN_PERMISSION").length,
          revoked ? 1 : 0);
      }
      const active = published ? action === "安装" || action === "升级" : action !== "安装";
      assert.equal((await invokePing(restored, headers)).status, active ? 200 : 403);
    });
  }
}

test("H01 全站停用发布后待核实，读回原快照再重试也不会重复审计", async t => {
  const { app, headers, install, stop, own, restart } = pluginCommitScenario(t);
  await install();
  app.store._persistFaultInject = "verify_content";
  const result = await stop("发布后核验故障");
  assert.equal(result.status, 503);
  assert.equal(result.body.code, "STORAGE_COMMIT_UNKNOWN");
  app.store._persistFaultInject = "recovery_file_fsync";
  assert.equal((await invokePing(app, headers)).status, 503);
  app.store._persistFaultInject = null;
  assert.equal((await invokePing(app, headers)).status, 403);
  assert.equal((await stop("重复操作")).body.data.disabled_installations, 0);
  const restored = restart();
  assert.equal(own(restored).status, "DISABLED");
  assert.equal(restored.store.auditEvents.filter(e => e.action === "PLUGIN_KILL_SWITCH_DISABLE").length, 1);
});

test("H01 旧快照中的全站原因在恢复时清除，普通安装回执不携带自由文本", async t => {
  const { app, id, url, headers, own, install, stop, restart } = pluginCommitScenario(t);
  await install();
  await stop("旧版内部说明");
  app.store.pluginRuntimeStates.get(id).kill_switch_reason = "旧版内部说明";
  own().disabled_reason = "旧版内部说明";
  app.store.flushSnapshotStrictSync();
  const restored = restart();
  assert.equal(own(restored).disabled_reason, "ADMIN_KILL_SWITCH");
  const result = await restored.inject({ method: "POST", url, headers, body: { action: "DISABLE" } });
  assert.equal(result.status, 200);
  assert.doesNotMatch(JSON.stringify(result.body), /旧版内部说明/);
  assert.equal(restored.store.pluginRuntimeStates.get(id).kill_switch_reason, "ADMIN_KILL_SWITCH");
});

test("J14 普通用户只读指定学校的本人安装，撤权后须凭最新清单重新确认", async t => {
  const { app, user, headers, id, install, change, own } = pluginCommitScenario(t);
  const path = "/api/v1/plugins/" + id + "/installation";
  const read = (query = "?school_id=haut", auth = headers) =>
    app.inject({ method: "GET", url: path + query, headers: auth });
  assert.deepEqual(app.store.getUserRoles(user.id), ["USER"]);
  assert.equal((await read()).status, 404);
  assert.equal((await install()).status, 201);
  const other = createUserSession(app, "other-member");
  assert.equal((await read(undefined, {})).status, 401);
  for (const query of ["", "?school_id=", "?school_id=%20", "?school_id=haut&school_id=other"]) {
    assert.equal((await read(query)).status, 400);
  }
  for (const response of [await read("?school_id=other"), await read(undefined, other.headers)]) {
    assert.equal(response.status, 404);
    assert.equal(response.headers.etag, undefined);
    assert.ok(!JSON.stringify(response.body).includes(own().installation_id));
  }
  const second = await app.inject({ method: "POST", url: "/api/v1/plugins/install", headers,
    body: { plugin_id: id, version: "1.0.0", school_id: "other" } });
  assert.equal(second.status, 201);
  const staged = await install("1.1.0", ["ui.slot.render", "storage.scoped"]);
  assert.equal(staged.status, 201);
  const before = structuredClone(own());
  const audits = app.store.auditEvents.length;
  const pending = await read();
  assert.equal(pending.status, 200);
  assert.equal(pending.headers["cache-control"], "private, no-store");
  assert.equal(pending.headers.etag, staged.headers.etag);
  assert.deepEqual(pending.body.data, before);
  assert.deepEqual(pending.body.data.pending_permissions, ["storage.scoped"]);
  assert.equal((await read()).headers.etag, pending.headers.etag);
  assert.deepEqual(own(), before);
  assert.equal(app.store.auditEvents.length, audits);
  const elsewhere = await read("?school_id=other");
  assert.equal(elsewhere.headers.etag, second.headers.etag);
  assert.notEqual(elsewhere.headers.etag, pending.headers.etag);
  const confirm = tag => change({ action: "ENABLE", school_id: "haut" }, { "If-Match": tag });
  assert.equal((await confirm(elsewhere.headers.etag)).status, 412);
  const revoked = await change({ action: "REVOKE_PERMISSION", school_id: "haut", permission: "ui.slot.render" });
  assert.equal(revoked.status, 200);
  assert.equal((await confirm(pending.headers.etag)).status, 412);
  const fresh = await read();
  assert.equal(fresh.headers.etag, revoked.headers.etag);
  assert.deepEqual(fresh.body.data.pending_permissions, ["ui.slot.render", "storage.scoped"]);
  assert.deepEqual(fresh.body.data.granted_permissions, []);
  assert.equal((await confirm(fresh.headers.etag)).status, 200);
  const active = await read();
  assert.equal(active.body.data.active_version, "1.1.0");
  assert.notEqual(active.headers.etag, fresh.headers.etag);
  assert.equal((await read("?school_id=other")).headers.etag, second.headers.etag);
  const pause = await change({ action: "DISABLE", school_id: "haut" });
  assert.equal((await read()).headers.etag, pause.headers.etag);
  assert.equal((await read()).body.data.status, "DISABLED");
  assert.equal((await change({ action: "UNINSTALL", school_id: "haut" })).status, 200);
  assert.equal((await read()).status, 404);
  assert.equal((await read("?school_id=other")).status, 200);
});

test("J14 安装状态提交结果未核实时不提供确认标记，恢复后读到已发布状态", async t => {
  const { app, id, headers, install, change } = pluginCommitScenario(t);
  assert.equal((await install()).status, 201);
  const read = () => app.inject({ method: "GET", url: "/api/v1/plugins/" + id + "/installation?school_id=haut", headers });
  app.store._persistFaultInject = "verify_content";
  assert.equal((await change({ action: "DISABLE" })).status, 503);
  app.store._persistFaultInject = "recovery_file_fsync";
  const unknown = await read();
  assert.equal(unknown.status, 503);
  assert.equal(unknown.headers.etag, undefined);
  app.store._persistFaultInject = null;
  const recovered = await read();
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.data.status, "DISABLED");
  assert.match(recovered.headers.etag, /^"[a-f0-9]{64}"$/);
});

const storagePermissions = ["ui.slot.render", "storage.scoped"];

function storageFor(app, user, id, schoolId = "haut") {
  const read = (cache, key = "座位", namespace = "偏好") =>
    app.pluginBroker.getPluginStorage(user.id, id, key, { schoolId, namespace, cache });
  const write = (cache, value, key = "座位", namespace = "偏好") =>
    app.pluginBroker.putPluginStorage(user.id, id, key, value, { schoolId, namespace, cache });
  function denied() {
    for (const cache of [false, true]) {
      assert.throws(() => read(cache), { code: "PLUGIN_PERMISSION_DENIED" });
      assert.throws(() => write(cache, "禁止写入"), { code: "PLUGIN_PERMISSION_DENIED" });
    }
  }
  return { read, write, denied };
}

test("J14 同权限升级和回退各自恢复该版本的偏好及缓存，卸载清除所有版本", async t => {
  const { app, user, headers, id, change, install, own } = pluginCommitScenario(t);
  const { read, write } = storageFor(app, user, id);
  assert.equal((await install("1.0.0", storagePermissions)).status, 201);
  const installationId = own().installation_id;
  const value = { seat: "甲" };
  const saved = write(false, value);
  value.seat = "外部变化";
  saved.value.seat = "修改回执";
  read(false).value.seat = "修改副本";
  assert.deepEqual(read(false).value, { seat: "甲" });
  write(true, "旧缓存");
  assert.equal((await install("1.1.0", storagePermissions)).body.data.active_version, "1.1.0");
  assert.equal(own().installation_id, installationId);
  for (const cache of [false, true]) assert.equal(read(cache), null);
  write(false, { seat: "乙" });
  write(true, "新缓存");
  assert.equal((await change({ action: "ROLLBACK" })).body.data.active_version, "1.0.0");
  assert.deepEqual(read(false).value, { seat: "甲" });
  assert.equal(read(true).value, "旧缓存");
  const update = await app.inject({ method: "POST", url: "/api/v1/plugins/install", headers,
    body: { plugin_id: id, version: "1.1.0", school_id: "haut" } });
  assert.equal(update.body.data.active_version, "1.1.0");
  assert.deepEqual(read(false).value, { seat: "乙" });
  assert.equal(read(true).value, "新缓存");
  const cleanup = (await change({ action: "UNINSTALL" })).body.data.cleanup;
  assert.equal(cleanup.storage_entries, 2);
  assert.equal(cleanup.cache_entries, 2);
  assert.deepEqual(app.pluginBroker.pluginDataCounts(installationId),
    { permission_grants: 0, storage_entries: 0, cache_entries: 0 });
  assert.equal(read(false), null);
});

test("J14 新增存储须先复核，暂停、撤权、回退收权后存储与缓存同步停用", async t => {
  const { app, user, headers, id, change, install, own } = pluginCommitScenario(t);
  const { read, write, denied } = storageFor(app, user, id);
  const confirm = async () => {
    const status = await app.inject({ method: "GET", url: "/api/v1/plugins/" + id + "/installation?school_id=haut", headers });
    assert.equal(status.status, 200);
    assert.equal((await change({ action: "ENABLE", school_id: "haut" }, { "If-Match": status.headers.etag })).status, 200);
  };
  assert.equal((await install()).status, 201);
  denied();
  assert.equal((await install("1.1.0", storagePermissions)).body.data.status, "PENDING_PERMISSION_REVIEW");
  denied();
  await confirm();
  write(false, "已确认");
  write(true, "已加载");
  assert.equal((await change({ action: "DISABLE" })).status, 200);
  denied();
  await confirm();
  assert.equal(read(false).value, "已确认");
  const grant = app.store.pluginPermissionGrants.get(own().installation_id + ":storage.scoped");
  grant.revoked_at = new Date().toISOString();
  denied();
  grant.revoked_at = null;
  assert.equal((await change({ action: "ROLLBACK" })).body.data.active_version, "1.0.0");
  denied();
  const reselect = await app.inject({ method: "POST", url: "/api/v1/plugins/install", headers,
    body: { plugin_id: id, version: "1.1.0", school_id: "haut" } });
  assert.deepEqual(reselect.body.data.pending_permissions, ["storage.scoped"]);
  denied();
  await confirm();
  assert.equal(read(true).value, "已加载");
  assert.equal((await change({ action: "REVOKE_PERMISSION", permission: "storage.scoped" })).status, 200);
  denied();
});

test("J14 不同账号、学校及带分隔符的命名空间独立，删除账号保留另一人的数据", async t => {
  const { app, user, headers, id, install } = pluginCommitScenario(t);
  const other = createUserSession(app, "independent-member");
  assert.equal((await install("1.0.0", storagePermissions)).status, 201);
  const primary = storageFor(app, user, id);
  primary.write(false, "原偏好", "乙:丙", "甲");
  primary.write(false, "其他偏好", "丙", "甲:乙");
  assert.equal(primary.read(false, "乙:丙", "甲").value, "原偏好");
  assert.equal(primary.read(false, "丙", "甲:乙").value, "其他偏好");
  primary.write(false, "本校");
  primary.write(true, "本校缓存");
  for (const [who, school] of [[{ user, headers }, "other"], [other, "haut"]]) {
    const response = await app.inject({ method: "POST", url: "/api/v1/plugins/install", headers: who.headers,
      body: { plugin_id: id, version: "1.0.0", school_id: school } });
    assert.equal(response.status, 201);
    const scoped = storageFor(app, who.user, id, school);
    assert.equal(scoped.read(false), null);
    assert.equal(scoped.read(true), null);
    scoped.write(false, "独立偏好");
    scoped.write(true, "独立缓存");
  }
  assert.equal(primary.read(false).value, "本校");
  assert.equal(primary.read(true).value, "本校缓存");
  const purged = app.store.purgeUserPluginData(user.id);
  assert.equal(purged.removed_installations, 2);
  assert.equal(purged.removed_storage_entries, 4);
  assert.equal(purged.removed_cache_entries, 2);
  assert.equal(primary.read(false), null);
  assert.equal(storageFor(app, user, id, "other").read(true), null);
  assert.equal(storageFor(app, other.user, id).read(false).value, "独立偏好");
  assert.equal(storageFor(app, other.user, id).read(true).value, "独立缓存");
});

test("J14 旧快照在首次恢复时绑定生效版，先确认升级再读不会把旧数据带入新版", async t => {
  const { app, user, id, headers, url, install, restart, own } = pluginCommitScenario(t);
  assert.equal((await install("1.0.0", storagePermissions)).status, 201);
  const first = storageFor(app, user, id);
  first.write(false, "旧偏好");
  first.write(true, "旧缓存");
  assert.equal((await install("1.1.0", [...storagePermissions, "network.request"])).body.data.status,
    "PENDING_PERMISSION_REVIEW");
  const installationId = own().installation_id;
  const oldKey = installationId + ":偏好:座位";
  for (const target of [app.store.pluginStorageEntries, app.store.pluginCacheEntries]) {
    const [[key, row]] = target;
    target.delete(key);
    delete row.plugin_version;
    target.set(oldKey, row);
  }
  app.store.flushSnapshotStrictSync();
  const restored = restart();
  for (const target of [restored.store.pluginStorageEntries, restored.store.pluginCacheEntries]) {
    assert.equal(target.size, 1);
    assert.equal(target.has(oldKey), false);
    assert.equal([...target.values()][0].plugin_version, "1.0.0");
  }
  const second = restart(restored);
  assert.equal(second.store.pluginStorageEntries.has(oldKey), false);
  const state = await second.inject({ method: "GET", url: "/api/v1/plugins/" + id + "/installation?school_id=haut", headers });
  assert.equal(state.body.data.active_version, "1.0.0");
  assert.equal(state.body.data.pending_version, "1.1.0");
  const confirm = await second.inject({ method: "POST", url, headers: { ...headers, "If-Match": state.headers.etag },
    body: { action: "ENABLE", school_id: "haut" } });
  assert.equal(confirm.body.data.active_version, "1.1.0");
  const current = storageFor(second, user, id);
  assert.equal(current.read(false), null);
  assert.equal(current.read(true), null);
  current.write(false, "新偏好");
  current.write(true, "新缓存");
  const third = restart(second);
  const recovered = storageFor(third, user, id);
  assert.equal(recovered.read(false).value, "新偏好");
  assert.equal(recovered.read(true).value, "新缓存");
  const rollback = await third.inject({ method: "POST", url, headers, body: { action: "ROLLBACK", school_id: "haut" } });
  assert.equal(rollback.body.data.active_version, "1.0.0");
  assert.equal(recovered.read(false).value, "旧偏好");
  assert.equal(recovered.read(true).value, "旧缓存");
  const cleanup = third.store.purgeUserPluginData(user.id);
  assert.equal(cleanup.removed_storage_entries, 2);
  assert.equal(cleanup.removed_cache_entries, 2);
  assert.deepEqual(third.pluginBroker.pluginDataCounts(installationId),
    { permission_grants: 0, storage_entries: 0, cache_entries: 0 });
});

test("J14 权限复核中继续用旧版，缩权后回退也不自动恢复已收回的存储授权", async t => {
  const { app, user, id, install, change, restart } = pluginCommitScenario(t);
  const { read, write, denied } = storageFor(app, user, id);
  assert.equal((await install("1.0.0", storagePermissions)).status, 201);
  write(false, "原有数据");
  const pending = await install("1.1.0", ["ui.slot.render", "network.request"]);
  assert.equal(pending.body.data.status, "PENDING_PERMISSION_REVIEW");
  assert.equal(read(false).value, "原有数据");
  assert.equal(write(true, "待复核缓存").plugin_version, "1.0.0");
  const updated = await change({ action: "ENABLE" }, { "If-Match": pending.headers.etag });
  assert.equal(updated.body.data.active_version, "1.1.0");
  denied();
  const rollback = await change({ action: "ROLLBACK" });
  assert.equal(rollback.body.data.active_version, "1.0.0");
  assert.deepEqual(rollback.body.data.granted_permissions, ["ui.slot.render"]);
  denied();
  storageFor(restart(), user, id).denied();
});

test("J14 偏好与缓存保存失败时恢复旧值，发布后结果未决须先恢复快照", async t => {
  const { app, user, id, install, restart } = pluginCommitScenario(t);
  assert.equal((await install("1.0.0", storagePermissions)).status, 201);
  const { read, write } = storageFor(app, user, id);
  write(false, "原偏好");
  write(true, "原缓存");
  app.store._persistFaultInject = "tmp_open";
  for (const cache of [false, true]) {
    assert.throws(() => write(cache, "未提交"), { code: "STORAGE_PERSISTENCE_FAILED" });
  }
  app.store._persistFaultInject = null;
  assert.equal(read(false).value, "原偏好");
  assert.equal(read(true).value, "原缓存");
  app.store._persistFaultInject = "verify_content";
  assert.throws(() => write(false, "已发布"), { code: "STORAGE_COMMIT_UNKNOWN" });
  assert.throws(() => read(false), { code: "STORAGE_COMMIT_UNKNOWN" });
  assert.throws(() => write(true, "等待恢复"), { code: "STORAGE_COMMIT_UNKNOWN" });
  app.store._persistFaultInject = null;
  const recovered = storageFor(restart(), user, id);
  assert.equal(recovered.read(false).value, "已发布");
  assert.equal(recovered.read(true).value, "原缓存");
});

test("J14 扩展中心回退携带所见安装标记，另一端升级后旧页面须先刷新", async t => {
  const { install, change, center, own, id, url } = pluginCommitScenario(t);
  assert.equal((await install()).status, 201);
  const update = await install("1.1.0");
  assert.equal(update.status, 201);
  const match = center().match(/data-command="([^"]+)" data-if-match="([^"]+)">回到版本 1\.0\.0/);
  assert.ok(match);
  const button = { textContent: "回到版本 1.0.0", dataset: {
    extension: id, command: match[1].replaceAll("&quot;", '"'), ifMatch: match[2].replaceAll("&quot;", '"')
  } };
  const message = {};
  const panel = { dataset: {}, querySelector: selector => selector === "#extension-result" ? message : {},
    querySelectorAll: () => [button] };
  const bind = Function("document", "window", "return (" + bindPluginCenter.toString() + ")")(
    { getElementById: () => panel }, { confirm: () => true });
  let response;
  bind(async (path, options) => {
    assert.equal(path, url);
    assert.equal(options.headers["If-Match"], update.headers.etag);
    const body = JSON.parse(options.body);
    assert.equal(body.action, "ROLLBACK");
    assert.equal(body.target_version, "1.0.0");
    response = await change(body, options.headers);
    throw Object.assign(new Error(), { status: response.status });
  });
  assert.equal((await install("1.2.0")).status, 201);
  await button.onclick();
  assert.equal(response.status, 412);
  assert.match(message.textContent, /重新核对/);
  assert.equal(own().active_version, "1.2.0");
  assert.equal(own().previous_version, "1.1.0");
});

test("J14 混合快照保留已分区记录，旧键在升级后重启也不会重新归属", async t => {
  const { app, user, id, install, restart, own } = pluginCommitScenario(t);
  assert.equal((await install("1.0.0", storagePermissions)).status, 201);
  const active = storageFor(app, user, id).write(false, "已分区偏好");
  const legacyKey = active.installation_id + ":偏好:座位";
  const legacy = { ...active, value: "未分区历史记录" };
  delete legacy.plugin_version;
  app.store.pluginStorageEntries.set(legacyKey, legacy);
  assert.equal((await install("1.1.0", [...storagePermissions, "network.request"])).status, 201);
  const restored = restart();
  assert.equal(storageFor(restored, user, id).read(false).value, "已分区偏好");
  assert.equal(restored.store.pluginStorageEntries.get(legacyKey).plugin_version, "1.0.0");
  assert.equal(own(restored).status, "PENDING_PERMISSION_REVIEW");
  restored.pluginBroker.confirmPendingPluginPermissions(user.id, id, { schoolId: "haut" });
  const next = restart(restored);
  assert.equal(own(next).active_version, "1.1.0");
  assert.equal(storageFor(next, user, id).read(false), null);
  assert.equal(next.store.pluginStorageEntries.get(legacyKey).plugin_version, "1.0.0");
});

test("#64 回退只继承当前清单、本人安装和有效授权行共有的权限，重启也不重新授予", async t => {
  for (const missing of ["撤销", "缺行", "其他安装", "权限不符", "安装已移除"]) {
    const { app, user, headers, id, install, own, change, restart } = pluginCommitScenario(t);
    await install("1.0.0", storagePermissions);
    const storage = storageFor(app, user, id);
    storage.write(false, "旧版记录");
    storage.write(true, "旧版缓存");
    const upgraded = await install("1.1.0", storagePermissions);
    assert.equal(upgraded.status, 201);
    const key = own().installation_id + ":storage.scoped";
    const grants = app.store.pluginPermissionGrants;
    const row = grants.get(key);
    assert.ok(row);
    if (missing === "撤销") row.revoked_at = new Date().toISOString();
    if (missing === "缺行") grants.delete(key);
    if (missing === "其他安装") row.installation_id = "different-installation";
    if (missing === "权限不符") row.permission = "network.request";
    if (missing === "安装已移除") own().granted_permissions = ["ui.slot.render"];
    storage.denied();
    const read = await app.inject({ method: "GET", url: "/api/v1/plugins/" + id + "/installation?school_id=haut", headers });
    assert.equal(read.status, 200);
    assert.deepEqual(read.body.data.granted_permissions, ["ui.slot.render"]);
    const body = { action: "ROLLBACK", school_id: "haut", scope: "installation", target_version: "1.0.0" };
    assert.equal((await change(body, { "If-Match": upgraded.headers.etag })).status, 412);
    const rolled = await change(body, { "If-Match": read.headers.etag });
    assert.equal(rolled.status, 200, missing);
    assert.equal(rolled.body.data.previous_version, "1.1.0");
    assert.deepEqual(rolled.body.data.granted_permissions, ["ui.slot.render"]);
    if (missing === "撤销") assert.ok(grants.get(key).revoked_at);
    if (missing === "缺行") assert.equal(grants.has(key), false);
    storage.denied();
    assert.equal((await invokePing(app, headers)).status, 200);
    const restored = restart();
    assert.deepEqual(own(restored).granted_permissions, ["ui.slot.render"]);
    storageFor(restored, user, id).denied();
  }
});

test("#64 回退前生效清单未声明的权限不能只凭旧授权行恢复", async t => {
  const { app, user, id, install, own, change } = pluginCommitScenario(t);
  await install("1.0.0", storagePermissions);
  const key = own().installation_id + ":storage.scoped";
  const original = structuredClone(app.store.pluginPermissionGrants.get(key));
  await install("1.1.0", ["ui.slot.render"]);
  // 混合快照残留旧安装权限与授权行，但生效版本已收窄声明。
  own().granted_permissions = [...storagePermissions];
  app.store.pluginPermissionGrants.set(key, original);
  const rolled = await change({ action: "ROLLBACK", target_version: "1.0.0" });
  assert.equal(rolled.status, 200);
  assert.deepEqual(rolled.body.data.granted_permissions, ["ui.slot.render"]);
  assert.ok(app.store.pluginPermissionGrants.get(key).revoked_at);
  storageFor(app, user, id).denied();
});

test("#64 重复回退到当前版本保留历史、待复核项、暂停状态和确认标记", async t => {
  const { app, install, own, change, restart } = pluginCommitScenario(t);
  await install("1.0.0");
  await install("1.1.0");
  const body = { action: "ROLLBACK", school_id: "haut", target_version: "1.0.0" };
  const first = await change(body);
  assert.equal(first.status, 200);
  assert.equal(own().previous_version, "1.1.0");
  const unchanged = async etag => {
    const before = structuredClone(own());
    const grants = structuredClone([...app.store.pluginPermissionGrants]);
    const repeated = await change(body, { "If-Match": etag });
    assert.equal(repeated.status, 200);
    assert.equal(repeated.headers.etag, etag);
    assert.deepEqual(own(), before);
    assert.deepEqual([...app.store.pluginPermissionGrants], grants);
    assert.equal(repeated.body.data.previous_version, "1.1.0");
  };
  await unchanged(first.headers.etag);
  const pending = await install("1.2.0", storagePermissions);
  assert.equal(pending.body.data.status, "PENDING_PERMISSION_REVIEW");
  await unchanged(pending.headers.etag);
  const paused = await change({ action: "DISABLE" });
  await unchanged(paused.headers.etag);
  const recovered = own(restart());
  assert.equal(recovered.status, "DISABLED");
  assert.equal(recovered.active_version, "1.0.0");
  assert.equal(recovered.previous_version, "1.1.0");
  assert.equal(recovered.pending_version, "1.2.0");
  assert.deepEqual(recovered.pending_permissions, ["storage.scoped"]);
});

test("#64 授权行撤销后，暂停恢复、重新选择和回退都不得替代本人复核", async t => {
  const { app, user, headers, install, own, change, id } = pluginCommitScenario(t);
  await install("1.0.0", storagePermissions);
  await install("1.1.0", storagePermissions);
  const grantKey = own().installation_id + ":ui.slot.render";
  app.store.pluginPermissionGrants.get(grantKey).revoked_at = new Date().toISOString();
  const slots = () => app.pluginBroker.getResolvedUiSlotDescriptors(user.id, "campus.services", { schoolId: "haut" });
  assert.deepEqual(slots(), []);
  assert.equal((await invokePing(app, headers)).status, 403);
  const paused = await change({ action: "DISABLE", school_id: "haut" });
  assert.deepEqual(paused.body.data.granted_permissions, ["storage.scoped"]);
  const resumed = await change({ action: "ENABLE", school_id: "haut" }, { "If-Match": paused.headers.etag });
  assert.equal(resumed.body.data.status, "ENABLED");
  assert.equal((await invokePing(app, headers)).status, 403);
  const rolled = await change({ action: "ROLLBACK", target_version: "1.0.0" });
  assert.deepEqual(rolled.body.data.granted_permissions, ["storage.scoped"]);
  assert.ok(app.store.pluginPermissionGrants.get(grantKey).revoked_at);
  const reselect = await app.inject({ method: "POST", url: "/api/v1/plugins/install", headers,
    body: { plugin_id: id, version: "1.0.0", school_id: "haut" } });
  assert.equal(reselect.body.data.status, "PENDING_PERMISSION_REVIEW");
  assert.deepEqual(reselect.body.data.pending_permissions, ["ui.slot.render"]);
  assert.deepEqual(slots(), []);
  const approved = await change({ action: "ENABLE", school_id: "haut" }, { "If-Match": reselect.headers.etag });
  assert.equal(approved.status, 200);
  assert.equal(app.store.pluginPermissionGrants.get(grantKey).revoked_at, null);
  assert.equal(slots().length, 1);
  assert.equal((await invokePing(app, headers)).status, 200);
});

test("#64 扩展中心在待复核时可单独暂停本人旧版，恢复旧版后仍须明确确认升级", async t => {
  const { app, user, id, headers, install, own, change, center, url, restart } = pluginCommitScenario(t);
  assert.equal((await install()).status, 201);
  const other = await app.inject({ method: "POST", url: "/api/v1/plugins/install", headers,
    body: { plugin_id: id, version: "1.0.0", school_id: "other" } });
  assert.equal(other.status, 201);
  const pending = await install("1.1.0", storagePermissions);
  assert.equal(pending.body.data.status, "PENDING_PERMISSION_REVIEW");
  const section = html => html.split("<h3>我的安装 · haut</h3>")[1].split("</section>")[0];
  const reviewing = section(center());
  assert.match(reviewing, /确认新版本权限/);
  assert.match(reviewing, /当前版本仍可运行/);
  const match = reviewing.match(/data-command="([^"]+)" data-if-match="([^"]+)">暂停我的安装/);
  assert.ok(match);
  const button = { textContent: "暂停我的安装", dataset: {
    extension: id, command: match[1].replaceAll("&quot;", '"'), ifMatch: match[2].replaceAll("&quot;", '"')
  } };
  const panel = { dataset: {}, querySelector: () => ({}), querySelectorAll: () => [button] };
  let reloaded = 0;
  const bind = Function("document", "window", "return (" + bindPluginCenter.toString() + ")")(
    { getElementById: () => panel }, { confirm: () => true, location: { reload: () => { reloaded++; } } });
  let pause;
  bind(async (path, options) => {
    assert.equal(path, url);
    assert.equal(options.headers["If-Match"], pending.headers.etag);
    const body = JSON.parse(options.body);
    assert.deepEqual(body, { school_id: "haut", scope: "installation", action: "DISABLE" });
    pause = await change(body, options.headers);
    return pause.body;
  });
  assert.equal((await invokePing(app, headers)).status, 200);
  await button.onclick();
  assert.equal(pause.status, 200);
  assert.equal(reloaded, 1);
  assert.equal(own().status, "DISABLED");
  assert.equal(own().active_version, "1.0.0");
  assert.equal(own().pending_version, "1.1.0");
  assert.equal(app.pluginBroker.getMyPluginInstallation(user.id, id, "other").status, "ENABLED");
  assert.match(section(center()), /恢复权限复核/);
  assert.doesNotMatch(section(center()), /暂停我的安装|确认新版本权限/);
  assert.equal((await invokePing(app, headers)).status, 403);
  const activate = tag => change({ action: "ENABLE", scope: "installation", school_id: "haut" }, { "If-Match": tag });
  assert.equal((await activate(pending.headers.etag)).status, 412);
  const resume = await activate(pause.headers.etag);
  assert.equal(resume.body.data.status, "PENDING_PERMISSION_REVIEW");
  assert.equal(own().active_version, "1.0.0");
  assert.deepEqual(own().pending_permissions, ["storage.scoped"]);
  assert.equal((await invokePing(app, headers)).status, 200);
  storageFor(app, user, id).denied();
  const confirm = await activate(resume.headers.etag);
  assert.equal(confirm.body.data.active_version, "1.1.0");
  assert.equal(own(restart()).active_version, "1.1.0");
});

test("#64 扩展中心预览的保留权限与回退回执一致，撤回后旧按钮失效", async t => {
  const { app, install, own, change, center } = pluginCommitScenario(t);
  await install("1.0.0", storagePermissions);
  const current = await install("1.1.0", storagePermissions);
  assert.match(center(), /回退后保留 ui\.slot\.render、storage\.scoped/);
  app.store.pluginPermissionGrants.get(own().installation_id + ":storage.scoped").revoked_at = new Date().toISOString();
  const html = center();
  assert.match(html, /声明权限 ui\.slot\.render、storage\.scoped · 回退后保留 ui\.slot\.render<\/p>/);
  assert.doesNotMatch(html, /撤回 storage\.scoped/);
  assert.match(html, /data-review="回退版本 1\.0\.0 · 声明权限 ui\.slot\.render、storage\.scoped · 回退后保留 ui\.slot\.render"/);
  const match = html.match(/data-command="([^"]+)" data-if-match="([^"]+)">回到版本 1\.0\.0/);
  assert.ok(match);
  const body = JSON.parse(match[1].replaceAll("&quot;", '"'));
  assert.equal((await change(body, { "If-Match": current.headers.etag })).status, 412);
  const response = await change(body, { "If-Match": match[2].replaceAll("&quot;", '"') });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data.granted_permissions, ["ui.slot.render"]);
  assert.equal(response.body.data.previous_version, "1.1.0");
});
