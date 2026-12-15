import test from "node:test";
import assert from "node:assert/strict";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";
import { bindPluginCenter } from "../apps/console/src/plugin-center.mjs";
import { SnapshotFs } from "./helpers/snapshot-fs.mjs";

test("扩展中心按权限打开，停用失败显示隔离待保存，重试后回读与普通用户调用均反映停用", async t => {
  const app = createCampusCloudApp({ requireAdminAccess: true, redisEnabled: false,
    storeOptions: { adminSsoSubjects: [], snapshotFs: new SnapshotFs(),
      snapshotPath: "/cis-center/store.json", requireDurableSnapshot: true },
    financeBridge: { getSiteFinanceMatrix: async () => null } });
  t.after(() => clearTimeout(app.store._snapshotFlushTimer));
  const nowMs = Date.now();
  const id = "org.example.hello-campus";
  function viewer(subject, role) {
    const user = app.store.findOrCreateCloudUser({ issuer: app.identity.expectedIssuer, username: subject, subject, role });
    const session = app.identity.issueDeviceSession(user, "扩展验收", null, 1, nowMs, role === "admin" ? "WEB_CONSOLE" : "WEB_PORTAL");
    const cookie = app.identity.signWebSessionCookie({ cloudUserId: user.id,
      accessToken: session.access_token, refreshToken: session.refresh_token });
    return { user, read: url => app.inject({ url, nowMs,
      headers: { cookie: "dis_web_session=" + encodeURIComponent(cookie) } }),
      post: (url, body) => app.inject({ method: "POST", url, body, nowMs,
        headers: { authorization: "Bearer " + session.access_token } }) };
  }
  const admin = viewer("extensions-admin", "admin");
  const other = viewer("extensions-other", "member");
  const path = "/console/plugins";
  assert.match((await admin.read("/console")).rawBody, /href="\/console\/plugins"/);
  assert.doesNotMatch((await other.read(path)).rawBody, /id="extension-center"/);
  app.store.setUserRoles(other.user.id, ["ADMIN", "FINANCE_OPERATOR"]);
  assert.equal((await other.read(path)).status, 403);
  assert.equal((await other.post("/api/v1/plugins/" + id + "/lifecycle", { action: "DISABLE", scope: "global" })).status, 403);
  app.pluginBroker.installPluginForUser(other.user.id, id);
  const { rawBody: html } = await admin.read(path);
  assert.match(html, /登记时已验签/);
  assert.match(html, /storage.scoped/);
  assert.doesNotMatch(html, /<h3>我的安装/);
  const button = html.match(/data-extension="org\.example\.hello-campus" data-command="([^"]+)">全站停用/);
  assert.ok(button);
  const control = { dataset: { extension: id, command: button[1].replaceAll("&quot;", '"') }, textContent: "全站停用" };
  const message = {};
  const panel = { dataset: {}, querySelector: selector => selector === "#extension-result" ? message : {},
    querySelectorAll: () => [control] };
  let reloads = 0;
  const bind = Function("document", "window", "return (" + bindPluginCenter.toString() + ")")(
    { getElementById: () => panel },
    { confirm: () => true, prompt: () => "隔离停用演练", location: { reload: () => reloads++ } });
  const send = async (url, options) => {
    const result = await admin.post(url, JSON.parse(options.body));
    if (!result.body.ok) throw Object.assign(new Error(), { status: result.status, details: result.body.error.detail });
    return result.body;
  };
  bind(send);
  app.store._persistFaultInject = "tmp_open";
  await control.onclick();
  assert.equal(reloads, 0);
  assert.match(message.textContent, /运行期已隔离，全站停用待持久化/);
  app.store._persistFaultInject = null;
  const pending = (await admin.read(path)).rawBody;
  assert.doesNotMatch(pending, /全站已停用/);
  const retry = pending.match(/data-extension="org\.example\.hello-campus" data-command="([^"]+)">重试保存全站停用/);
  assert.ok(retry);
  panel.dataset = {};
  control.disabled = false;
  control.textContent = "重试保存全站停用";
  control.dataset.command = retry[1].replaceAll("&quot;", '"');
  bind(send);
  await control.onclick();
  assert.equal(reloads, 1);
  assert.match((await admin.read(path)).rawBody, /全站已停用/);
  await assert.rejects(app.pluginBroker.invokePluginCommand({
    userId: other.user.id, pluginId: id, commandName: "greetCampus", payload: {}
  }));
});
