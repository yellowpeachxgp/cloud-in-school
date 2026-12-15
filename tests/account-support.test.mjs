import test from "node:test";
import assert from "node:assert/strict";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";

test("接入用户检索与支持详情按当前会话和分页隔离，仅投影最少字段", async () => {
  const app = createCampusCloudApp({ requireAdminAccess: true, redisEnabled: false,
    storeOptions: { adminSsoSubjects: [] }, financeBridge: { getSiteFinanceMatrix: async () => null } });
  const nowMs = Date.now();
  const make = (subject, role = "member") => app.store.findOrCreateCloudUser({
    issuer: app.identity.expectedIssuer, username: subject, subject, role
  });
  const admin = make("support-admin", "admin");
  const users = Array.from({ length: 21 }, (_, i) => make("support-fixture-" + i));
  const target = users.at(-1);
  const url = "/console/users?q=support-fixture-&page=2&account=" + target.id;
  function viewer(user) {
    const session = app.identity.issueDeviceSession(user, "账号隔离验收", null, 1, nowMs,
      user === admin ? "WEB_CONSOLE" : "WEB_PORTAL");
    const signed = app.identity.signWebSessionCookie({
      cloudUserId: user.id, accessToken: session.access_token, refreshToken: session.refresh_token
    });
    return async path => {
      const response = await app.inject({ url: path, headers: { cookie: "dis_web_session=" + encodeURIComponent(signed) }, nowMs });
      assert.equal(response.status, 200);
      assert.match(response.headers["cache-control"], /no-store/);
      return response.rawBody;
    };
  }
  const read = viewer(admin);
  for (const id of ["first", "second"]) {
    app.store.schoolBindings.set(id, {
      id, cloud_user_id: target.id, school_id: "fixture-school", student_no: "private-number",
      revoked_at: id === "first" ? new Date(nowMs).toISOString() : null
    });
    app.store.indexUserScoped("schoolBindings", id, target.id);
  }
  app.store.syncUserStates.set(target.id, { consent_withdrawn_at: new Date(nowMs).toISOString() });
  app.store.momentsState.posts.push({ owner_cloud_user_id: target.id, status: "CLOSED", content: "private-content" });
  assert.match(await read("/console"), /href="\/console\/users"/);
  assert.match(await read("/console/users?q=support-fixture-"), /下一页/);
  const detail = await read(url);
  assert.match(detail, /第 2 页，共 2 页/);
  assert.match(detail, /学校身份 2 个，其中未解绑 1 个/);
  assert.match(detail, /已撤回同步授权/);
  assert.match(detail, /归属本账号 1 条，已结束 1 条/);
  assert.doesNotMatch(detail, /private-content|private-number/);
  assert.doesNotMatch(await read("/console/users?q=unrelated"), /fixture-school/);
  assert.doesNotMatch(await viewer(target)(url), /fixture-school/);
  assert.doesNotMatch(await read("/console/users?q=%22%3E%3Cscript%3Ebad"), /<script>bad/);
});
