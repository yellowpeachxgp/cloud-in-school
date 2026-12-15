import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";

function fixture() {
  const app = createCampusCloudApp({
    requireAdminAccess: true, redisEnabled: false, storeOptions: { adminSsoSubjects: [] },
    financeBridge: {
      getSiteFinanceMatrix: async () => null,
      readWallet: async cloudUserId => ({ cloud_user_id: cloudUserId, micropeach_balance: 0 })
    }
  });
  const nowMs = Date.now();
  function login(name, roles = [], role = "member") {
    const user = app.store.findOrCreateCloudUser({ issuer: app.identity.expectedIssuer, username: name, subject: name, role });
    app.store.setUserRoles(user.id, roles);
    const web = app.identity.issueDeviceSession(user, "支持页隔离验收", null, 1, nowMs,
      app.store.hasAdminAccess(user.id) ? "WEB_CONSOLE" : "WEB_PORTAL");
    const signed = app.identity.signWebSessionCookie({
      cloudUserId: user.id, accessToken: web.access_token, refreshToken: web.refresh_token
    });
    const mobile = app.identity.issueDeviceSession(user, "本人手机", null, 1, nowMs, "MOBILE_APP");
    const headers = { cookie: "dis_web_session=" + encodeURIComponent(signed) };
    return {
      id: user.id,
      async read(url, status = 200) {
        const response = await app.inject({ url, headers, nowMs });
        assert.equal(response.status, status);
        assert.match(response.headers["cache-control"], /no-store/);
        // 断言仅检查可见模板，避免失败信息包含脚本内的会话数据。
        return response.rawBody.replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
      },
      async request(method, url, body, key) {
        const apiHeaders = { authorization: "Bearer " + mobile.access_token };
        if (key) apiHeaders["idempotency-key"] = key;
        return app.inject({ method, url, body, headers: apiHeaders, nowMs });
      }
    };
  }
  return { app, login, nowMs };
}

const details = "/console/users?account=self";
const supportLink = /href="\/console\/users"/;
const financeLink = /href="\/console\/orders"/;
const navCount = (html, link) => {
  const menus = html.match(/<nav\b[^>]*class="(?:sidebar-nav|mobile-glass-dock)"[^>]*>[\s\S]*?<\/nav>/g) || [];
  return menus.filter(menu => link.test(menu)).length;
};

test("H05 支持与财务各自授权，同一会话撤权立即生效，总览缓存不共享账号行", async () => {
  const { app, login } = fixture();
  const viewer = login("combined", ["ADMIN", "SUPPORT_OPERATOR", "FINANCE_OPERATOR"]);
  const admin = login("ordinary", ["ADMIN"]);
  const ssoAdmin = login("ordinary-sso", [], "admin");
  const member = login("private-member");
  const own = await viewer.read(details);
  assert.match(own, /本人账号支持/);
  assert.equal(navCount(own, supportLink), 2);
  assert.equal(navCount(own, financeLink), 2);
  assert.match(await viewer.read("/console"), supportLink);
  for (const denied of [admin, ssoAdmin, member]) {
    const blocked = await denied.read(details, 403);
    assert.doesNotMatch(blocked, /学校身份|同步设备|旧帖|private-member/);
    assert.doesNotMatch(await denied.read("/console"), /href="\/console\/users"|private-member|data-user-row/);
  }
  app.store.setUserRoles(viewer.id, ["ADMIN", "SUPPORT_OPERATOR"]);
  assert.equal(navCount(await viewer.read(details), financeLink), 0);
  assert.equal(navCount(await viewer.read("/console"), financeLink), 0);
  assert.match(await viewer.read("/console/orders"), /当前账号没有账单查看权限/);
  app.store.setUserRoles(viewer.id, ["ADMIN", "FINANCE_OPERATOR"]);
  assert.equal(navCount(await viewer.read("/console"), financeLink), 2);
  assert.equal(navCount(await viewer.read("/console"), supportLink), 0);
  await viewer.read("/console/users", 403);
  await viewer.read(details, 403);
});

test("H05 独立支持角色从本人工作台进入，查询和参数不能越过归属边界", async () => {
  const { login } = fixture();
  const viewer = login("support-viewer", ["SUPPORT"]);
  const other = login("different-member", ["SUPPORT_OPERATOR"]);
  const home = await viewer.read("/reservations");
  assert.equal(navCount(home, supportLink), 2);
  assert.equal(navCount(home, financeLink), 0);
  const list = await viewer.read("/console/users");
  const href = list.match(/href="([^"]+)">查看账号支持<\/a>/)?.[1];
  assert.ok(href);
  const self = await viewer.read(href.replaceAll("&amp;", "&"));
  assert.match(self, /本人账号支持/);
  assert.doesNotMatch(self, /different-member|href="\/console\/(jobs|orders|audit|content|schools)"/);
  assert.match(await viewer.read("/console/users?q=different-member"), /当前授权范围内没有匹配记录/);
  const foreign = await viewer.read("/console/users?account=" + other.id, 403);
  assert.equal(await viewer.read("/console/users?account=missing", 403), foreign);
  assert.equal(await viewer.read(details + "&account=" + other.id, 403), foreign);
  assert.equal(await viewer.read("/console/users?role=ADMIN&account=" + other.id, 403), foreign);
  assert.doesNotMatch(await viewer.read("/console/users?q=%22%3E%3Cscript%3Ebad"), /<script>bad/);
  await viewer.read("/api/v1/auth/web/logout", 302);
  assert.doesNotMatch(await viewer.read(details), /本人账号支持|归属本账号/);
});

