import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";
import {
  REPO_ROOT,
  loadOpenApiText
} from "../packages/contracts/src/index.mjs";
import {
  parseEndpointInventory,
  parseOpenApiOperations,
  partitionByStatus
} from "../tools/contract-ci/contract-utils.mjs";
import { CONSOLE_UI_VERSION, CONSOLE_VIEWS } from "../apps/console/src/main.mjs";
import { all, consoleFixture, consolePages, navLink, one, visiblePage } from "./helpers/console-page.mjs";

function routeKey(route) {
  return route.method + " " + route.path;
}

function byRouteKey(routes) {
  const out = new Map();
  for (const route of routes) {
    assert.ok(!out.has(routeKey(route)), "duplicate route key: " + routeKey(route));
    out.set(routeKey(route), route);
  }
  return out;
}

function sortedOperationIds(routes) {
  return routes.map((route) => route.operationId).sort();
}

function assertUniqueOperationIds(routes, label) {
  const operationIds = routes.map((route) => route.operationId);
  assert.equal(new Set(operationIds).size, operationIds.length, label + " operationIds must be unique");
}

function assertUniqueRouteKeys(routes, label) {
  const keys = routes.map((route) => routeKey(route));
  assert.equal(new Set(keys).size, keys.length, label + " method+path keys must be unique");
}

function loadInventoryOperations() {
  return parseEndpointInventory(fs.readFileSync(path.join(REPO_ROOT, "contracts/endpoints/endpoint-inventory.yaml"), "utf8"));
}

const EXPECTED_MOMENTS_EXTENSION_ROUTES = Object.freeze([
  { method: "GET", path: "/api/v1/moments/snapshot", operationId: "getMomentsSnapshot", auth: "public" },
  { method: "POST", path: "/api/v1/moments/posts", operationId: "createMomentsPost", auth: "public" },
  { method: "POST", path: "/api/v1/moments/posts/{postId}/comments", operationId: "addMomentsPostComment", auth: "public" },
  { method: "POST", path: "/api/v1/moments/posts/{postId}/contact-requests", operationId: "createMomentsContactRequest", auth: "bearer" },
  { method: "GET", path: "/api/v1/moments/posts/{postId}/contact-requests", operationId: "listMomentsContactRequests", auth: "bearer" },
  { method: "POST", path: "/api/v1/moments/posts/{postId}/contact-requests/{requestId}/action", operationId: "handleMomentsContactRequestAction", auth: "bearer" },
  { method: "POST", path: "/api/v1/moments/posts/{postId}/action", operationId: "mutateMomentsPost", auth: "public" },
  { method: "POST", path: "/api/v1/moments/books", operationId: "createMomentsBookListing", auth: "public" },
  { method: "POST", path: "/api/v1/moments/books/{bookId}/action", operationId: "mutateMomentsBookListing", auth: "public" },
  { method: "GET", path: "/api/v1/moments/isbn-resolve", operationId: "resolveMomentsIsbn", auth: "public" },
  { method: "POST", path: "/api/v1/moments/anti-lost-tags", operationId: "upsertAntiLostTag", auth: "public" },
  { method: "POST", path: "/api/v1/moments/anti-lost-tags/{tagCode}/report-found", operationId: "reportAntiLostTagFound", auth: "public" },
  { method: "GET", path: "/claim/{tagCode}", operationId: "getAntiLostClaimPage", auth: "public" }
]);

const EXPECTED_CT01_GROUP_ROUTES = Object.freeze([
  { method: "POST", path: "/api/v1/groups", operationId: "createGroup", auth: "bearer" },
  { method: "GET", path: "/api/v1/groups", operationId: "listGroups", auth: "bearer" },
  { method: "GET", path: "/api/v1/groups/{groupId}", operationId: "getGroup", auth: "bearer" },
  { method: "PATCH", path: "/api/v1/groups/{groupId}", operationId: "updateGroup", auth: "bearer" },
  { method: "DELETE", path: "/api/v1/groups/{groupId}", operationId: "deleteGroup", auth: "bearer" },
  { method: "POST", path: "/api/v1/groups/{groupId}/invites", operationId: "createGroupInvite", auth: "bearer" },
  { method: "POST", path: "/api/v1/group-invites/{code}/accept", operationId: "acceptGroupInvite", auth: "bearer" },
  { method: "DELETE", path: "/api/v1/groups/{groupId}/invites/{inviteId}", operationId: "revokeGroupInvite", auth: "bearer" },
  { method: "GET", path: "/api/v1/groups/{groupId}/members", operationId: "listGroupMembers", auth: "bearer" },
  { method: "PATCH", path: "/api/v1/groups/{groupId}/members/{memberId}", operationId: "updateGroupMember", auth: "bearer" },
  { method: "DELETE", path: "/api/v1/groups/{groupId}/members/{memberId}", operationId: "removeGroupMember", auth: "bearer" }
]);

function assertActiveRouteParity(runtime, inventory, openApi) {
  const runtimeByKey = byRouteKey(runtime);
  const inventoryByKey = byRouteKey(inventory);
  const openApiByKey = byRouteKey(openApi);
  const runtimeKeys = [...runtimeByKey.keys()].sort();
  assert.deepEqual([...inventoryByKey.keys()].sort(), runtimeKeys, "active inventory/runtime route keys differ");
  assert.deepEqual([...openApiByKey.keys()].sort(), runtimeKeys, "active OpenAPI/runtime route keys differ");
  for (const [key, route] of runtimeByKey) {
    assert.equal(inventoryByKey.get(key).operationId, route.operationId, "inventory operationId mismatch: " + key);
    assert.equal(openApiByKey.get(key).operationId, route.operationId, "OpenAPI operationId mismatch: " + key);
    assert.equal(inventoryByKey.get(key).auth, route.auth, "inventory dispatcher auth mismatch: " + key);
  }
}

test("Contract Parity: all registered active routes match inventory and OpenAPI bidirectionally", () => {
  const app = createCampusCloudApp({ requireAdminAccess: false });
  const registered = app.getRegisteredRoutes();
  const runtime = [...app.getRegisteredCoreRoutes(), ...app.getRegisteredExtensionRoutes()];
  const inventory = loadInventoryOperations();
  const openApi = parseOpenApiOperations(loadOpenApiText());
  for (const [label, routes] of [["runtime", registered], ["inventory", inventory], ["OpenAPI", openApi]]) {
    assertUniqueRouteKeys(routes, label);
    assertUniqueOperationIds(routes, label);
  }
  const reserved = app.getRegisteredReservedRoutes();
  assert.deepEqual(registered, [...runtime, ...reserved]);
  assertActiveRouteParity(runtime, partitionByStatus(inventory).active, partitionByStatus(openApi).active);
  console.log("[C28 CONTRACT-PARITY] active=" + runtime.length + " reserved=" + reserved.length +
    " moments=" + app.getRegisteredExtensionRoutes().length);
});

test("C28：Moments 的 12 项 JSON 操作及认领 HTML 均登记为 active", () => {
  const app = createCampusCloudApp({ requireAdminAccess: false });
  const inventory = loadInventoryOperations();
  const openApiText = loadOpenApiText();
  const openApi = parseOpenApiOperations(openApiText);
  const byMomentsPath = ({ path }) => path.startsWith("/api/v1/moments/") || path === "/claim/{tagCode}";
  const extension = app.getRegisteredExtensionRoutes().filter(byMomentsPath);
  assert.deepEqual(extension, EXPECTED_MOMENTS_EXTENSION_ROUTES);
  assertActiveRouteParity(extension, partitionByStatus(inventory).active.filter(byMomentsPath),
    partitionByStatus(openApi).active.filter(byMomentsPath));

  const claim = openApi.find(({ operationId }) => operationId === "getAntiLostClaimPage");
  const claimBlock = openApiText.split("\n").slice(claim.line - 1).join("\n")
    .split(/\n(?:components:|  \/|    (?:get|post|put|patch|delete|head|options|trace):)/)[0];
  assert.match(claimBlock, /^        '200':\n {10}description:[^\n]+\n {10}content:\n {12}text\/html:/m);
  assert.match(claimBlock, /^        '404':\n {10}description:[^\n]+\n {10}content:\n {12}text\/html:/m);
});

test("C28：任一来源漏登或重复登记认领页都会导致比对失败", () => {
  const registered = EXPECTED_MOMENTS_EXTENSION_ROUTES;
  const claim = registered.find(({ operationId }) => operationId === "getAntiLostClaimPage");
  const missing = registered.filter((route) => route !== claim);
  const repeated = [...registered, claim];
  for (const index of [0, 1, 2]) {
    const inputs = [registered, registered, registered];
    inputs[index] = missing;
    assert.throws(() => assertActiveRouteParity(...inputs), /route keys differ/);
    inputs[index] = repeated;
    assert.throws(() => assertActiveRouteParity(...inputs), /duplicate route key: GET \/claim/);
  }
});

test("C28：合成标签的公开认领页维持 HTML 状态及隐私投影", async () => {
  const app = createCampusCloudApp({ requireAdminAccess: false });
  app.store.momentsState.anti_lost_tags = [{
    tag_code: "HAUT-TAG-DEMO01",
    item_name: "合成水壶",
    owner_name: "测试占位失主",
    owner_contact: "合成私密占位",
    status: "NORMAL",
    contact_visibility: "PRIVATE",
    owner_declared_lost: false
  }];
  const active = await app.inject({ url: "/claim/%20haut-tag-demo01%20" });
  assert.equal(active.status, 200);
  assert.equal(active.headers["content-type"], "text/html; charset=utf-8");
  assert.match(active.rawBody, /合成水壶/);
  assert.doesNotMatch(active.rawBody, /测试占位失主|合成私密占位/);

  for (const url of ["/claim/HAUT-TAG-ABSENT", "/claim/", "/claim/unknown/suffix"]) {
    const absent = await app.inject({ url });
    assert.equal(absent.status, 404);
    assert.equal(absent.headers["content-type"], "text/html; charset=utf-8");
    assert.match(absent.rawBody, /未登记或已停用/);
  }
  const encoded = await app.inject({ url: "/claim/%" });
  assert.equal(encoded.status, 400);
  assert.equal(encoded.body.code, "BAD_REQUEST");
});

