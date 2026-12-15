import test from "node:test";
import assert from "node:assert/strict";
import { buildRefundEventKey } from "../packages/finance/src/index.mjs";
import { all, consoleFixture, one, recordPaidOrder, visiblePage } from "./helpers/console-page.mjs";

function session(app, user) {
  const issued = app.identity.issueDeviceSession(user, "审计隔离验收", null, 1, Date.now(), "WEB_CONSOLE");
  const signed = app.identity.signWebSessionCookie({
    cloudUserId: user.id, accessToken: issued.access_token, refreshToken: issued.refresh_token
  });
  return (url, body) => app.inject({
    url, method: body ? "POST" : "GET", body,
    headers: url.startsWith("/console") ? { cookie: "dis_web_session=" + encodeURIComponent(signed) }
      : { authorization: "Bearer " + issued.access_token }
  });
}

function follow(node, label) {
  const links = all(node, "a", "href").filter(a => a.text === label);
  assert.equal(links.length, 1, "缺少唯一可见入口 " + label);
  return links[0].attrs.href.replaceAll("&amp;", "&").split("#")[0];
}

const main = html => one(visiblePage(html), "main");
const rows = node => all(node, "article", "data-audit-row");
const detail = node => one(node, "section", "id", "audit-detail");
const endpoint = "/api/v1/admin/audit-events";
const toggle = "/api/v1/admin/schools/haut/kill-switch";
const clock = iso => new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 23).replace("T", " ");

test("H05 总览区分无操作、仅较早记录可见和部分读取失败，不能把过滤当作空库", async () => {
  const { app, login } = consoleFixture();
  const viewer = login("audit-overview", "member", ["ADMIN", "SECURITY_AUDITOR"]);
  const overview = async () => (await viewer.open("overview")).main;
  app.store.auditEvents.length = 0;
  const empty = await overview();
  assert.match(empty.text, /暂无操作记录/);
  assert.doesNotMatch(empty.text, /最近十条内暂无可见记录|部分记录无法解析/);

  app.store.recordAudit({ action: "EARLY_CHANGE", resource_kind: "job", resource_ref: "early" });
  assert.match((await overview()).text, /EARLY_CHANGE/);
  for (let i = 0; i < 10; i++) {
    app.store.recordAudit({ action: "REFUND_ORDER", resource_kind: "reservation_order", resource_ref: "restricted-" + i });
  }
  const recent = await overview();
  assert.match(recent.text, /最近十条内暂无可见记录/);
  assert.doesNotMatch(recent.text, /暂无操作记录|REFUND_ORDER|restricted-|EARLY_CHANGE/);
  const history = main(await viewer.read(one(recent, "a", "href", "/console/audit").attrs.href));
  assert.match(history.text, /EARLY_CHANGE/);
  assert.doesNotMatch(history.text, /REFUND_ORDER|restricted-/);

  app.store.auditEvents.length = 0;
  app.store.auditEvents.push({ action: "INCOMPLETE" });
  const partial = await overview();
  assert.match(partial.text, /部分记录无法解析/);
  assert.doesNotMatch(partial.text, /暂无操作记录|最近十条内暂无可见记录|安全审计记录/);
  const read = session(app, viewer.user);
  const stats = async () => {
    const response = await read("/api/v1/admin/overview");
    assert.equal(response.status, 200);
    assert.equal(response.body.data.users_count, app.store.users.size);
    return response.body.data;
  };
  assert.ok(!Object.hasOwn(await stats(), "audit_events_count"));
  for (const path of ["/console/audit", "/console/audit?view=operations"]) {
    const list = main(await viewer.read(path));
    assert.match(list.text, /总数待核实.*部分记录无法解析/);
    assert.doesNotMatch(list.text, /· 0 条|暂无操作日志|暂无审计事件|没有匹配记录/);
  }
  app.store.recordAudit({ actor_kind: "ADMIN", action: "KEPT_OPERATION", resource_kind: "job", resource_ref: "kept" });
  const mixed = await overview();
  assert.match(mixed.text, /部分记录无法解析.*KEPT_OPERATION/);
  assert.doesNotMatch(mixed.text, /安全审计记录/);
  assert.ok(!Object.hasOwn(await stats(), "audit_events_count"));

  const saved = app.store.auditEvents;
  try {
    app.store.auditEvents = null;
    const unavailable = await overview();
    assert.match(unavailable.text, /累计占座预约任务.*审计记录读取失败/);
    assert.doesNotMatch(unavailable.text, /安全审计记录|暂无操作记录|KEPT_OPERATION/);
    assert.ok(!Object.hasOwn(await stats(), "audit_events_count"));
    assert.match(main(await viewer.read("/console/audit?view=operations")).text, /读取失败/);
  } finally {
    app.store.auditEvents = saved.slice(1);
  }
  assert.equal((await stats()).audit_events_count, 1);
  assert.match((await overview()).text, /安全审计记录：1 条/);
});