test("H05 本人绑定按学校授权分页，撤回与旧帖归属按正式路由即时回读", async () => {
  const { login } = fixture();
  const owner = login("school-owner", ["SUPPORT_OPERATOR"]);
  const other = login("other-owner", ["SUPPORT_OPERATOR"]);
  const granted = await owner.request("POST", "/api/v1/me/consents", { school_id: "haut" });
  assert.equal(granted.status, 201);
  for (let i = 0; i < 21; i++) {
    const result = await owner.request("POST", "/api/v1/school-bindings", {
      school_id: "haut", student_no: "fixture-private-" + i, consent_id: granted.body.data.id
    });
    assert.equal(result.status, 201);
  }
  for (const actor of [owner, other]) {
    const post = await actor.request("POST", "/api/v1/moments/posts", {
      title: "隔离旧帖标题", description: "私密正文", contact: "私密联系方式"
    });
    assert.equal(post.status, 201);
  }
  const first = await owner.read(details);
  assert.match(first, /学校身份 21 个/);
  assert.match(first, /第 1 页，共 2 页/);
  assert.equal(first.match(/档案 \d+ · haut/g)?.length, 20);
  const next = first.match(/href="([^"]+)">下一页<\/a>/)?.[1];
  assert.ok(next);
  const page = await owner.read(next.replaceAll("&amp;", "&"));
  assert.match(page, /第 2 页，共 2 页/);
  assert.equal(page.match(/档案 \d+ · haut/g)?.length, 1);
  assert.match(page, /归属本账号 1 条，已结束 0 条/);
  assert.doesNotMatch(page, /fixture-private|隔离旧帖标题|私密正文|私密联系方式/);
  assert.match(await other.read(details), /学校身份 0 个/);
  assert.equal((await owner.request("DELETE", "/api/v1/me/consents/" + granted.body.data.id)).status, 200);
  assert.match(await owner.read(details), /学校身份 0 个/);
});

test("H05 无授权或只有快递授权时本人学校身份也不展示", async () => {
  const { login } = fixture();
  const owner = login("scope-bound", ["SUPPORT_OPERATOR"]);
  const binding = number => owner.request("POST", "/api/v1/school-bindings", {
    school_id: "haut", student_no: "private-binding-" + number
  });
  assert.equal((await binding(1)).status, 201);
  const parcel = await owner.request("POST", "/api/v1/me/consents", {
    school_id: "haut", purpose: "PARCEL_CLOUD_BACKUP",
    document_version: "parcel-v1", document_sha256: "b".repeat(64)
  });
  assert.equal(parcel.status, 201);
  assert.equal((await binding(2)).status, 201);
  const html = await owner.read(details);
  assert.match(html, /学校身份 0 个/);
  assert.doesNotMatch(html, /档案 [0-9]+ · haut|private-binding/);
});

test("H05 手机授权和注册后立刻回读本人设备，原键重放不重复计数，撤回后收起进度", async () => {
  const { login } = fixture();
  const owner = login("device-owner", ["SUPPORT_OPERATOR"]);
  const other = login("another-owner", ["SUPPORT_OPERATOR"]);
  assert.match(await owner.read(details), /未找到有效的同步授权/);
  const grant = await owner.request("POST", "/api/v1/me/consents", {
    purpose: "E2EE_CLOUD_SYNC", document_version: "e2ee-sync-consent-v1", document_sha256: "a".repeat(64)
  });
  assert.equal(grant.status, 201);
  assert.match(await owner.read(details), /没有启用的同步设备/);
  const device = crypto.randomUUID();
  const path = "/api/v1/sync/devices/" + device;
  const register = () => owner.request("PUT", path, {
    consent_id: grant.body.data.id, device_label: "设备私密名称", platform: "ANDROID", sync_protocol_version: 1
  }, "support-device-registration");
  assert.equal((await register()).status, 201);
  const html = await owner.read(details);
  assert.match(html, /已启用 1 台设备/);
  assert.doesNotMatch(html, /设备私密名称|没有启用的同步设备/);
  assert.ok(!html.includes(device) && !html.includes(grant.body.data.id));
  assert.equal((await register()).body.code, "REQUEST_DUPLICATE");
  assert.match(await owner.read(details), /已启用 1 台设备/);
  const devices = await owner.request("GET", "/api/v1/sync/devices");
  assert.equal(devices.status, 200);
  assert.deepEqual(devices.body.data.map(row => row.device_id), [device]);
  assert.doesNotMatch(await other.read(details), /已启用 1 台设备/);
  await other.read("/console/users?account=" + owner.id, 403);
  // 第二个真实会话撤销第一台设备，原网页会话仍有效。
  const again = login("device-owner", ["SUPPORT_OPERATOR"]);
  assert.equal(again.id, owner.id);
  assert.equal((await again.request("DELETE", path, {}, "support-device-revocation")).status, 200);
  assert.match(await owner.read(details), /没有启用的同步设备/);
  assert.equal((await again.request("DELETE", "/api/v1/me/consents/" + grant.body.data.id)).status, 200);
  const withdrawn = await owner.read(details);
  assert.match(withdrawn, /已撤回同步授权/);
  assert.doesNotMatch(withdrawn, /已启用 1 台设备|已确认当前进度/);
});
