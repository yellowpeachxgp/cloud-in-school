import test from "node:test";
import assert from "node:assert/strict";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";
import { bindPluginCenter } from "../apps/console/src/plugin-center.mjs";

test("扩展中心按权限打开并通过可见操作停用，回读和普通用户调用均反映停用", async () => {
  const app = createCampusCloudApp({ requireAdminAccess: true, redisEnabled: false,
    storeOptions: { adminSsoSubjects: [] }, financeBridge: { getSiteFinanceMatrix: async () => null } });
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
  const panel = { dataset: {}, querySelector: () => ({}), querySelectorAll: () => [control] };
  let reloads = 0;
  const bind = Function("document", "window", "return (" + bindPluginCenter.toString() + ")")(
    { getElementById: () => panel },
    { confirm: () => true, prompt: () => "隔离停用演练", location: { reload: () => reloads++ } });
  bind(async (url, options) => (await admin.post(url, JSON.parse(options.body))).body);
  await control.onclick();
  assert.equal(reloads, 1);
  assert.match((await admin.read(path)).rawBody, /全站已停用/);
  await assert.rejects(app.pluginBroker.invokePluginCommand({
    userId: other.user.id, pluginId: id, commandName: "greetCampus", payload: {}
  }));
});