test("H05 J03 从可见学校记录进入操作日志，交错还原仍保留同一次操作的前后值、业务时间和审计编号", async () => {
  const { app, admin, login } = consoleFixture();
  const other = login("audit-second");
  const send = session(app, admin.user);
  const restore = session(app, other.user);
  const home = await admin.read("/console");
  const link = follow(main(home), "操作日志");
  const withoutLink = home.replace(/<a [^>]*>操作日志<\/a>/g, "");
  assert.throws(() => follow(main(withoutLink + '<template><a href="/console/audit">操作日志</a></template>'), "操作日志"));
  const page = (await admin.open("schools")).main;
  const schoolTrail = one(page, "a", "id", "audit-source-school_integration-haut").attrs.href.replaceAll("&amp;", "&");
  one(page, "button", "data-toggle-kill", "haut");
  const reason = one(one(page, "select", "id", "school-change-reason"), "option", "value", "MAINTENANCE").attrs.value;
  app.store.auditEvents.length = 0;
  assert.match(main(await admin.read(link)).text, /暂无操作日志/);

  // 首次操作正在等待缓存失效，第二位管理员此时恢复服务。
  let enter, release;
  const started = new Promise(resolve => { enter = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  let initial = true;
  app.redisBuffer.invalidate = async () => {
    if (initial) { initial = false; enter(); await wait; }
  };
  const pause = send(toggle, { kill_switch: true, reason });
  await started;
  let resumed;
  try {
    resumed = await restore(toggle, { kill_switch: false, reason: "SERVICE_RESTORED" });
  } finally {
    release();
  }
  const paused = await pause;
  assert.equal(paused.status, 200);
  assert.equal(resumed.status, 200);
  assert.equal(paused.body.data.kill_switch, true);
  assert.equal(resumed.body.data.kill_switch, false);
  const audit = await send(endpoint);
  assert.equal(audit.status, 200);
  assert.match(audit.headers["cache-control"], /no-store/);
  const [first, second] = audit.body.data.events;
  assert.deepEqual([first.outcome, second.outcome], ["KILL_SWITCH_ON", "KILL_SWITCH_OFF"]);
  assert.equal(first.detail.business_at, paused.body.data.updated_at);
  assert.equal(second.detail.business_at, resumed.body.data.updated_at);
  assert.equal(first.actor_ref, admin.user.id);
  assert.equal(second.actor_ref, other.user.id);
  const log = main(await admin.read(schoolTrail));
  assert.equal(rows(log).length, 2);
  const target = rows(log).find(node => node.text.includes("KILL_SWITCH_ON"));
  assert.match(target.text, /变更前 开放预约.*变更后 暂停预约/);
  const shown = detail(main(await admin.read(follow(target, "查看脱敏详情"))));
  assert.ok(shown.text.includes(first.id) && shown.text.includes(clock(paused.body.data.updated_at)));
  assert.match(shown.text, /原因 · 学校维护.*变更前 开放预约.*变更后 暂停预约.*当前业务状态 · 预约保护 开放预约/);
  const same = detail(main(await admin.read(follow(shown, "查看同一审计事件"))));
  assert.ok(same.text.includes(first.id));
  assert.equal(follow(same, "返回原业务记录"), "/console/schools");
  assert.ok(detail(main(await admin.read(follow(same, "查看同一操作日志")))).text.includes(first.id));
});

test("H05 审计按北京时间、对象、结果和操作者检索，翻页期间新增不挤动旧页，历史轮换须提示", async () => {
  const { app, admin } = consoleFixture();
  app.store.auditEvents.length = 0;
  function add(i, at = "2026-12-15T16:00:00.000Z") {
    const entry = app.store.recordAudit({ actor_kind: "ADMIN", actor_ref: "audit-member",
      action: "UPDATE_RECORD", resource_kind: "job", resource_ref: "trial-" + i, outcome: "SUCCESS" });
    entry.created_at = at;
    return entry;
  }
  const first = add("earliest");
  for (let i = 1; i <= 40; i++) add(i);
  add("previous", "2026-12-15T15:59:59.999Z");
  add("next", "2026-12-16T16:00:00.000Z");
  for (let i = 0; i < 205; i++) add("outside-" + i, "2026-12-17T16:00:00.000Z");
  const { main: audit } = await admin.open("audit");
  const form = one(audit, "form", "role", "search");
  one(form, "button", "type", "submit");
  const query = new URLSearchParams();
  for (const [key, term] of Object.entries({
    from: "2026-12-16", to: "2026-12-16", action: "UPDATE_RECORD", outcome: "SUCCESS", actor: "audit-member", object: "job:trial-"
  })) query.set(one(form, "input", "name", key).attrs.name, term);
  const url = form.attrs.action + "?" + query;
  const page1 = main(await admin.read(url));
  assert.match(page1.text, /41 条.*第 1 页，共 3 页/);
  assert.match(rows(page1)[0].text, /trial-40.*2026-12-16 00:00:00/);
  add("late");
  const page2 = main(await admin.read(follow(page1, "下一页")));
  assert.match(page2.text, /已有新记录/);
  const page3 = main(await admin.read(follow(page2, "下一页")));
  const objects = [page1, page2, page3].flatMap(p => rows(p).map(row => row.text.match(/job:trial-[\w-]+/)[0]));
  assert.equal(objects.length, 41);
  assert.equal(new Set(objects).size, 41);
  assert.equal(objects.at(-1), "job:trial-earliest");
  assert.match(main(await admin.read(follow(page2, "查看最新记录"))).text, /42 条/);
  assert.match(main(await admin.read(follow(page3, "上一页"))).text, /第 2 页/);
  assert.ok(detail(main(await admin.read(follow(rows(page3)[0], "查看脱敏详情")))).text.includes(first.id));
  assert.match(main(await admin.read(url + "&q=nothing")).text, /没有匹配记录/);
  for (const key of ["actor", "object", "outcome", "action"]) {
    const miss = new URLSearchParams(query);
    miss.set(key, "unmatched");
    assert.match(main(await admin.read(form.attrs.action + "?" + miss)).text, /没有匹配记录/);
  }
  assert.match(main(await admin.read("/console/audit?from=2026-02-30")).text, /日期无效/);
  app.store.auditEvents.shift();
  assert.match(main(await admin.read(follow(page1, "下一页"))).text, /可见记录范围已变化/);
});

test("H05 同一会话撤回财务和审计权限后，主页、详情、检索与现有接口均即时收窄", async () => {
  const { app, login } = consoleFixture();
  const { user } = login("audit-role", "member", ["ADMIN", "SECURITY_AUDITOR", "FINANCE_OPERATOR"]);
  const read = session(app, user);
  app.store.auditEvents.length = 0;
  const evt = app.store.recordAudit({ actor_kind: "ADMIN", actor_ref: user.id, action: "REFUND_ORDER",
    resource_kind: "reservation_order", resource_ref: "ticket-finance" });
  const html = (await read("/console/audit")).rawBody;
  const url = follow(rows(main(html))[0], "查看脱敏详情");
  assert.ok((await read(url)).rawBody.includes(evt.id));
  assert.equal((await read(endpoint)).body.data.events.length, 1);
  app.store.setUserRoles(user.id, ["ADMIN", "SECURITY_AUDITOR"]);
  for (const path of ["/console", "/console/audit", "/console/audit?view=operations", url]) {
    const result = await read(path);
    assert.doesNotMatch(result.rawBody, /REFUND_ORDER|ticket-finance/);
    assert.ok(!result.rawBody.includes(evt.id));
  }
  assert.deepEqual((await read(endpoint)).body.data.events, []);
  app.store.setUserRoles(user.id, ["ADMIN", "FINANCE_OPERATOR"]);
  assert.doesNotMatch((await read("/console")).rawBody, /href="\/console\/audit/);
  for (const path of [url, "/console/audit", "/console/audit?view=operations", endpoint]) {
    const blocked = await read(path);
    assert.equal(blocked.status, 403);
    assert.doesNotMatch(JSON.stringify(blocked), /REFUND_ORDER|ticket-finance/);
  }
});

test("H05 未知字段、核验文字及个人引用不进入正文、链接和接口，区分空结果、部分失败与读取失败", async () => {
  const { app, admin } = consoleFixture();
  const read = session(app, admin.user);
  app.store.auditEvents.length = 0;
  const marker = "隔离验收原文";
  const event = app.store.recordAudit({ actor_kind: "USER", actor_ref: marker, action: "CHECK_BINDING",
    resource_kind: "school_binding", resource_ref: marker, outcome: "DENY",
    detail: { reason: marker, before: { enabled: true, note: marker }, after: { enabled: false, payload: { contact: marker } },
      verification_note: marker, student_no: marker, phone: marker } });
  app.store.auditEvents.push({ action: "INCOMPLETE" });
  const publicResult = await read(endpoint);
  assert.equal(publicResult.body.meta.incomplete, true);
  assert.ok(!JSON.stringify(publicResult.body).includes(marker));
  const page = await admin.open("audit");
  assert.match(page.main.text, /部分记录无法解析/);
  const html = await admin.read(follow(rows(page.main)[0], "查看脱敏详情"));
  assert.ok(!html.includes(marker) && html.includes(event.id));
  assert.match(detail(main(html)).text, /原文已隐藏.*变更前 是.*变更后 否/);
  app.store.auditEvents.length = 0;
  app.store.recordAudit({ action: "SYSTEM_READ", resource_kind: "job", resource_ref: "missing" });
  const legacy = await admin.open("audit");
  assert.match(detail(main(await admin.read(follow(rows(legacy.main)[0], "查看脱敏详情")))).text,
    /未记录前后值.*未找到对应的业务记录/);
  assert.match(main(await admin.read(follow(legacy.main, "操作日志"))).text, /暂无操作日志/);
  const jobs = app.store.reservationJobs;
  try {
    app.store.reservationJobs = { get() { throw new Error(marker); } };
    const unavailable = await admin.read(follow(rows(legacy.main)[0], "查看脱敏详情"));
    assert.match(detail(main(unavailable)).text, /关联业务读取失败/);
    assert.ok(!unavailable.includes(marker));
  } finally {
    app.store.reservationJobs = jobs;
  }
  const saved = app.store.auditEvents;
  try {
    app.store.auditEvents = null;
    const failure = main(await admin.read("/console/audit"));
    assert.match(failure.text, /读取失败/);
    assert.doesNotMatch(failure.text, /暂无审计事件|没有匹配记录/);
  } finally {
    app.store.auditEvents = saved;
  }
});

test("H05 学校开关发布前失败时同步撤回业务变更和本次审计", async t => {
  const { app, admin } = consoleFixture();
  const send = session(app, admin.user);
  const before = structuredClone(app.store.schoolIntegrations.get("haut"));
  const events = structuredClone(app.store.auditEvents);
  assert.equal((await send(toggle, { kill_switch: "false", reason: "ISOLATED_CHECK" })).status, 400);
  t.mock.method(app.store, "flushSnapshotStrictSync", () => {
    throw Object.assign(new Error("模拟发布前失败"), { commitPublished: false });
  });
  assert.ok((await send(toggle, { kill_switch: true, reason: "ISOLATED_CHECK" })).status >= 400);
  assert.deepEqual(app.store.schoolIntegrations.get("haut"), before);
  assert.deepEqual(app.store.auditEvents, events);
});

test("H05 J03 隔离申请、第二人审批、到账和历史查单都能从业务回查操作、审计并返回真实锚点", async () => {
  const { app, admin, login } = consoleFixture();
  const roles = ["ADMIN", "FINANCE_OPERATOR", "SECURITY_AUDITOR"];
  const author = login("audit-finance-first", "member", roles);
  const reviewer = login("audit-finance-second", "member", roles);
  const request = session(app, author.user);
  const review = session(app, reviewer.user);
  const { store } = app;
  const order = id => {
    const row = { id, cloud_user_id: admin.user.id, payment_state: "PAID",
      created_at: "2026-12-01T00:00:00Z", price_micropeach: 15000 };
    recordPaidOrder(store, row);
    return row;
  };
  const paid = order("audit-bill");
  const legacy = order("audit-old");
  const legacyKey = buildRefundEventKey(legacy.id);
  store.financeOperations.set(legacyKey, { kind: "REFUND", order_id: legacy.id, event_key: legacyKey,
    amount_micropeach: legacy.price_micropeach, status: "IN_FLIGHT", legacy_reconcile_required: true });
  const writes = [], probes = [];
  app.financeBridge.adjustBalanceIdempotent = async ({ eventKey }) => {
    writes.push(eventKey);
    return { ok: true, ssoRequestId: "isolated" };
  };
  app.financeBridge.queryOperationResult = async key => {
    probes.push(key);
    return { outcome: "PROVEN_NOT_APPLIED" };
  };
  const marker = "隔离财务备注";
  const created = await request("/api/v1/admin/orders/" + paid.id + "/refund-requests",
    { amount_micropeach: paid.price_micropeach, reason: marker });
  assert.equal(created.status, 202);
  const id = created.body.data.refund_request.id;
  const api = "/api/v1/admin/refund-requests/" + id;
  const page = async url => main(await author.read(url));
  async function trace(kind, key, action, state) {
    const anchor = "audit-source-" + kind + "-" + key;
    const trail = one(await page("/console/orders"), "a", "id", anchor).attrs.href.replaceAll("&amp;", "&");
    const operations = await page(trail);
    assert.match(operations.text, /操作日志/);
    assert.ok(!operations.text.includes(marker));
    const matches = rows(operations).filter(row => row.text.includes(action));
    assert.equal(matches.length, 1, action);
    assert.ok(matches[0].text.includes("FINANCE_OPERATOR") && matches[0].text.includes(kind + ":" + key));
    const opUrl = follow(matches[0], "查看脱敏详情");
    const operation = detail(await page(opUrl));
    const auditUrl = follow(operation, "查看同一审计事件");
    const audit = detail(await page(auditUrl));
    const eventId = new URLSearchParams(opUrl.split("?")[1]).get("event");
    assert.ok(eventId && audit.text.includes(eventId) && operation.text.includes(eventId));
    assert.equal(new URLSearchParams(follow(audit, "查看同一操作日志").split("?")[1]).get("event"), eventId);
    for (const item of [operation, audit]) {
      assert.ok(item.text.includes(action) && item.text.includes("当前业务状态") && item.text.includes(state));
      assert.ok(!item.text.includes(marker));
      const back = all(item, "a", "href").filter(a => a.text === "返回原业务记录");
      assert.equal(back.length, 1);
      const [path, target] = back[0].attrs.href.split("#");
      assert.equal(path, "/console/orders");
      assert.equal(target, anchor);
      assert.equal(one(await page(path), "a", "id", target).attrs.href.replaceAll("&amp;", "&"), trail);
    }
    return opUrl;
  }

  await trace("refund_request", id, "REFUND_REQUEST_CREATED", "PENDING_APPROVAL");
  assert.equal((await review(api + "/approve", {})).status, 200);
  await trace("refund_request", id, "REFUND_REQUEST_APPROVED", "APPROVED");
  assert.deepEqual(writes, []);
  assert.equal((await review(api + "/execute", {})).status, 200);
  const archive = one(await page("/console/orders"), "article", "data-refund-request", id);
  assert.match(archive.text, /已退还/);
  assert.ok(!archive.text.includes(marker));
  assert.equal(all(archive, "button").length, 0);
  await trace("refund_request", id, "REFUND_REQUEST_CREATED", "REFUNDED");
  const oldLink = await trace("refund_request", id, "REFUND_REQUEST_APPROVED", "REFUNDED");
  await trace("reservation_order", paid.id, "REFUND_ORDER", "REFUNDED");
  const reconciliation = await review("/api/v1/admin/orders/" + legacy.id + "/refund-reconcile", {});
  assert.equal(reconciliation.status, 200);
  assert.equal(reconciliation.body.data.reconciled, "NEVER_RECEIVED");
  await trace("reservation_order", legacy.id, "LEGACY_REFUND_RECONCILED", "PAID");
  assert.deepEqual(probes, [legacyKey]);
  assert.deepEqual(writes, [buildRefundEventKey(paid.id)]);

  store.setUserRoles(author.user.id, ["ADMIN", "SECURITY_AUDITOR"]);
  assert.doesNotMatch((await page(oldLink)).text, /REFUND_REQUEST_APPROVED|返回原业务记录/);
  assert.ok(!(await request(endpoint)).body.data.events.some(e => e.actor_kind === "FINANCE_OPERATOR"));
});