test("H05 声明契约独立核对十二项职责编号，不计入页面可达性", () => {
  const expected = [
    "overview", "jobs", "orders", "audit", "schools", "content", "users",
    "finance-reconcile", "refund-approvals", "plugin-registry", "audit-log", "user-support"
  ];
  assert.equal(CONSOLE_VIEWS.length, 12);
  assert.deepEqual(CONSOLE_VIEWS.map(view => view.id).sort(), expected.sort(), "后台职责声明缺失、重复或被替换");
});

test("H05 管理员从首页主导航进入现有后台页面，移除隐藏模板不影响验收", async () => {
  const { app, admin } = consoleFixture();
  app.store.reservationOrders.set("h05-paid", {
    id: "h05-paid", cloud_user_id: admin.user.id, payment_state: "PAID", price_micropeach: 15000
  });
  const html = await admin.read("/console");
  const home = visiblePage(html.replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, ""));
  const controls = {
    overview: ["a", "href", "/console/audit"],
    jobs: ["input", "id", "jobs-search"],
    orders: ["button", "data-refund-order", "h05-paid"],
    audit: ["input", "id", "audit-search"],
    schools: ["button", "id", "btn-submit-auth-approval"],
    content: ["button", "id", "btn-save-bulletin"]
  };
  for (const id of Object.keys(consolePages)) {
    const { main } = await admin.open(id, home);
    one(main, ...controls[id]);
  }
});

test("H05 登录页和没有后台权限的业务角色不能用同名占位取得页面验收", async () => {
  const { app, login } = consoleFixture();
  const anonymous = visiblePage((await app.inject({ url: "/console" })).rawBody);
  one(anonymous, "a", "id", "sso-login-btn");
  assert.equal(all(anonymous, "nav", "class", "sidebar-nav").length, 0);
  for (const role of ["USER", "OPERATOR", "FINANCE", "SUPPORT"]) {
    const member = login("h05-" + role, "member", [role]);
    for (const [url] of Object.values(consolePages)) {
      const page = visiblePage(await member.read(url));
      assert.match(page.text, /当前登录账号无管理员权限/, role + " " + url);
      assert.equal(all(page, "nav", "class", "sidebar-nav").length, 0);
      assert.equal(all(page, "main", "class", "console-main").length, 0);
      assert.doesNotMatch(page.text, /h05-admin/);
    }
  }
});

test("H05 移除真实入口后，隐藏模板、隐藏祖先、脚本及其他导航不能补位", async () => {
  const { admin } = consoleFixture();
  const html = await admin.read("/console");
  const original = visiblePage(html);
  for (const id of Object.keys(consolePages)) {
    const { href } = navLink(original, id).attrs;
    const anchor = html.match(new RegExp('<a class="nav-item [^"]*" href="' + href + '">[\\s\\S]*?</a>'))?.[0];
    assert.ok(anchor, id + " 未定位到待移除的主导航链接");
    for (const substitute of ["", "<template>" + anchor + "</template>", "<div hidden>" + anchor + "</div>",
      '<div style="display: none">' + anchor + "</div>", "<script>" + anchor + "</script>"]) {
      const altered = visiblePage(html.replace(anchor, () => substitute));
      assert.throws(() => navLink(altered, id), /应有唯一可用元素 a href/, id + " 的入口缺失未被识别");
    }
  }
});

test("UI SDK & Pricing Parity: Unified XPeach Web UI SDK, Liquid Glass mode, /console/content admin route, and 1 🍑 pricing", async () => {
  const app = createCampusCloudApp({ requireAdminAccess: false });
  assert.equal(app.store.pricingMicropeach, 10_000, "Default reservation price must be 10,000 micropeach (1 🍑)");

  const cssRes = await app.inject({ method: "GET", url: "/static/xpeach-sdk.css" });
  assert.equal(cssRes.status, 200);
  assert.ok(String(cssRes.rawBody).includes("--xp-radius-card"));
  assert.ok(String(cssRes.rawBody).includes("liquid-glass"));

  const user = app.store.findOrCreateCloudUser({
    issuer: "https://sso.xpeach.codes",
    subject: "856f-cf51-b064-5d84",
    username: "yellowpeach",
    role: "admin"
  });
  const cookieVal = app.identity.signWebSessionCookie({
    cloudUserId: user.id,
    accessToken: "tok",
    refreshToken: "ref"
  });
  const commRes = await app.inject({
    method: "GET",
    url: "/console/content",
    headers: { cookie: `dis_web_session=${encodeURIComponent(cookieVal)}` }
  });
  assert.equal(commRes.status, 200);
  assert.ok(commRes.rawBody.includes("炽夜空动漫社"));
  assert.ok(commRes.rawBody.includes("硬件技术联盟"));
  assert.ok(commRes.rawBody.includes("计算机服务社"));
  assert.ok(commRes.rawBody.includes("xp-entity-header"));
  assert.ok(!commRes.rawBody.includes("0.1 🍑"));

  // Retired user-facing pages redirect to the admin dashboard
  const retiredRes = await app.inject({
    method: "GET",
    url: "/community",
    headers: { cookie: `dis_web_session=${encodeURIComponent(cookieVal)}` }
  });
  assert.equal(retiredRes.status, 302);
  assert.equal(retiredRes.headers?.location || retiredRes.headers?.Location, "/console");
});

test("学校审批引用和熔断状态重启后保留，旧审批引用默认只允许 Mock 预约", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dis-school-integ-"));
  const snapshotPath = path.join(tmpDir, "cloud-state.json");
  try {
    const app1 = createCampusCloudApp({ storeOptions: { snapshotPath } });
    const capsBefore = await app1.inject({
      method: "GET",
      url: "/api/v1/schools/haut/library/capabilities"
    });
    assert.equal(capsBefore.status, 200);
    const createBefore = capsBefore.body.data.capabilities.find((c) => c.capability === "CREATE_BOOKING");
    assert.equal(createBefore?.availability_state, "MOCK_ONLY");

    const owner = app1.store.findOrCreateCloudUser({
      issuer: "https://sso.xpeach.codes/t/acme",
      subject: "owner_haut_sub",
      username: "yellowpeach",
      role: "owner"
    });
    const approver2 = app1.store.findOrCreateCloudUser({
      issuer: "https://sso.xpeach.codes/t/acme",
      subject: "ops_approver_sub",
      username: "ops_admin",
      role: "admin"
    });
    const ownerSess = app1.identity.issueDeviceSession(owner, "Admin Console");

    const approveRes = await app1.inject({
      method: "POST",
      url: "/api/v1/admin/schools/haut/authorization-approval",
      headers: { authorization: `Bearer ${ownerSess.access_token}` },
      body: {
        authorization_evidence_ref: "synthetic-pending-authorization",
        secondary_approver_ref: approver2.id
      }
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.body.data.authorization_evidence_ref, "synthetic-pending-authorization");

    // Simulate service restart by loading a fresh CampusCloudApp from snapshotPath
    const app2 = createCampusCloudApp({ storeOptions: { snapshotPath } });
    const capsAfterRestart = await app2.inject({
      method: "GET",
      url: "/api/v1/schools/haut/library/capabilities"
    });
    assert.equal(capsAfterRestart.status, 200);
    for (const capName of ["READ_MY_BOOKINGS", "VERIFY_BOOKING", "CREATE_BOOKING"]) {
      const entry = capsAfterRestart.body.data.capabilities.find((c) => c.capability === capName);
      assert.equal(
        entry?.availability_state,
        capName === "CREATE_BOOKING" ? "MOCK_ONLY" : "AUTHORIZED_AUTOMATION",
        `${capName} 重启后应保留对应能力状态`
      );
    }

    // Verify kill-switch toggle also persists across restart
    const ownerSess2 = app2.identity.issueDeviceSession(owner, "Admin Console 2");
    const killRes = await app2.inject({
      method: "POST",
      url: "/api/v1/admin/schools/haut/kill-switch",
      headers: { authorization: `Bearer ${ownerSess2.access_token}` },
      body: { kill_switch: true }
    });
    assert.equal(killRes.status, 200);

    const app3 = createCampusCloudApp({ storeOptions: { snapshotPath } });
    const capsKilled = await app3.inject({
      method: "GET",
      url: "/api/v1/schools/haut/library/capabilities"
    });
    const createKilled = capsKilled.body.data.capabilities.find((c) => c.capability === "CREATE_BOOKING");
    assert.equal(createKilled?.availability_state, "MOCK_ONLY");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Web Cloud Seat-Booking (WEB_PORTAL) allows XPeach member students on /reservations while strictly gating /console and /api/v1/admin/*", async () => {
  const app = createCampusCloudApp(); // default requireAdminAccess=true

  // Seed another student's binding to verify strict per-user isolation on Web Portal
  const otherStudent = app.store.findOrCreateCloudUser({
    issuer: app.identity.expectedIssuer,
    subject: "other_student_sub",
    username: "other_student_secret",
    role: "member"
  });
  app.store.schoolBindings.set("bind_other_1", {
    id: "bind_other_1",
    cloud_user_id: otherStudent.id,
    school_id: "haut",
    student_no: "2023998877",
    status: "DELEGATED_ACTIVE",
    auth_version: 1,
    created_at: new Date().toISOString()
  });
  app.store.indexUserScoped?.("schoolBindings", "bind_other_1", otherStudent.id);

  // 1) Unauthenticated GET /reservations presents the student Cloud Seat-Booking login portal
  const unauthPortal = await app.inject({ method: "GET", url: "/reservations" });
  assert.equal(unauthPortal.status, 200);
  assert.ok(unauthPortal.rawBody.includes("图书馆云端抢座"));
  assert.ok(unauthPortal.rawBody.includes("flow=portal"));

  // Unauthenticated GET /console presents the Admin-Only login gate
  const unauthConsole = await app.inject({ method: "GET", url: "/console" });
  assert.equal(unauthConsole.status, 200);
  assert.ok(unauthConsole.rawBody.includes("运维管理控制台"));
  assert.ok(unauthConsole.rawBody.includes("flow=console"));

  // 2) Member student completes Web OIDC Portal login flow
  const startRes = await app.inject({
    method: "GET",
    url: "/api/v1/auth/web/start?return_to=/reservations"
  });
  assert.equal(startRes.status, 302);
  const loginTxn = startRes.body.data.login_txn;
  const txnObj = app.store.authTransactions.get(loginTxn);
  assert.equal(txnObj.flowKind, "WEB_PORTAL");

  const cbRes = await app.identity.handleOidcCallback({
    state: txnObj.serverState,
    code: "sim_portal_code",
    simulatedIdTokenClaims: {
      iss: app.identity.expectedIssuer,
      aud: app.identity.clientId,
      sub: "student_member_sub_01",
      preferred_username: "haut_student_01",
      role: "member",
      nonce: txnObj.serverNonce,
      exp: Math.floor((Date.now() + 300_000) / 1000)
    }
  });
  assert.ok(cbRes.webSessionCookie);
  assert.ok(cbRes.appLinkUrl.includes("/reservations?web_ticket="));

  const exchRes = await app.inject({
    method: "POST",
    url: "/api/v1/auth/web/exchange",
    body: {
      login_txn: loginTxn,
      web_ticket: cbRes.appTicket
    }
  });
  assert.equal(exchRes.status, 200);
  const setCookieHeader = exchRes.headers["set-cookie"] || "";
  const cookieHeader = setCookieHeader.split(";")[0];
  const portalToken = exchRes.body.data.access_token;

  // 3) Member accesses / and /reservations with full Cloud Seat-Booking workbench and zero cross-user leakage
  for (const portalUrl of ["/", "/reservations"]) {
    const pageRes = await app.inject({
      method: "GET",
      url: portalUrl,
      headers: { cookie: cookieHeader }
    });
    assert.equal(pageRes.status, 200);
    assert.ok(pageRes.rawBody.includes('id="section-reservations"'));
    assert.ok(pageRes.rawBody.includes("云端定时抢座工作台"));
    assert.ok(!pageRes.rawBody.includes("2023998877"), "Must never leak another user's school binding");
    assert.ok(!pageRes.rawBody.includes("other_student_secret"), "Must never leak admin user directory");
  }

  // 4) Member's WEB_PORTAL token can call user-scoped APIs, but is 403 FORBIDDEN on /api/v1/admin/*
  const myPlans = await app.inject({
    method: "GET",
    url: "/api/v1/reservation-plans",
    headers: { authorization: `Bearer ${portalToken}` }
  });
  assert.equal(myPlans.status, 200);

  const adminOverview = await app.inject({
    method: "GET",
    url: "/api/v1/admin/overview",
    headers: { authorization: `Bearer ${portalToken}` }
  });
  assert.equal(adminOverview.status, 403);

  // 5) Member visiting /console or /console/jobs with WEB_PORTAL cookie is blocked by non-admin gate
  for (const adminPage of ["/console", "/console/jobs"]) {
    const consoleAttempt = await app.inject({
      method: "GET",
      url: adminPage,
      headers: { cookie: cookieHeader }
    });
    assert.equal(consoleAttempt.status, 200);
    assert.ok(consoleAttempt.rawBody.includes("当前登录账号无管理员权限"));
    assert.ok(consoleAttempt.rawBody.includes("返回我的云端抢座工作台"));
    assert.ok(!consoleAttempt.rawBody.includes("other_student_secret"));
  }

  // 6) Starting login from /console (WEB_CONSOLE flow) still blocks member at OIDC callback
  const consoleStart = await app.inject({
    method: "GET",
    url: "/api/v1/auth/web/start?return_to=/console"
  });
  const consoleTxn = app.store.authTransactions.get(consoleStart.body.data.login_txn);
  assert.equal(consoleTxn.flowKind, "WEB_CONSOLE");
  await assert.rejects(
    async () =>
      app.identity.handleOidcCallback({
        state: consoleTxn.serverState,
        code: "sim_console_code",
        simulatedIdTokenClaims: {
          iss: app.identity.expectedIssuer,
          aud: app.identity.clientId,
          sub: "student_member_sub_01",
          role: "member",
          nonce: consoleTxn.serverNonce,
          exp: Math.floor((Date.now() + 300_000) / 1000)
        }
      }),
    /仅管理员账号可登录云平台后台/
  );
});

test("Web Portal & Execute-Now: UI_ASSET_VERSION matches CONSOLE_UI_VERSION, manual execute-now works pre-fire_at, and 0-peach stops at SKIPPED_FINANCE without external write", async () => {
  const appJsPath = new URL("../apps/console/public/static/app.js", import.meta.url);
  const appJsText = fs.readFileSync(appJsPath, "utf8");
  const versionMatch = appJsText.match(/const\s+UI_ASSET_VERSION\s*=\s*"([^"]+)"/);
  assert.ok(versionMatch, "app.js must declare UI_ASSET_VERSION");
  assert.equal(versionMatch[1], CONSOLE_UI_VERSION, "UI_ASSET_VERSION must match CONSOLE_UI_VERSION");

  const app = createCampusCloudApp({ requireAdminAccess: false });
  const nowMs = Date.parse("2026-11-14T10:15:00+08:00");

  // 1) 0-peach user calling execute-now stops cleanly at SKIPPED_FINANCE without invoking schoolProvider
  const start0 = await app.inject({ method: "GET", url: "/api/v1/auth/web/start?flow=portal", nowMs });
  const txn0 = app.store.authTransactions.get(start0.body.data.login_txn);
  const cb0 = await app.identity.handleOidcCallback(
    {
      state: txn0.serverState,
      code: "sim_0_peach",
      simulatedIdTokenClaims: {
        iss: app.identity.expectedIssuer,
        aud: app.identity.clientId,
        sub: "student_zero_peach",
        username: "zero_peach_user",
        role: "member",
        peachBalance: 0,
        nonce: txn0.serverNonce,
        exp: Math.floor((nowMs + 300_000) / 1000)
      }
    },
    nowMs
  );
  const ex0 = await app.inject({
    method: "POST",
    url: "/api/v1/auth/web/exchange",
    body: { login_txn: start0.body.data.login_txn, web_ticket: cb0.appTicket },
    nowMs
  });
  const token0 = ex0.body.data.access_token;
  app.financeBridge.setSandboxBalance(ex0.body.data.cloud_user_id || cb0.user.id, 0);
  const auth0 = { authorization: `Bearer ${token0}` };

  const c0 = await app.inject({ method: "POST", url: "/api/v1/me/consents", headers: auth0, body: { school_id: "haut" }, nowMs });
  const b0 = await app.inject({
    method: "POST",
    url: "/api/v1/school-bindings",
    headers: auth0,
    body: { school_id: "haut", student_no: "2024008801", consent_id: c0.body.data.id },
    nowMs
  });
  await app.inject({
    method: "POST",
    url: `/api/v1/school-bindings/${b0.body.data.id}/complete`,
    headers: auth0,
    body: { consent_id: c0.body.data.id, delegated_secret: "mock_secret_0" },
    nowMs
  });
  const originalPrice = app.store.pricingMicropeach;
  app.store.pricingMicropeach = 15_001;
  const p0 = await app.inject({
    method: "POST",
    url: "/api/v1/reservation-plans",
    headers: auth0,
    body: {
      school_binding_id: b0.body.data.id,
      consent_id: c0.body.data.id,
      area_name: "五层中区",
      candidate_seats: ["01桌 A座"],
      target_local_date: "2026-11-14",
      target_local_time: "18:00:00"
    },
    nowMs
  });
  assert.equal(p0.status, 201);
  app.store.pricingMicropeach = originalPrice;
  let externalWriteCalls = 0;
  const origExecute = app.schoolProvider.executeMockOrAuthorizedCreate.bind(app.schoolProvider);
  app.schoolProvider.executeMockOrAuthorizedCreate = async (...args) => {
    externalWriteCalls += 1;
    return origExecute(...args);
  };
  const exec0 = await app.inject({
    method: "POST",
    url: `/api/v1/reservation-jobs/${p0.body.data.job_id}/execute-now`,
    headers: auth0,
    body: {},
    nowMs
  });
  assert.equal(exec0.status, 200);
  assert.equal(exec0.body.data.job.state, "SKIPPED_FINANCE");
  const skipped = app.store.recordsForUser("notifications", exec0.body.data.job.cloud_user_id)
    .find(n => n.category === "RESERVATION_SKIPPED_FINANCE");
  for (const message of [exec0.body.data.job.last_error_message, exec0.body.data.job.last_diagnostic_message, skipped?.body]) {
    assert.match(message, /本计划每次确认预约需 1\.5001 🍑/);
  }
  assert.equal(externalWriteCalls, 0, "0-peach execute-now must stop at PRECHECK without dispatching external booking");

  // 2) Funded user calling execute-now BEFORE fire_at (10:15 vs 18:00) succeeds immediately
  const start1 = await app.inject({ method: "GET", url: "/api/v1/auth/web/start?flow=portal", nowMs });
  const txn1 = app.store.authTransactions.get(start1.body.data.login_txn);
  const cb1 = await app.identity.handleOidcCallback(
    {
      state: txn1.serverState,
      code: "sim_funded_peach",
      simulatedIdTokenClaims: {
        iss: app.identity.expectedIssuer,
        aud: app.identity.clientId,
        sub: "student_funded_peach",
        username: "funded_peach_user",
        role: "member",
        peachBalance: 5,
        nonce: txn1.serverNonce,
        exp: Math.floor((nowMs + 300_000) / 1000)
      }
    },
    nowMs
  );
  const ex1 = await app.inject({
    method: "POST",
    url: "/api/v1/auth/web/exchange",
    body: { login_txn: start1.body.data.login_txn, web_ticket: cb1.appTicket },
    nowMs
  });
  const auth1 = { authorization: `Bearer ${ex1.body.data.access_token}` };
  app.financeBridge.setSandboxBalance(ex1.body.data.cloud_user_id || cb1.user.id, 50_000);
  const c1 = await app.inject({ method: "POST", url: "/api/v1/me/consents", headers: auth1, body: { school_id: "haut" }, nowMs });
  const b1 = await app.inject({
    method: "POST",
    url: "/api/v1/school-bindings",
    headers: auth1,
    body: { school_id: "haut", student_no: "2024008802", consent_id: c1.body.data.id },
    nowMs
  });
  await app.inject({
    method: "POST",
    url: `/api/v1/school-bindings/${b1.body.data.id}/complete`,
    headers: auth1,
    body: { consent_id: c1.body.data.id, delegated_secret: "mock_secret_1" },
    nowMs
  });
  const p1 = await app.inject({
    method: "POST",
    url: "/api/v1/reservation-plans",
    headers: auth1,
    body: {
      school_binding_id: b1.body.data.id,
      consent_id: c1.body.data.id,
      area_name: "五层中区",
      candidate_seats: ["01桌 B座"],
      target_local_date: "2026-11-14",
      target_local_time: "18:00:00"
    },
    nowMs
  });
  assert.equal(p1.status, 201);
  const exec1 = await app.inject({
    method: "POST",
    url: `/api/v1/reservation-jobs/${p1.body.data.job_id}/execute-now`,
    headers: auth1,
    body: {},
    nowMs
  });
  assert.equal(exec1.status, 200);
  assert.equal(exec1.body.data.job.state, "CONFIRMED");
  assert.equal(externalWriteCalls, 1);
});

test("Production Booking Safety & Moments Multi-Turn Chat Regression: no mock-fallback billing, SKIPPED_FINANCE disarms FIRE, kill-switch at FIRE, retryPendingDebits, idempotent consent/binding, and #9 multi-turn chat", async () => {
  const app = createCampusCloudApp({ requireAdminAccess: false });
  const nowMs = Date.parse("2026-11-15T06:20:00+08:00");

  async function loginStudent(sub, peachMicro) {
    const st = await app.inject({ method: "GET", url: "/api/v1/auth/web/start?flow=portal", nowMs });
    const txn = app.store.authTransactions.get(st.body.data.login_txn);
    const cb = await app.identity.handleOidcCallback(
      {
        state: txn.serverState,
        code: `sim_${sub}`,
        simulatedIdTokenClaims: {
          iss: app.identity.expectedIssuer,
          aud: app.identity.clientId,
          sub,
          username: sub,
          role: "member",
          peachBalance: peachMicro / 10000,
          nonce: txn.serverNonce,
          exp: Math.floor((nowMs + 3_600_000) / 1000)
        }
      },
      nowMs
    );
    const ex = await app.inject({
      method: "POST",
      url: "/api/v1/auth/web/exchange",
      body: { login_txn: st.body.data.login_txn, web_ticket: cb.appTicket },
      nowMs
    });
    const uid = ex.body.data.cloud_user_id || cb.user.id;
    app.financeBridge.setSandboxBalance(uid, peachMicro);
    return { uid, auth: { authorization: `Bearer ${ex.body.data.access_token}` } };
  }

  // 1) 06:30 SKIPPED_FINANCE disarms FINAL_CHECK and FIRE so 07:00 scheduler cannot bypass 0-peach!
  const uZero = await loginStudent("sub_skip_fin_guard", 0);
  const cZero = await app.inject({ method: "POST", url: "/api/v1/me/consents", headers: uZero.auth, body: { school_id: "haut" }, nowMs });
  const bZero = await app.inject({
    method: "POST",
    url: "/api/v1/school-bindings",
    headers: uZero.auth,
    body: { school_id: "haut", student_no: "2024990001", consent_id: cZero.body.data.id },
    nowMs
  });
  await app.inject({
    method: "POST",
    url: `/api/v1/school-bindings/${bZero.body.data.id}/complete`,
    headers: uZero.auth,
    body: { consent_id: cZero.body.data.id, delegated_secret: "mock_sec_skip" },
    nowMs
  });
  const planZero = await app.inject({
    method: "POST",
    url: "/api/v1/reservation-plans",
    headers: uZero.auth,
    body: {
      school_binding_id: bZero.body.data.id,
      consent_id: cZero.body.data.id,
      area_name: "五层中区",
      candidate_seats: ["01桌 A座"],
      target_local_date: "2026-11-15",
      target_local_time: "07:00:00",
      repeat_days: 7,
      remaining_days: 7
    },
    nowMs
  });
  assert.equal(planZero.status, 201);
  const zeroJobId = planZero.body.data.job_id;
  await app.reservationEngine.runScheduleEvent(zeroJobId, "PRECHECK", Date.parse("2026-11-15T06:30:00+08:00"));
  assert.equal(app.store.reservationJobs.get(zeroJobId).state, "SKIPPED_FINANCE");
  const zeroEvents = app.store.eventsForJob(zeroJobId);
  assert.ok(zeroEvents.filter((e) => e.event_type !== "PRECHECK").every((e) => e.status !== "ARMED"));
  await app.reservationEngine.runScheduleEvent(zeroJobId, "FIRE", Date.parse("2026-11-15T07:00:00+08:00"));
  assert.equal(app.store.reservationJobs.get(zeroJobId).state, "SKIPPED_FINANCE", "FIRE must be a no-op after SKIPPED_FINANCE");
  assert.equal(app.store.recordsForUser("reservationJobs", uZero.uid).length, 1, "No Day 2 rollover after SKIPPED_FINANCE");

  // 2) Production allowSandboxFallback=false blocks non-live 'delegated_android_session' without charging 1 🍑
  const uProd = await loginStudent("sub_prod_nomock", 50_000);
  const cProd1 = await app.inject({ method: "POST", url: "/api/v1/me/consents", headers: uProd.auth, body: { school_id: "haut" }, nowMs });
  const cProd2 = await app.inject({ method: "POST", url: "/api/v1/me/consents", headers: uProd.auth, body: { school_id: "haut" }, nowMs });
  assert.equal(cProd2.body.data.id, cProd1.body.data.id, "POST /me/consents reuses active consent");
  const bProd1 = await app.inject({
    method: "POST",
    url: "/api/v1/school-bindings",
    headers: uProd.auth,
    body: { school_id: "haut", student_no: "2024990002", consent_id: cProd1.body.data.id },
    nowMs
  });
  const bProd2 = await app.inject({
    method: "POST",
    url: "/api/v1/school-bindings",
    headers: uProd.auth,
    body: { school_id: "haut", student_no: "2024990002", consent_id: cProd1.body.data.id },
    nowMs
  });
  assert.equal(bProd2.body.data.id, bProd1.body.data.id, "POST /school-bindings reuses active same-student_no binding");
  await app.inject({
    method: "POST",
    url: `/api/v1/school-bindings/${bProd1.body.data.id}/complete`,
    headers: uProd.auth,
    body: { consent_id: cProd1.body.data.id, delegated_secret: "delegated_android_session" },
    nowMs
  });
  const planProd = await app.inject({
    method: "POST",
    url: "/api/v1/reservation-plans",
    headers: uProd.auth,
    body: {
      school_binding_id: bProd1.body.data.id,
      consent_id: cProd1.body.data.id,
      area_name: "五层中区",
      candidate_seats: ["01桌 C座"],
      target_local_date: "2026-11-15",
      target_local_time: "07:00:00"
    },
    nowMs
  });
  app.schoolProvider.allowSandboxFallback = false;
  try {
    // execute-now now requires an OPEN booking window (07:00-21:30 Asia/Shanghai)
    // for a TODAY booking — drive it at 07:00 so the credential check is reached.
    const execProd = await app.inject({
      method: "POST",
      url: `/api/v1/reservation-jobs/${planProd.body.data.job_id}/execute-now`,
      headers: uProd.auth,
      body: {},
      nowMs: Date.parse("2026-11-15T07:00:00+08:00")
    });
    assert.equal(execProd.body.data.job.state, "FAILED");
    assert.equal(app.store.recordsForUser("reservationOrders", uProd.uid).length, 0, "Zero orders/debits when non-live credential rejected");
  } finally {
    app.schoolProvider.allowSandboxFallback = true;
  }

  // 3) kill_switch enabled right before FIRE aborts FIRE cleanly with SCHOOL_KILL_SWITCH_ACTIVE
  const planKill = await app.inject({
    method: "POST",
    url: "/api/v1/reservation-plans",
    headers: uProd.auth,
    body: {
      school_binding_id: bProd1.body.data.id,
      consent_id: cProd1.body.data.id,
      area_name: "五层中区",
      candidate_seats: ["01桌 D座"],
      target_local_date: "2026-11-16",
      target_local_time: "07:00:00"
    },
    nowMs
  });
  assert.equal(planKill.status, 201);
  const adminUser = app.store.findOrCreateCloudUser({
    issuer: app.identity.expectedIssuer,
    subject: "ops_killswitch_admin",
    username: "ops_killswitch_admin",
    role: "admin"
  });
  const adminSess = app.identity.issueDeviceSession(adminUser, "Admin KillSwitch");
  const adminAuth = { authorization: `Bearer ${adminSess.access_token}` };
  const ksOn = await app.inject({
    method: "POST",
    url: "/api/v1/admin/schools/haut/kill-switch",
    headers: adminAuth,
    body: { kill_switch: true }
  });
  assert.equal(ksOn.status, 200);
  try {
    await app.reservationEngine.runScheduleEvent(
      planKill.body.data.job_id,
      "FIRE",
      Date.parse("2026-11-16T07:00:00+08:00")
    );
    assert.equal(app.store.reservationJobs.get(planKill.body.data.job_id).state, "CANCELLED");
    assert.equal(app.store.reservationJobs.get(planKill.body.data.job_id).last_error_code, "SCHOOL_KILL_SWITCH_ACTIVE");
  } finally {
    await app.inject({
      method: "POST",
      url: "/api/v1/admin/schools/haut/kill-switch",
      headers: adminAuth,
      body: { kill_switch: false }
    });
  }

  // 4) Transient SSO settlement error -> DEBIT_PENDING -> settled by retryPendingDebits()
  const planRetry = await app.inject({
    method: "POST",
    url: "/api/v1/reservation-plans",
    headers: uProd.auth,
    body: {
      school_binding_id: bProd1.body.data.id,
      consent_id: cProd1.body.data.id,
      area_name: "五层中区",
      candidate_seats: ["02桌 A座"],
      target_local_date: "2026-11-17",
      target_local_time: "07:00:00"
    },
    nowMs
  });
  const origAdjust = app.financeBridge.adjustBalanceIdempotent.bind(app.financeBridge);
  let failOnce = true;
  app.financeBridge.adjustBalanceIdempotent = async (payload) => {
    if (failOnce) {
      failOnce = false;
      throw new Error("Simulated transient SSO 502");
    }
    return origAdjust(payload);
  };
  try {
    await app.reservationEngine.runScheduleEvent(
      planRetry.body.data.job_id,
      "FIRE",
      Date.parse("2026-11-17T07:00:00+08:00")
    );
    const retryJob = app.store.reservationJobs.get(planRetry.body.data.job_id);
    assert.equal(retryJob.state, "CONFIRMED");
    assert.equal(retryJob.billing_state, "DEBIT_PENDING");
    const retryRes = await app.financeService.retryPendingDebits(Date.parse("2026-11-17T07:00:35+08:00"));
    assert.equal(retryRes.retried.length, 1);
    assert.equal(retryRes.retried[0].payment_state, "PAID");
    assert.equal(retryJob.billing_state, "PAID");
  } finally {
    app.financeBridge.adjustBalanceIdempotent = origAdjust;
  }

  // 5) Moments Lost & Found Multi-Turn Private Chat (#9)
  const uFinder = await loginStudent("sub_chat_finder", 10_000);
  const postRes = await app.inject({
    method: "POST",
    url: "/api/v1/moments/posts",
    headers: uProd.auth,
    body: {
      type: "LOST",
      title: "丢失深蓝色校园卡套",
      campus: "莲花街校区",
      location: "钟楼二楼",
      contact: "微信: owner_wx_99",
      contact_visibility: "ON_REQUEST"
    },
    nowMs
  });
  assert.equal(postRes.status, 201);
  const chatPostId = postRes.body.data.id;

  // Owner cannot send contact request to own post
  const selfReq = await app.inject({
    method: "POST",
    url: `/api/v1/moments/posts/${chatPostId}/contact-requests`,
    headers: uProd.auth,
    body: { message: "我自己测试一下" },
    nowMs
  });
  assert.equal(selfReq.status, 400);

  // Finder sends message 1 -> Owner replies via REPLY -> Finder replies via REPLY -> Owner APPROVEs
  const m1 = await app.inject({
    method: "POST",
    url: `/api/v1/moments/posts/${chatPostId}/contact-requests`,
    headers: uFinder.auth,
    body: { sender_name: "拾得同学", message: "同学你好，卡套背面是不是有小猫贴纸？", contact_info: "QQ: 889900" },
    nowMs
  });
  assert.equal(m1.status, 201);
  const threadId = m1.body.data.id;
  assert.equal(m1.body.data.messages.length, 1);

  const ownerSnap = await app.inject({ method: "GET", url: "/api/v1/moments/snapshot", headers: uProd.auth, nowMs });
  const ownerPostView = ownerSnap.body.data.posts.find((p) => p.id === chatPostId);
  assert.equal(ownerPostView.pending_contact_requests_count, 1);

  const m2 = await app.inject({
    method: "POST",
    url: `/api/v1/moments/posts/${chatPostId}/contact-requests/${threadId}/action`,
    headers: uProd.auth,
    body: { action: "REPLY", reply_message: "对的对的！卡号尾号是 3521！" },
    nowMs: nowMs + 1000
  });
  assert.equal(m2.status, 200);
  assert.equal(m2.body.data.messages.length, 2);
  assert.equal(m2.body.data.messages[1].sender_role, "OWNER");

  const m3 = await app.inject({
    method: "POST",
    url: `/api/v1/moments/posts/${chatPostId}/contact-requests/${threadId}/action`,
    headers: uFinder.auth,
    body: { action: "REPLY", reply_message: "核对上了！我放在钟楼值班室还是当面给你？" },
    nowMs: nowMs + 2000
  });
  assert.equal(m3.status, 200);
  assert.equal(m3.body.data.messages.length, 3);
  assert.equal(m3.body.data.messages[2].sender_role, "REQUESTER");

  const m4 = await app.inject({
    method: "POST",
    url: `/api/v1/moments/posts/${chatPostId}/contact-requests/${threadId}/action`,
    headers: uProd.auth,
    body: { action: "APPROVE", reply_message: "太感谢啦，加我微信当面拿吧！" },
    nowMs: nowMs + 3000
  });
  assert.equal(m4.status, 200);
  assert.equal(m4.body.data.status, "APPROVED");
  assert.equal(m4.body.data.messages.length, 4);
  assert.equal(m4.body.data.initiator_contact, "微信: owner_wx_99");
});

const EXPECTED_CT02_AVAILABILITY_ROUTES = Object.freeze([
  { method: "PUT", path: "/api/v1/groups/{groupId}/availability/me", operationId: "replaceMyGroupAvailability", auth: "bearer" },
  { method: "DELETE", path: "/api/v1/groups/{groupId}/availability/me", operationId: "deleteMyGroupAvailability", auth: "bearer" },
  { method: "POST", path: "/api/v1/groups/{groupId}/availability/query", operationId: "queryGroupAvailability", auth: "bearer" },
  { method: "GET", path: "/api/v1/groups/{groupId}/polls", operationId: "listGroupPolls", auth: "bearer" },
  { method: "POST", path: "/api/v1/groups/{groupId}/polls", operationId: "createGroupPoll", auth: "bearer" },
  { method: "GET", path: "/api/v1/polls/{pollId}", operationId: "getGroupPoll", auth: "bearer" },
  { method: "POST", path: "/api/v1/polls/{pollId}/votes", operationId: "upsertGroupPollVote", auth: "bearer" },
  { method: "POST", path: "/api/v1/polls/{pollId}/confirm", operationId: "confirmGroupPoll", auth: "bearer" }
]);

const EXPECTED_CT03_PLANNED_ROUTES = Object.freeze([
  { method: "POST", path: "/api/v1/groups/{groupId}/ledger/entries", operationId: "createLedgerEntry", auth: "bearer" },
  { method: "GET", path: "/api/v1/groups/{groupId}/ledger/entries", operationId: "listLedgerEntries", auth: "bearer" },
  { method: "POST", path: "/api/v1/groups/{groupId}/ledger/entries/{entryId}/amend", operationId: "amendLedgerEntry", auth: "bearer" },
  { method: "GET", path: "/api/v1/groups/{groupId}/ledger/balances", operationId: "getLedgerBalances", auth: "bearer" },
  { method: "POST", path: "/api/v1/groups/{groupId}/settlements", operationId: "createSettlement", auth: "bearer" },
  { method: "GET", path: "/api/v1/groups/{groupId}/settlements", operationId: "listSettlements", auth: "bearer" },
  { method: "GET", path: "/api/v1/settlements/{settlementId}", operationId: "getSettlement", auth: "bearer" },
  { method: "POST", path: "/api/v1/settlements/{settlementId}/confirm", operationId: "confirmSettlement", auth: "bearer" },
  { method: "POST", path: "/api/v1/settlements/{settlementId}/cancel", operationId: "cancelSettlement", auth: "bearer" },
  { method: "POST", path: "/api/v1/groups/{groupId}/rotas", operationId: "createDutyRota", auth: "bearer" },
  { method: "GET", path: "/api/v1/groups/{groupId}/rotas", operationId: "listDutyRotas", auth: "bearer" },
  { method: "GET", path: "/api/v1/rotas/{rotaId}", operationId: "getDutyRota", auth: "bearer" },
  { method: "PATCH", path: "/api/v1/rotas/{rotaId}", operationId: "updateDutyRota", auth: "bearer" },
  { method: "GET", path: "/api/v1/groups/{groupId}/duty-tasks", operationId: "listDutyTasks", auth: "bearer" },
  { method: "POST", path: "/api/v1/duty-tasks/{taskId}/complete", operationId: "completeDutyTask", auth: "bearer" },
  { method: "POST", path: "/api/v1/duty-tasks/{taskId}/confirm", operationId: "confirmDutyTaskCompletion", auth: "bearer" },
  { method: "POST", path: "/api/v1/duty-tasks/{taskId}/skip", operationId: "skipDutyTask", auth: "bearer" },
  { method: "POST", path: "/api/v1/rotas/{rotaId}/swaps", operationId: "requestDutySwap", auth: "bearer" },
  { method: "GET", path: "/api/v1/rotas/{rotaId}/swaps", operationId: "listDutySwaps", auth: "bearer" },
  { method: "GET", path: "/api/v1/duty-swaps/{swapId}", operationId: "getDutySwap", auth: "bearer" },
  { method: "POST", path: "/api/v1/duty-swaps/{swapId}/resolve", operationId: "resolveDutySwap", auth: "bearer" },
  { method: "POST", path: "/api/v1/groups/{groupId}/repairs", operationId: "createRepairTicket", auth: "bearer" },
  { method: "GET", path: "/api/v1/groups/{groupId}/repairs", operationId: "listRepairTickets", auth: "bearer" },
  { method: "GET", path: "/api/v1/repairs/{repairId}", operationId: "getRepairTicket", auth: "bearer" },
  { method: "PATCH", path: "/api/v1/repairs/{repairId}", operationId: "updateRepairTicket", auth: "bearer" },
  { method: "POST", path: "/api/v1/repairs/{repairId}/status", operationId: "transitionRepairStatus", auth: "bearer" },
  { method: "POST", path: "/api/v1/repairs/{repairId}/review", operationId: "submitRepairReview", auth: "bearer" }
]);

const EXPECTED_CT04_ACTIVE_ROUTES = Object.freeze([
  { method: "POST", path: "/api/v1/places/{placeRef}/reports", operationId: "createPlaceStatusReport", auth: "bearer" },
  { method: "GET", path: "/api/v1/places/{placeRef}/reports", operationId: "listPlaceStatusReports", auth: "bearer" },
  { method: "GET", path: "/api/v1/places/status", operationId: "queryPlaceStatus", auth: "bearer" },
  { method: "POST", path: "/api/v1/places/status/subscriptions", operationId: "createPlaceStatusSubscription", auth: "bearer" },
  { method: "GET", path: "/api/v1/places/status/subscriptions", operationId: "listPlaceStatusSubscriptions", auth: "bearer" },
  { method: "DELETE", path: "/api/v1/places/status/subscriptions/{subscriptionId}", operationId: "deletePlaceStatusSubscription", auth: "bearer" },
  { method: "POST", path: "/api/v1/place-reports/{reportId}/flag", operationId: "flagPlaceStatusReport", auth: "bearer" },
  { method: "GET", path: "/api/v1/admin/place-report-flags", operationId: "listPlaceReportFlags", auth: "bearer" },
  { method: "POST", path: "/api/v1/admin/place-report-flags/{flagId}/review", operationId: "reviewPlaceReportFlag", auth: "bearer" }
]);

const EXPECTED_CT05_RESERVED_ROUTES = Object.freeze([
  { method: "GET", path: "/api/v1/boards", operationId: "listBoards", auth: "public" },
  { method: "GET", path: "/api/v1/boards/{boardId}/posts", operationId: "listBoardPosts", auth: "public" },
  { method: "POST", path: "/api/v1/posts", operationId: "createPost", auth: "public" },
  { method: "GET", path: "/api/v1/posts/{postId}", operationId: "getPost", auth: "public" },
  { method: "DELETE", path: "/api/v1/posts/{postId}", operationId: "deletePost", auth: "public" },
  { method: "POST", path: "/api/v1/posts/{postId}/replies", operationId: "createPostReply", auth: "public" },
  { method: "GET", path: "/api/v1/search/posts", operationId: "searchPosts", auth: "public" },
  { method: "POST", path: "/api/v1/reports", operationId: "createReport", auth: "public" },
  { method: "GET", path: "/api/v1/admin/moderation/queue", operationId: "listModerationQueue", auth: "public" },
  { method: "POST", path: "/api/v1/admin/moderation/{itemId}/actions", operationId: "createModerationAction", auth: "public" },
  { method: "POST", path: "/api/v1/media/uploads", operationId: "createMediaUpload", auth: "public" },
  { method: "POST", path: "/api/v1/media/uploads/{uploadId}/complete", operationId: "completeMediaUpload", auth: "public" }
]);

const EXPECTED_CT06_ACTIVE_ROUTES = Object.freeze([
  { method: "GET", path: "/api/v1/content-packs", operationId: "listContentPacks", auth: "bearer" },
  { method: "GET", path: "/api/v1/content-packs/{packId}/versions", operationId: "listContentPackVersions", auth: "bearer" },
  { method: "GET", path: "/api/v1/content-packs/{packId}/versions/{version}", operationId: "getContentPackVersion", auth: "bearer" },
  { method: "GET", path: "/api/v1/content-packs/{packId}/versions/{version}/download", operationId: "downloadContentPackArtifact", auth: "bearer" },
  { method: "POST", path: "/api/v1/content-pack-submissions", operationId: "createContentPackSubmission", auth: "bearer" },
  { method: "GET", path: "/api/v1/content-pack-submissions/{submissionId}", operationId: "getContentPackSubmission", auth: "bearer" },
  { method: "GET", path: "/api/v1/admin/content-pack-submissions", operationId: "listContentPackSubmissionReviews", auth: "bearer" },
  { method: "POST", path: "/api/v1/admin/content-pack-submissions/{submissionId}/review", operationId: "reviewContentPackSubmission", auth: "bearer" },
  { method: "POST", path: "/api/v1/admin/content-packs", operationId: "publishContentPackVersion", auth: "bearer" },
  { method: "POST", path: "/api/v1/admin/content-packs/{packId}/versions/{version}/retire", operationId: "retireContentPackVersion", auth: "bearer" }
]);


const EXPECTED_CT07_PLANNED_ROUTES = Object.freeze([
  { method: "GET", path: "/api/v1/sync/devices", operationId: "listSyncDevices", auth: "bearer" },
  { method: "PUT", path: "/api/v1/sync/devices/{deviceId}", operationId: "registerSyncDevice", auth: "bearer" },
  { method: "DELETE", path: "/api/v1/sync/devices/{deviceId}", operationId: "revokeSyncDevice", auth: "bearer" },
  { method: "PUT", path: "/api/v1/sync/blobs/{blobId}", operationId: "putSyncBlob", auth: "bearer" },
  { method: "GET", path: "/api/v1/sync/blobs/{blobId}", operationId: "downloadSyncBlob", auth: "bearer" },
  { method: "DELETE", path: "/api/v1/sync/blobs/{blobId}", operationId: "deleteSyncBlob", auth: "bearer" },
  { method: "GET", path: "/api/v1/sync/changes", operationId: "listSyncChanges", auth: "bearer" }
]);

const EXPECTED_CT02_REMAINING_PLANNED_ROUTES = Object.freeze([]);
const EXPECTED_CT_PLANNED_ROUTE_COUNT = EXPECTED_CT02_REMAINING_PLANNED_ROUTES.length;

test("Contract Parity: CT contracts are active in runtime with no planned contract-only gaps", () => {
  const app = createCampusCloudApp({ requireAdminAccess: false });
  const coreRegistered = app.getRegisteredCoreRoutes();
  const reservedRegistered = app.getRegisteredReservedRoutes();
  const inventoryPartitions = partitionByStatus(loadInventoryOperations());
  const openApiPartitions = partitionByStatus(parseOpenApiOperations(loadOpenApiText()));
  assert.deepEqual(inventoryPartitions.unknown, [], "endpoint inventory must use only active/planned/reserved statuses");
  assert.deepEqual(openApiPartitions.unknown, [], "OpenAPI x-dis-status must use only active/planned/reserved statuses");

  const plannedInventory = inventoryPartitions.planned;
  const plannedOpenApi = openApiPartitions.planned;
  const reservedInventory = inventoryPartitions.reserved;
  const reservedOpenApi = openApiPartitions.reserved;
  assert.equal(plannedInventory.length, EXPECTED_CT_PLANNED_ROUTE_COUNT, "endpoint-inventory.yaml must not declare any CT planned contract-only operation after W4-07");
  assert.equal(plannedOpenApi.length, EXPECTED_CT_PLANNED_ROUTE_COUNT, "OpenAPI must not declare any CT planned contract-only operation after W4-07");
  assertUniqueOperationIds(coreRegistered, "active core runtime");
  assertUniqueOperationIds(inventoryPartitions.active, "active endpoint inventory");
  assertUniqueOperationIds(openApiPartitions.active, "active OpenAPI");
  assertUniqueOperationIds(plannedInventory, "planned endpoint inventory");
  assertUniqueOperationIds(plannedOpenApi, "planned OpenAPI");
  assertUniqueRouteKeys(plannedInventory, "planned endpoint inventory");
  assertUniqueRouteKeys(plannedOpenApi, "planned OpenAPI");
  assertUniqueOperationIds(reservedInventory, "reserved endpoint inventory");
  assertUniqueOperationIds(reservedOpenApi, "reserved OpenAPI");
  assertUniqueRouteKeys(reservedInventory, "reserved endpoint inventory");
  assertUniqueRouteKeys(reservedOpenApi, "reserved OpenAPI");
  assertUniqueOperationIds(reservedRegistered, "reserved runtime");
  assertUniqueRouteKeys(reservedRegistered, "reserved runtime");
  assert.equal(reservedInventory.length, EXPECTED_CT05_RESERVED_ROUTES.length, "endpoint-inventory.yaml must declare exactly the 12 CT-05 reserved operations");
  assert.equal(reservedOpenApi.length, EXPECTED_CT05_RESERVED_ROUTES.length, "OpenAPI must declare exactly the 12 CT-05 reserved operations");

  const ct01Leftover = plannedInventory.filter((entry) => entry.contractCard === "CT-01");
  assert.equal(ct01Leftover.length, 0, "W4-01 leaves no CT-01 planned inventory entries behind");

  const ct02Leftover = plannedInventory.filter((entry) => entry.contractCard === "CT-02");
  assert.deepEqual(
    ct02Leftover.map(({ method, path, operationId, auth }) => ({ method, path, operationId, auth })),
    EXPECTED_CT02_REMAINING_PLANNED_ROUTES,
    "W4-07 closes the poll-list discovery gap; every CT-02 route is active"
  );

  const ct03Inventory = inventoryPartitions.active.filter((entry) => entry.contractCard === "CT-03");
  assert.equal(ct03Inventory.length, EXPECTED_CT03_PLANNED_ROUTES.length, "CT-03 active inventory entries must be explicitly countable");
  assert.deepEqual(
    ct03Inventory.map(({ method, path, operationId, auth }) => ({ method, path, operationId, auth })),
    EXPECTED_CT03_PLANNED_ROUTES,
    "CT-03 active inventory must exactly match the approved ledger/duty/repair route slice"
  );

  const ct04PlannedLeftover = plannedInventory.filter((entry) => entry.contractCard === "CT-04");
  assert.equal(ct04PlannedLeftover.length, 0, "W4-04 leaves no CT-04 planned inventory entries behind");

  const ct05Inventory = reservedInventory.filter((entry) => entry.contractCard === "CT-05");
  assert.equal(ct05Inventory.length, EXPECTED_CT05_RESERVED_ROUTES.length, "CT-05 reserved inventory entries must be explicitly countable");
  assert.deepEqual(
    ct05Inventory.map(({ method, path, operationId, auth }) => ({ method, path, operationId, auth })),
    EXPECTED_CT05_RESERVED_ROUTES,
    "CT-05 reserved inventory must exactly match the approved forum/private-messaging reserved route slice"
  );

  const ct06Inventory = inventoryPartitions.active.filter((entry) => entry.contractCard === "CT-06");
  assert.equal(ct06Inventory.length, EXPECTED_CT06_ACTIVE_ROUTES.length, "CT-06 active inventory entries must be explicitly countable");
  assert.deepEqual(
    ct06Inventory.map(({ method, path, operationId, auth }) => ({ method, path, operationId, auth })),
    EXPECTED_CT06_ACTIVE_ROUTES,
    "CT-06 active inventory must exactly match the approved content-pack catalog/review route slice"
  );

  const ct07PlannedLeftover = plannedInventory.filter((entry) => entry.contractCard === "CT-07");
  assert.equal(ct07PlannedLeftover.length, 0, "W4-11 leaves no CT-07 planned inventory entries behind");
  const ct07ActiveInventory = inventoryPartitions.active.filter((entry) => entry.contractCard === "CT-07");
  assert.equal(ct07ActiveInventory.length, EXPECTED_CT07_PLANNED_ROUTES.length, "CT-07 active inventory entries must be explicitly countable");
  assert.deepEqual(
    ct07ActiveInventory.map(({ method, path, operationId, auth }) => ({ method, path, operationId, auth })),
    EXPECTED_CT07_PLANNED_ROUTES,
    "CT-07 active inventory must exactly match the approved E2EE sync device/blob/changes route slice"
  );

  const coreByKey = byRouteKey(coreRegistered);
  const reservedRegisteredByKey = byRouteKey(reservedRegistered);
  const activeInventoryByKey = byRouteKey(inventoryPartitions.active);
  const activeOpenApiByKey = byRouteKey(openApiPartitions.active);
  const ct01RouteKeys = new Set(EXPECTED_CT01_GROUP_ROUTES.map((entry) => routeKey(entry)));
  const groupInventoryRoutes = inventoryPartitions.active.filter((entry) => ct01RouteKeys.has(routeKey(entry)));
  assert.equal(groupInventoryRoutes.length, EXPECTED_CT01_GROUP_ROUTES.length, "CT-01 active inventory entries must be explicitly countable");
  assert.deepEqual(
    groupInventoryRoutes.map(({ method, path, operationId, auth }) => ({ method, path, operationId, auth })),
    EXPECTED_CT01_GROUP_ROUTES,
    "CT-01 active inventory must exactly match the approved group/invite/member route slice"
  );

  const placeStatusInventoryRoutes = inventoryPartitions.active.filter(
    (entry) => entry.contractCard === "CT-04" || entry.path.startsWith("/api/v1/places") || entry.path.startsWith("/api/v1/place-reports") || entry.path.startsWith("/api/v1/admin/place-report-flags")
  );
  assert.equal(placeStatusInventoryRoutes.length, EXPECTED_CT04_ACTIVE_ROUTES.length, "CT-04 active inventory entries must be explicitly countable");
  assert.deepEqual(
    placeStatusInventoryRoutes.map(({ method, path, operationId, auth }) => ({ method, path, operationId, auth })),
    EXPECTED_CT04_ACTIVE_ROUTES,
    "CT-04 active inventory must exactly match the approved place status route slice"
  );

  for (const expected of [...EXPECTED_CT01_GROUP_ROUTES, ...EXPECTED_CT03_PLANNED_ROUTES, ...EXPECTED_CT04_ACTIVE_ROUTES, ...EXPECTED_CT06_ACTIVE_ROUTES, ...EXPECTED_CT07_PLANNED_ROUTES]) {
    const key = routeKey(expected);
    const inventory = activeInventoryByKey.get(key);
    const openApi = activeOpenApiByKey.get(key);
    const runtime = coreByKey.get(key);
    assert.ok(inventory, "active contract route missing from active inventory: " + key);
    assert.ok(openApi, "active contract route missing from active OpenAPI: " + key);
    assert.ok(runtime, "active contract route missing from runtime core routes: " + key);
    assert.equal(inventory.status, "active", "inventory entry must be active: " + key);
    assert.equal(openApi.status, "active", "OpenAPI operation must be active: " + key);
    assert.equal(inventory.operationId, expected.operationId, "inventory operationId mismatch: " + key);
    assert.equal(openApi.operationId, expected.operationId, "OpenAPI operationId mismatch: " + key);
    assert.equal(runtime.operationId, expected.operationId, "runtime operationId mismatch: " + key);
    assert.equal(runtime.auth, expected.auth, "runtime auth mismatch: " + key);
  }

  const ct02RouteKeys = new Set(EXPECTED_CT02_AVAILABILITY_ROUTES.map((entry) => routeKey(entry)));
  const ct02ActiveInventory = inventoryPartitions.active.filter((entry) => ct02RouteKeys.has(routeKey(entry)));
  assert.equal(ct02ActiveInventory.length, EXPECTED_CT02_AVAILABILITY_ROUTES.length, "CT-02 active inventory entries must be explicitly countable");
  assert.deepEqual(
    ct02ActiveInventory.map(({ method, path, operationId, auth }) => ({ method, path, operationId, auth })),
    EXPECTED_CT02_AVAILABILITY_ROUTES,
    "CT-02 active inventory must exactly match the approved availability/poll route slice"
  );
  for (const expected of EXPECTED_CT02_AVAILABILITY_ROUTES) {
    const key = routeKey(expected);
    const inventory = activeInventoryByKey.get(key);
    const openApi = activeOpenApiByKey.get(key);
    const runtime = coreByKey.get(key);
    assert.ok(inventory, "CT-02 route missing from active inventory: " + key);
    assert.ok(openApi, "CT-02 route missing from active OpenAPI: " + key);
    assert.ok(runtime, "CT-02 route missing from runtime core routes: " + key);
    assert.equal(inventory.status, "active", "CT-02 inventory entry must be active: " + key);
    assert.equal(openApi.status, "active", "CT-02 OpenAPI operation must be active: " + key);
    assert.equal(inventory.operationId, expected.operationId, "CT-02 inventory operationId mismatch: " + key);
    assert.equal(openApi.operationId, expected.operationId, "CT-02 OpenAPI operationId mismatch: " + key);
    assert.equal(runtime.operationId, expected.operationId, "CT-02 runtime operationId mismatch: " + key);
    assert.equal(runtime.auth, expected.auth, "CT-02 runtime auth mismatch: " + key);
  }

  const registeredByKey = byRouteKey(app.getRegisteredRoutes());
  const activeRuntimeByKey = byRouteKey([...coreRegistered, ...app.getRegisteredExtensionRoutes()]);
  const plannedInventoryByKey = byRouteKey(plannedInventory);
  const plannedOpenApiByKey = byRouteKey(plannedOpenApi);
  assert.deepEqual(sortedOperationIds(plannedInventory), sortedOperationIds(plannedOpenApi), "planned inventory/OpenAPI operationId sets must be identical");
  for (const planned of plannedInventory) {
    const key = routeKey(planned);
    const openApi = plannedOpenApiByKey.get(key);
    assert.ok(openApi, "planned inventory entry missing from planned OpenAPI operations: " + key);
    assert.equal(openApi.operationId, planned.operationId, "planned OpenAPI operationId mismatch on " + key);
    assert.equal(planned.status, "planned", "planned inventory entry must carry machine-readable status: " + key);
    assert.ok(/^CT-[0-9]+$/.test(planned.contractCard || ""), "planned inventory entry must carry machine-readable contract_card: " + key);
    assert.ok(planned.auth, "planned inventory entry must carry auth mode: " + key);
    assert.ok(!registeredByKey.has(key), "planned contract-only endpoint must not silently exist in runtime before its implementation card: " + key);
  }
  for (const planned of plannedOpenApi) {
    const key = routeKey(planned);
    assert.ok(plannedInventoryByKey.has(key), "planned OpenAPI operation missing from planned endpoint inventory: " + key);
    assert.equal(planned.status, "planned", "planned OpenAPI operation must carry x-dis-status planned: " + key);
  }

  const reservedInventoryByKey = byRouteKey(reservedInventory);
  const reservedOpenApiByKey = byRouteKey(reservedOpenApi);
  assert.deepEqual(sortedOperationIds(reservedInventory), sortedOperationIds(reservedOpenApi), "reserved inventory/OpenAPI operationId sets must be identical");
  assert.deepEqual(
    reservedRegistered,
    EXPECTED_CT05_RESERVED_ROUTES,
    "reserved runtime registration must exactly match the CT-05 reserved contract slice without flipping it active"
  );
  for (const reserved of reservedInventory) {
    const key = routeKey(reserved);
    const openApi = reservedOpenApiByKey.get(key);
    assert.ok(openApi, "reserved inventory entry missing from reserved OpenAPI operations: " + key);
    assert.equal(openApi.operationId, reserved.operationId, "reserved OpenAPI operationId mismatch on " + key);
    assert.equal(reserved.status, "reserved", "reserved inventory entry must carry machine-readable status: " + key);
    assert.equal(reserved.contractCard, "CT-05", "reserved inventory entry must carry contract_card CT-05: " + key);
    assert.equal(reserved.auth, "public", "reserved inventory entry must declare uniform-501 public auth semantics (no authentication gate before the uniform 501): " + key);
    assert.ok(!activeRuntimeByKey.has(key), "reserved endpoint must stay out of the active route registry and must not flip active: " + key);
    const reservedRuntime = reservedRegisteredByKey.get(key);
    assert.ok(reservedRuntime, "reserved endpoint must be explicitly registered in the separate reserved runtime registry: " + key);
    assert.equal(reservedRuntime.operationId, reserved.operationId, "reserved runtime operationId mismatch on " + key);
    assert.equal(reservedRuntime.auth, reserved.auth, "reserved runtime auth mismatch on " + key);
  }
  for (const reserved of reservedOpenApi) {
    const key = routeKey(reserved);
    assert.ok(reservedInventoryByKey.has(key), "reserved OpenAPI operation missing from reserved endpoint inventory: " + key);
    assert.equal(reserved.status, "reserved", "reserved OpenAPI operation must carry x-dis-status reserved: " + key);
  }

  console.log(
    "[CONTRACT-PARITY] active=" + inventoryPartitions.active.length + " planned=" + plannedOpenApi.length +
      " reserved=" + reservedOpenApi.length + " reserved_inventory=" + reservedInventory.length +
      " reserved_runtime=" + reservedRegistered.length
  );
});


test("Contract Parity: CT-07 second-review privacy, pagination, quota, and lifecycle closures are machine-frozen", () => {
  const openApi = loadOpenApiText();
  const asyncApi = fs.readFileSync(path.join(REPO_ROOT, "contracts/asyncapi/events-v1.yaml"), "utf8");
  const errorCatalog = fs.readFileSync(path.join(REPO_ROOT, "contracts/errors/error-catalog.yaml"), "utf8");
  const examples = fs.readFileSync(path.join(REPO_ROOT, "contracts/examples/cloud-api-examples.http"), "utf8");

  function assertIncludes(text, fragments, label) {
    for (const fragment of fragments) {
      assert.ok(text.includes(fragment), label + " missing required fragment: " + fragment.slice(0, 120));
    }
  }

  assertIncludes(openApi, [
    "x-dis-sync-e2ee-v1:\n  length_side_channel:",
    "padding_scheme: DIS_SYNC_SIZE_BUCKETS_POW4_V1",
    "bucket_sizes_bytes: [1024, 4096, 16384, 65536, 262144, 1048576]",
    "plaintext_length_visibility: BUCKET_UPPER_BOUND_ONLY",
    "required: [format, cipher_suite, padding_scheme, key_id, nonce_base64]",
    "const: DIS_SYNC_SIZE_BUCKETS_POW4_V1",
    "enum: [1024, 4096, 16384, 65536, 262144, 1048576, null]",
    "ciphertext_size_bytes always means this padded bucket size rather than unpadded plaintext length"
  ], "CT-07 length side-channel closure");

  assertIncludes(openApi, [
    "meta.has_more is the authoritative continuation signal",
    "The server must not return an empty data page with has_more=true",
    "meta.snapshot_epoch is the fixed per-user change_sequence upper bound",
    "mutations committed during pagination receive sequences greater than the fixed epoch",
    "meta.compaction_epoch is the server's current contiguous per-user mutation-metadata compaction watermark",
    "A cursor whose position is below C is SYNC_CURSOR_EXPIRED",
    "- $ref: '#/components/parameters/SyncCursorParam'",
    "maxItems: 100",
    "required: [request_id, api_version, has_more, next_cursor, snapshot_epoch, compaction_epoch]"
  ], "CT-07 pagination closure");

  assertIncludes(openApi, [
    "x-dis-error-codes: [BAD_REQUEST, CLOUD_AUTH_REQUIRED, SYNC_DEVICE_NOT_FOUND, SYNC_PERMISSION_DENIED, REQUEST_DUPLICATE, STORAGE_PERSISTENCE_FAILED, STORAGE_COMMIT_UNKNOWN]",
    "SYNC_VECTOR_OVERFLOW, SYNC_VECTOR_CONFLICT, SYNC_BLOB_TOO_LARGE, SYNC_BLOB_DELETED, SYNC_QUOTA_EXCEEDED, SYNC_BANDWIDTH_QUOTA_EXCEEDED",
    "SYNC_BLOB_NOT_FOUND, SYNC_BLOB_DELETED, SYNC_BANDWIDTH_QUOTA_EXCEEDED",
    "SYNC_VECTOR_INVALID, SYNC_VECTOR_OVERFLOW, SYNC_VECTOR_CONFLICT",
    "SYNC_CURSOR_EXPIRED, SYNC_BANDWIDTH_QUOTA_EXCEEDED, SYNC_PERMISSION_DENIED",
    "active_devices_per_user_max: 32",
    "registered_devices_per_user_max: 256",
    "live_blobs_per_user_max: 4096",
    "live_padded_ciphertext_bytes_per_user_max: 268435456",
    "sync_transfer_ingress_bytes_per_24h_per_user_max: 536870912",
    "sync_transfer_egress_bytes_per_24h_per_user_max: 536870912"
  ], "CT-07 error and quota closure");

  assertIncludes(openApi, [
    "A blob_id that has ever been tombstoned is permanently closed",
    "There is no causal recreation under the same blob_id",
    "A write that would introduce the 513th entry",
    "writer counter increment would exceed 2,147,483,647",
    "does not prove plaintext freshness or application logical version",
    "cannot prevent an authorized device from presenting a correctly fast-forwarded vector while uploading older ciphertext",
    "Consent withdrawal lifecycle is explicit",
    "Withdrawal invalidates every device-bound cursor and acknowledgement watermark",
    "automatically revokes every still-active sync device with reason CONSENT_WITHDRAWN",
    "Reauthorization after expiry starts from empty sync content state"
  ], "CT-07 tombstone, vector, CAS, and consent lifecycle closure");

  assertIncludes(asyncApi, [
    "pattern: '^dis:sync:user:[0-9a-fA-F-]{36}:device:[0-9a-fA-F-]{36}:(registered|revoked):v1$'",
    "pattern: '^dis:sync:user:[0-9a-fA-F-]{36}:blob:[0-9a-fA-F-]{36}:change:[0-9]+:written:v1$'",
    "pattern: '^dis:sync:user:[0-9a-fA-F-]{36}:blob:[0-9a-fA-F-]{36}:change:[0-9]+:deleted:v1$'",
    "padding_scheme, key_id, nonce_base64, ciphertext_sha256, ciphertext_size_bytes]",
    "const: DIS_SYNC_SIZE_BUCKETS_POW4_V1",
    "enum: [1024, 4096, 16384, 65536, 262144, 1048576]",
    "CONSENT_WITHDRAWN"
  ], "CT-07 AsyncAPI closure");
  const syncEventSchemas = asyncApi.slice(asyncApi.indexOf("    SyncDeviceLifecycleEvent:"));
  assert.equal((syncEventSchemas.match(/additionalProperties: false/g) || []).length, 5, "CT-07 AsyncAPI three payloads plus two nested vector entries must be additionalProperties:false");

  assertIncludes(errorCatalog, [
    "code: SYNC_QUOTA_EXCEEDED",
    "code: SYNC_BANDWIDTH_QUOTA_EXCEEDED",
    "code: SYNC_VECTOR_OVERFLOW"
  ], "CT-07 error catalog closure");
  assertIncludes(examples, [
    "\"padding_scheme\": \"DIS_SYNC_SIZE_BUCKETS_POW4_V1\"",
    "1,024-byte synthetic ciphertext+tag shape example in the smallest fixed bucket",
    "meta.has_more is authoritative"
  ], "CT-07 example closure");
});

test("C28：OpenAPI 发现接口报告的活动路由数与权威契约一致", async () => {
  const app = createCampusCloudApp({ requireAdminAccess: false });
  const response = await app.inject({ method: "GET", url: "/api/v1/openapi.json" });

  assert.equal(response.status, 200);
  assert.equal(response.body.code, "OPENAPI_SPEC");
  const openApiText = loadOpenApiText();
  const active = partitionByStatus(parseOpenApiOperations(openApiText)).active;
  assert.deepEqual(response.body.data, {
    openapi: "3.1.2",
    spec_yaml_length: openApiText.length,
    registered_operations: active.length
  });
});
