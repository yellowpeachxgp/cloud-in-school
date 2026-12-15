import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderConsoleHtml } from "../apps/console/src/main.mjs";
import { buildRefundEventKey } from "../packages/finance/src/index.mjs";
import { all, recordPaidOrder, consoleFixture, one, visiblePage } from "./helpers/console-page.mjs";

// 运行本站输出的内联脚本。只给真实正文节点接事件，找不到的控件不补造。
// 请求由脚本构造并交给同实例路由，禁用定时刷新，另行从首页进入复查。
async function interact(app, viewer, id) {
  const { html, main } = await viewer.open(id);
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)]
    .find(([, body]) => body.includes("initDisConsoleStage"))?.[1];
  assert.ok(script, "缺少控制台初始化脚本");
  const banner = main.hiddenChildren?.find(node => node.attrs.id === "toast-banner");
  assert.ok(banner, "缺少操作反馈栏");
  banner.style = {};
  for (const node of main.nodes) {
    const options = all(node, "option");
    const selected = options.find(option => "selected" in option.attrs) ?? options[0];
    node.value = node.attrs.value ?? selected?.attrs.value ?? "";
    node.dataset = {};
    node.style = {};
    node.classList = { toggle() {} };
    node.getAttribute = key => node.attrs[key]?.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&") ?? null;
    node.events = {};
    node.addEventListener = (name, fn) => { node.events[name] = fn; };
  }
  const requests = [];
  const document = {
    documentElement: { getAttribute: () => null },
    getElementById: key => key === "toast-banner" ? banner : main.nodes.find(node => node.attrs.id === key) ?? null,
    querySelectorAll(selector) {
      const key = selector.match(/^\[([\w-]+)\]$/)?.[1];
      assert.ok(key, "未覆盖的控制台选择器 " + selector);
      return main.nodes.filter(node => key in node.attrs);
    }
  };
  const context = vm.createContext({
    document, setTimeout() {},
    window: { location: { search: "" }, confirm: () => true, prompt: () => "隔离核对申请" },
    fetch(url, { method, headers, body }) {
      const request = app.inject({ method, url, headers, body: JSON.parse(body) });
      requests.push(request);
      return request.then(res => ({ status: res.status, ok: res.status >= 200 && res.status < 300,
        headers: { get: name => res.headers[name.toLowerCase()] }, json: async () => res.body }));
    }
  });
  vm.runInContext(script, context);
  assert.equal(requests.length, 0, "页面加载不应发起写入");

  async function submit(button, message, status = 200) {
    const before = requests.length;
    banner.style.display = "none";
    banner.textContent = "";
    dispatch(button, "click");
    assert.equal(requests.length, before + 1, "每次操作必须恰好提交一次");
    const response = await requests[before];
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(response.status, status, response.body.code);
    assert.equal(banner.style.display, "block");
    assert.match(banner.textContent, message);
    return response.body.data;
  }
  return { main, submit };
}

function dispatch(node, event) {
  assert.ok(!node.disabled && node.style.display !== "none", "操作入口不可用");
  assert.equal(typeof node.events[event], "function", "控件没有绑定 " + event);
  node.events[event]();
}

function search(main, id, value) {
  const input = one(main, "input", "id", id);
  input.value = value;
  dispatch(input, "input");
}

test("H05 总览只显示计数，普通管理员不能从总览读取账号行或进入支持页", async () => {
  const { app, admin, login } = consoleFixture();
  app.store.auditEvents.length = 0;
  const empty = (await admin.open("overview")).main;
  assert.match(empty.text, /暂无操作记录/);
  const member = login("h05-reader", "member");
  app.store.reservationJobs.set("h05-job", { id: "h05-job", cloud_user_id: member.user.id });
  const { main } = await admin.open("overview");
  function metric(root, label) {
    const tile = all(root, "div", "class", "xp-bento-tile").find(item => item.text.includes(label));
    assert.ok(tile, "缺少指标 " + label);
    return one(tile, "div", "class", "xp-bento-value").text;
  }
  assert.equal(metric(empty, "累计占座预约任务"), "0");
  assert.equal(metric(main, "累计占座预约任务"), "1");
  assert.equal(metric(main, "已接入 XPeach 用户"), "2");
  assert.equal(all(main, "article", "data-user-row").length, 0);
  assert.equal(all(main, "a", "href", "/console/users").length, 0);
  assert.ok(!main.text.includes("@h05-reader") && !main.text.includes(member.user.id.slice(0, 12)));
  assert.match(one(main, "a", "href", "/console/audit").text, /查看全部/);
});

test("H05 jobs 筛选任务并核对同一任务的三段事件和空态", async () => {
  const { app, admin } = consoleFixture();
  const empty = (await admin.open("jobs")).main;
  assert.match(empty.text, /暂无预约任务/);
  assert.match(empty.text, /暂无调度事件/);
  const job = { id: "h05-job", cloud_user_id: admin.user.id, plan_id: "plan-5", booking_local_date: "2026-12-17",
    target_local_time: "09:15:00", state: "FAILED", last_error_code: "H05_STOP" };
  app.store.reservationPlans.set(job.plan_id, { id: job.plan_id, area_name: "合成阅览区" });
  app.store.reservationJobs.set(job.id, job);
  const stages = [["PRECHECK", "预检", "08:45"], ["FINAL_CHECK", "终检", "09:10"], ["FIRE", "点火执行", "09:15"]];
  for (const [kind, , time] of stages) {
    app.store.scheduleEvents.set(kind, { kind, job_id: job.id, due_at: "2026-12-17T" + time + ":00+08:00",
      status: kind === "FIRE" ? "FAILED" : "DONE" });
  }
  const { main } = await interact(app, admin, "jobs");
  const row = one(main, "article", "data-job-row");
  assert.match(row.text, /h05-admin.*合成阅览区.*执行失败.*2026-12-17.*09:15:00.*h05-job.*H05_STOP/);
  const events = all(main, "article", "data-event-row");
  assert.equal(events.length, 3);
  for (const [kind, label, time] of stages) {
    assert.ok(events.some(event => event.text.includes(label) && event.text.includes(job.id) &&
      event.text.includes(time) && event.text.includes(kind === "FIRE" ? "FAILED" : "DONE")), kind);
  }
  for (const value of ["h05-admin", "合成阅览区", "2026-12-17"]) {
    search(main, "jobs-search", "无匹配");
    assert.equal(row.style.display, "none");
    search(main, "jobs-search", value);
    assert.equal(row.style.display, "");
  }
  dispatch(one(main, "button", "data-job-state-filter", "CONFIRMED"), "click");
  assert.equal(row.style.display, "none");
  dispatch(one(main, "button", "data-job-state-filter", "FAILED"), "click");
  assert.equal(row.style.display, "");
});

test("H05 schools、audit-log 从学校开关到同一操作的审计摘要与日志行，再还原开关", async () => {
  const { app, admin } = consoleFixture();
  app.store.schoolIntegrations.clear();
  assert.match((await admin.open("schools")).main.text, /暂无接入学校/);
  const school = { school_id: "h05", display_name: "隔离学校", kill_switch: false, capability_status: "MOCK_ONLY" };
  app.store.schoolIntegrations.set("h05", school);
  app.store.schoolIntegrations.set("other", { ...school, school_id: "other", display_name: "对照学校" });
  const page = await interact(app, admin, "schools");
  const row = one(page.main, "article", "data-school-row", "h05");
  assert.match(row.text, /隔离学校.*运行正常.*暂停预约服务/);
  await page.submit(one(row, "button", "data-toggle-kill", "h05"), /已暂停/);
  assert.equal(school.kill_switch, true);
  const refreshed = visiblePage(await admin.read("/console/schools", 400));
  assert.match(one(refreshed, "article", "data-school-row", "h05").text, /维护暂停中.*恢复预约服务/);
  assert.equal(app.store.schoolIntegrations.get("other").kill_switch, false);

  const dashboard = (await admin.open("overview")).main;
  assert.match(dashboard.text, /TOGGLE_SCHOOL_KILL_SWITCH.*KILL_SWITCH_ON.*school_integration:h05/);
  const auditUrl = one(dashboard, "a", "href", "/console/audit").attrs.href;
  const log = one(visiblePage(await admin.read(auditUrl)), "main");
  const entry = all(log, "article", "data-audit-row").find(event => event.text.includes("TOGGLE_SCHOOL_KILL_SWITCH"));
  assert.ok(entry?.text.includes(admin.user.id));
  assert.match(entry.text, /KILL_SWITCH_ON.*school_integration:h05/);
  const again = await interact(app, admin, "schools");
  const changed = one(again.main, "article", "data-school-row", "h05");
  assert.match(changed.text, /维护暂停中.*恢复预约服务/);
  await again.submit(one(changed, "button", "data-toggle-kill", "h05"), /已恢复/);
  assert.equal(school.kill_switch, false);
  assert.equal(school.capability_status, "MOCK_ONLY");
});

test("H05 audit 审计空态、脱敏详情和按操作者、动作、资源、结果过滤", async () => {
  const { app, admin } = consoleFixture();
  app.store.auditEvents.length = 0;
  assert.match((await admin.open("audit")).main.text, /暂无审计事件/);
  const marker = "不应显示的合成字段";
  app.store.recordAudit({ actor_ref: "h05-actor", action: "H05_READ", resource_kind: "job",
    resource_ref: "h05-target", outcome: "DENY", detail: { authorization: marker } });
  const { main } = await interact(app, admin, "audit");
  const row = one(main, "article", "data-audit-row");
  assert.match(row.text, /H05_READ.*DENY.*h05-actor.*job:h05-target.*\[REDACTED\]/);
  assert.ok(!main.text.includes(marker));
  for (const term of ["h05-actor", "H05_READ", "h05-target", "DENY"]) {
    search(main, "audit-search", "无匹配");
    assert.equal(row.style.display, "none");
    search(main, "audit-search", term);
    assert.equal(row.style.display, "");
  }
});

test("H05 orders、refund-approvals 账单空态、申请、第二人审批和待执行回读，零资金写入", async () => {
  const { app, admin, login } = consoleFixture();
  const reviewer = login("h05-reviewer");
  let writes = 0;
  app.financeBridge.adjustBalanceIdempotent = async () => { writes++; throw new Error("禁止资金写入"); };
  const empty = (await admin.open("orders")).main;
  assert.match(empty.text, /暂无全站 🍑 消费账单记录/);
  assert.match(empty.text, /暂无进行中的退还申请/);
  const order = { id: "h05-bill", cloud_user_id: admin.user.id, payment_state: "PAID", created_at: "2026-12-01T00:00:00Z", price_micropeach: 15300 };
  recordPaidOrder(app.store, order);
  const page = await interact(app, admin, "orders");
  const bill = one(page.main, "article", "data-order-row", order.id);
  assert.match(bill.text, /🍑 1\.53.*已扣费.*h05-bill.*h05-admin/);
  const result = await page.submit(one(bill, "button", "data-refund-order", order.id), /尚未实际退款/, 202);
  const req = result.refund_request;
  assert.equal(req.amount_micropeach, order.price_micropeach);
  assert.equal(req.status, "PENDING_APPROVAL");
  assert.equal(req.created_by, admin.user.id);
  const mine = (await admin.open("orders")).main;
  const pending = one(mine, "article", "data-refund-request", req.id);
  assert.match(pending.text, /退还申请 1\.53 🍑.*待第二管理员审批.*h05-bill.*隔离核对申请.*等待另一管理员审批/);
  assert.equal(all(mine, "button", "data-approve-refund").length, 0);
  assert.equal(all(mine, "button", "data-refund-order").length, 0);
  const review = await interact(app, reviewer, "orders");
  const other = one(review.main, "article", "data-refund-request", req.id);
  await review.submit(one(other, "button", "data-approve-refund", req.id), /已审批，等待执行/);
  assert.equal(app.store.refundRequests.get(req.id).approved_by, reviewer.user.id);
  const approved = one((await admin.open("orders")).main, "article", "data-refund-request", req.id);
  assert.match(approved.text, /已审批 · 待执行/);
  one(approved, "button", "data-execute-refund", req.id);
  assert.equal(order.payment_state, "PAID");
  assert.equal(writes, 0);
});

test("H05 finance-reconcile 账单页查原事件，缺少上游确认时保留人工核对", async () => {
  const { app, admin } = consoleFixture();
  const order = { id: "h05-old", cloud_user_id: admin.user.id, payment_state: "PAID", created_at: "2026-12-01T10:00:00Z", price_micropeach: 16500 };
  const eventKey = buildRefundEventKey(order.id);
  recordPaidOrder(app.store, order);
  app.store.financeOperations.set(eventKey, { kind: "REFUND", order_id: order.id, event_key: eventKey,
    amount_micropeach: order.price_micropeach, status: "IN_FLIGHT", legacy_reconcile_required: true });
  const probes = [];
  app.financeBridge.queryOperationResult = async (key, options) => {
    probes.push([key, options]);
    return { outcome: "UNKNOWN" };
  };
  app.financeBridge.getSiteFinanceMatrix = async () => ({ data: { unsettled_micropeach: 16500 } });
  const page = await interact(app, admin, "orders");
  assert.match(page.main.text, /unsettled_micropeach：\s*16500/);
  const row = one(page.main, "article", "data-legacy-refund", order.id);
  assert.match(row.text, /h05-old.*待人工核对.*IN_FLIGHT/);
  await page.submit(one(row, "button", "data-reconcile-legacy", order.id), /无法确认结果，保持人工核对队列/);
  assert.deepEqual(probes, [[eventKey, { expectedMicropeach: order.price_micropeach, cloudUserId: admin.user.id }]]);
  assert.equal(order.payment_state, "PAID");
  const fresh = (await admin.open("orders")).main;
  assert.match(one(fresh, "article", "data-legacy-refund", order.id).text, /待人工核对/);
  assert.equal(all(fresh, "button", "data-refund-order").length, 0);
  app.financeBridge.queryOperationResult = async () => ({ outcome: "PROVEN_NOT_APPLIED" });
  const retry = await interact(app, admin, "orders");
  await retry.submit(one(retry.main, "button", "data-reconcile-legacy", order.id), /仍需核对退还申请条件，符合条件后再提交双人审批/);
  const reopened = await interact(app, admin, "orders");
  const result = await reopened.submit(one(reopened.main, "button", "data-refund-order", order.id), /尚未实际退款/, 202);
  assert.equal(result.refund_request.status, "PENDING_APPROVAL");
  assert.equal(order.payment_state, "PAID");
});

async function publicContent(app) {
  const response = await app.inject({ url: "/api/v1/campus-content?school_id=haut" });
  assert.equal(response.status, 200);
  return response.body.data;
}

test("H05 content 公告保存、公开读取、隐藏和版本更新，空社团与空频道有提示", async () => {
  const { app, admin } = consoleFixture();
  Object.assign(app.store.campusContent.get("haut"), { clubs: [], channels: [] });
  const initial = await publicContent(app);
  const page = await interact(app, admin, "content");
  assert.match(page.main.text, /暂无学生社团配置/);
  assert.match(page.main.text, /当前校园频道处于置空状态/);
  one(page.main, "input", "id", "cc-bulletin-title").value = "隔离阶段公告";
  one(page.main, "input", "id", "cc-bulletin-content").value = "隔离正文";
  one(page.main, "select", "id", "cc-bulletin-enabled").value = "true";
  const save = one(page.main, "button", "id", "btn-save-bulletin");
  app.setDraining(true);
  await page.submit(save, /服务正在停机维护/, 503);
  app.setDraining(false);
  assert.equal((await publicContent(app)).version, initial.version);
  await page.submit(save, /横幅公告已更新/);
  const saved = await publicContent(app);
  assert.equal(saved.version, initial.version + 1);
  assert.equal(saved.bulletin.title, "隔离阶段公告");
  assert.equal(saved.bulletin.content, "隔离正文");
  assert.equal(saved.bulletin.enabled, true);
  const again = await interact(app, admin, "content");
  assert.equal(one(again.main, "input", "id", "cc-bulletin-title").attrs.value, saved.bulletin.title);
  one(again.main, "select", "id", "cc-bulletin-enabled").value = "false";
  await again.submit(one(again.main, "button", "id", "btn-save-bulletin"), /横幅公告已更新/);
  const hidden = await publicContent(app);
  assert.equal(hidden.version, saved.version + 1);
  assert.equal(hidden.bulletin.enabled, false);
  assert.match((await admin.open("content")).main.text, /当前已隐藏/);
});

for (const [kind, key, field, property, label] of [
  ["club", "clubs", "cc-club-name", "name", "社团"],
  ["comp", "competitions", "cc-comp-title", "title", "竞赛"],
  ["channel", "channels", "cc-ch-title", "title", "频道"]
]) {
  test("H05 content " + label + "从表单新建、公开读取，再从对应卡片隐藏", async () => {
    const { app, admin } = consoleFixture();
    const text = "隔离样例" + label;
    const page = await interact(app, admin, "content");
    one(page.main, "input", "id", field).value = text;
    await page.submit(one(page.main, "button", "id", "btn-save-" + kind), /已保存/);
    const published = await publicContent(app);
    const record = published[key].find(item => item[property] === text);
    assert.ok(record?.id);
    const again = await interact(app, admin, "content");
    const card = all(again.main, "article").find(item => item.text.includes(text));
    assert.ok(card, "新增内容缺少可见卡片");
    one(card, "button", "data-edit-" + kind);
    await again.submit(one(card, "button", "data-toggle-enable-" + kind), /已隐藏/);
    const hidden = await publicContent(app);
    assert.equal(hidden.version, published.version + 1);
    assert.ok(!hidden[key].some(item => item.id === record.id));
    const fresh = (await admin.open("content")).main;
    assert.ok(all(fresh, "article").some(item => item.text.includes(text) && item.text.includes("已隐藏")));
  });
}

test("H05 content 整页脚本在两类草稿之间传递提交回执的版本", async () => {
  const { app, admin } = consoleFixture();
  const page = await interact(app, admin, "content");
  search(page.main, "cc-club-name", "未提交社团");
  search(page.main, "cc-ch-title", "优先提交频道");
  const first = await page.submit(one(page.main, "button", "id", "btn-save-channel"), /草稿已保留/);
  assert.equal(one(page.main, "input", "id", "cc-club-name").value, "未提交社团");
  const second = await page.submit(one(page.main, "button", "id", "btn-save-club"), /社团已保存/);
  assert.equal(second.version, first.version + 1);
  const published = await publicContent(app);
  assert.ok(published.channels.some(row => row.title === "优先提交频道"));
  assert.ok(published.clubs.some(row => row.name === "未提交社团"));
});

test("H05 移动快捷导航的已有后台链接及总览转审计入口", async () => {
  const { admin } = consoleFixture();
  const home = visiblePage(await admin.read("/console"));
  const dock = one(home, "nav", "class", "mobile-glass-dock");
  for (const [href, label] of [["/console", "总览"], ["/console/jobs", "任务"], ["/console/orders", "账单"], ["/console/schools", "学校"]]) {
    assert.equal(one(dock, "a", "href", href).text, label);
  }
  const audit = one(one(home, "main"), "a", "href", "/console/audit");
  one(visiblePage(await admin.read(audit.attrs.href)), "input", "id", "audit-search");
});

// 缺少入口的两项职责在验收表单独跟踪。此处只验证不能用空标签冒充它们。
for (const id of ["plugin-registry", "user-support"]) {
  test("H05 登录页与后台不再生成空职责标记：" + id, async () => {
    const { app, admin } = consoleFixture();
    const login = (await app.inject({ url: "/console" })).rawBody;
    for (const html of [login, await admin.read("/console")]) {
      assert.doesNotMatch(html, /contract-views-marker/);
      assert.ok(!html.includes('id="view-' + id + '"></section>'));
    }
  });
}

test("H05 无账单权限时桌面、移动入口、缓存汇总与退款审计均不展示", () => {
  const ctx = { user: { id: "limited", role: "admin" }, activeNav: "console", canViewFinance: false,
    adminStats: { orders_count: 789012 }, financeMatrix: { internal: "隔离财务汇总" },
    auditEvents: [{ action: "REFUND_ORDER", resource_kind: "reservation_order", resource_ref: "hidden-refund" }],
    allOrders: [{ id: "hidden-order", payment_state: "PAID" }] };
  const home = renderConsoleHtml(ctx);
  assert.doesNotMatch(home, /href="\/console\/orders"|789012|隔离财务汇总|hidden-refund|累计 🍑 结算账单/);
  assert.match(home, /href="\/console\/jobs"/);
  for (const denied of [{ ...ctx, activeNav: "orders" }, { financeDenied: true, nonAdminBlocked: true }]) {
    const html = renderConsoleHtml(denied);
    assert.match(html, /当前账号没有账单查看权限/);
    assert.doesNotMatch(html, /无管理员权限|hidden-order|隔离财务汇总/);
  }
  const allowed = renderConsoleHtml({ ...ctx, canViewFinance: true });
  assert.equal(allowed.match(/href="\/console\/orders"/g)?.length, 2);
  assert.match(allowed, /789012/);
  assert.match(allowed, /隔离财务汇总/);
});

test("H05 从总览进入未核实任务，核对候选与续期且不显示原始学校响应", async () => {
  const { app, admin } = consoleFixture();
  const plan = { id: "check-plan", cloud_user_id: admin.user.id, school_id: "haut" };
  app.store.reservationPlans.set(plan.id, plan);
  const job = { id: "check-job", plan_id: plan.id, cloud_user_id: admin.user.id, school_id: "haut",
    booking_local_date: "2026-12-17", state: "CANCELLED", _stopPersistencePending: true };
  app.store.reservationJobs.set(job.id, job);
  app.store.reservationJobs.set("follow", { ...job, id: "follow", booking_local_date: "2026-12-18",
    state: "ARMED", _stopPersistencePending: false });
  app.store.createReservationAttempt({ job_id: job.id, plan_id: plan.id, cloud_user_id: admin.user.id,
    school_id: "haut", candidate_seat_name: "候选甲", raw_response_msg: "禁止显示的原始响应" });
  const home = (await admin.open("overview")).main;
  const link = one(home, "a", "href", "/console/jobs?scope=unresolved");
  assert.match(link.text, /需要核实的预约 · 1/);
  const page = visiblePage(await admin.read(link.attrs.href, 1));
  const item = one(page, "article", "data-job-row");
  assert.match(item.text, /结果待核实.*候选甲.*2026-12-18.*follow/);
  assert.doesNotMatch(item.text, /禁止显示的原始响应|学校已退座/);
  assert.equal(all(visiblePage(await admin.read("/console/jobs", 1)), "article", "data-job-row").length, 2);
  delete job._stopPersistencePending;
  assert.equal(all(visiblePage(await admin.read(link.attrs.href, 1)), "article", "data-job-row").length, 0);
});

// 模拟正式写入的学校回执结构。发布任务时另存预约号，不能仅靠派生的展示状态认定成功。
function confirmedReceipt(job) {
  return {
    job_id: job.id, school_id: job.school_id, external_booking_id: job.external_booking_id,
    official_status: "CONFIRMED", confirmed_official_status: "CONFIRMED", school_cancellation_state: "NOT_REQUESTED",
    confirmed_booking_evidence: { external_booking_id: job.external_booking_id }
  };
}

test("H05 真实展示状态按学校结果、停止和待核实分组，人工处理优先", async () => {
  const { app, admin } = consoleFixture();
  const insert = (id, state, external, intent = "ACTIVE", cancellation = "NOT_REQUESTED") => {
    const job = { id, cloud_user_id: admin.user.id, school_id: "haut", state, external_execution_state: external,
      user_intent_state: intent, school_cancellation_state: cancellation };
    if (external === "SCHOOL_CONFIRMED") {
      job.external_booking_id = "synthetic-number-" + id;
      app.store.schoolReservations.set(id, confirmedReceipt(job));
    }
    app.store.syncJobDisplayStatus(job);
    app.store.reservationJobs.set(id, job);
    return job.display_status;
  };
  assert.equal(insert("confirmed", "CONFIRMED", "SCHOOL_CONFIRMED"), "SCHOOL_CONFIRMED");
  assert.equal(insert("rejected", "FAILED", "SCHOOL_REJECTED"), "SCHOOL_REJECTED");
  const rejection = app.store.createReservationAttempt({
    job_id: "rejected", cloud_user_id: admin.user.id, school_id: "haut", external_execution_state: "SCHOOL_REJECTED",
    raw_response_code: "1122", completed_at: new Date().toISOString()
  });
  app.store.reservationJobs.get("rejected").latest_attempt_id = rejection.id;
  assert.equal(insert("stopped", "CANCELLED", "NOT_DISPATCHED", "STOP_REQUESTED"), "DELEGATION_STOPPED");
  assert.equal(insert("stopped-booked", "DELEGATION_STOPPED_SCHOOL_CONFIRMED", "SCHOOL_CONFIRMED", "REVOKED"),
    "DELEGATION_STOPPED_SCHOOL_CONFIRMED");
  assert.equal(insert("stopped-unknown", "RESULT_UNKNOWN", "RESULT_UNKNOWN", "STOP_REQUESTED"),
    "DELEGATION_STOPPED_RESULT_UNKNOWN");
  insert("manual", "DELEGATION_STOPPED_SCHOOL_CONFIRMED", "SCHOOL_CONFIRMED", "STOP_REQUESTED", "MANUAL_ACTION_REQUIRED");
  insert("queued", "ARMED", "NOT_DISPATCHED");
  insert("skipped", "SKIPPED_AUTH", "NOT_DISPATCHED");
  const home = (await admin.open("overview")).main;
  const link = one(home, "a", "href", "/console/jobs?scope=unresolved");
  assert.match(link.text, /需要核实的预约 · 2/);
  const review = visiblePage(await admin.read(link.attrs.href));
  assert.deepEqual(all(review, "article", "data-job-row").map(node => node.attrs["data-job-id"]).sort(),
    ["manual", "stopped-unknown"]);
  assert.match(one(review, "article", "data-job-id", "manual").text, /人工处理.*待核实/);
  assert.doesNotMatch(review.text, /学校仍有预约|预约已确认|学校已确认预约|执行失败/);
  const { main } = await interact(app, admin, "jobs");
  for (const [filter, expected] of [
    ["ACTIVE", ["queued"]], ["CONFIRMED", ["confirmed"]], ["FAILED", ["rejected"]],
    ["CANCELLED", ["stopped", "stopped-booked"]], ["REVIEW", ["manual", "stopped-unknown"]], ["SKIPPED", ["skipped"]]
  ]) {
    dispatch(one(main, "button", "data-job-state-filter", filter), "click");
    const visible = all(main, "article", "data-job-row").filter(row => !row.style.display);
    assert.deepEqual(visible.map(row => row.attrs["data-job-id"]).sort(), expected, filter);
  }
  assert.match(one(main, "article", "data-job-id", "stopped-booked").text, /委托已停，学校仍有预约/);
  assert.match(one(main, "article", "data-job-id", "rejected").text, /学校已拒绝/);
});

test("H05 仅由状态迁移写入的拒绝字段不算学校回执", async () => {
  const { app, admin } = consoleFixture();
  const { store, reservationEngine } = app;
  const cases = [
    ["unsent", "NOT_DISPATCHED", "NOT_DISPATCHED", "未派发", "未派发到学校"],
    ["failed", undefined, "FAILED", "执行失败", "执行失败，暂无匹配回执"],
    ["rejected", "SCHOOL_REJECTED", "FAILED", "执行失败", "执行失败，暂无匹配回执"]
  ];
  for (const [id, external] of cases) {
    const plan = { id: "plan-" + id, school_id: "haut", cloud_user_id: admin.user.id };
    store.reservationPlans.set(plan.id, plan);
    const scope = { plan_id: plan.id, school_id: plan.school_id, cloud_user_id: plan.cloud_user_id };
    const job = { ...scope, id, state: "EXECUTING", state_version: 1, booking_local_date: "2026-12-17" };
    store.reservationJobs.set(id, job);
    store.reservationJobs.set("follow-" + id, { ...scope, id: "follow-" + id, state: "ARMED",
      external_execution_state: "NOT_DISPATCHED", booking_local_date: "2026-12-18" });
    const patch = external ? { external_execution_state: external } : {};
    assert.equal(reservationEngine.casJobState(id, 1, "FAILED", patch), true);
    assert.equal(job.state, "FAILED");
    assert.equal(job.external_execution_state, external);
    assert.ok(job.display_status, "通过真实状态迁移生成展示字段");
  }
  const { main } = await interact(app, admin, "jobs");
  for (const [id, , state, label, detail] of cases) {
    const row = one(main, "article", "data-job-id", id);
    const follow = one(main, "article", "data-job-id", "follow-" + id);
    assert.equal(row.attrs["data-job-state"], state);
    assert.equal(row.attrs["data-job-category"], "FAILED");
    assert.ok(row.text.includes(label) && row.text.includes("学校结果 · " + detail));
    assert.equal(follow.attrs["data-job-category"], "ACTIVE");
    assert.ok(follow.text.includes("等待执行") && follow.text.includes(label));
    assert.doesNotMatch(row.text + follow.text, /学校已拒绝/);
  }
  dispatch(one(main, "button", "data-job-state-filter", "FAILED"), "click");
  const visible = all(main, "article", "data-job-row").filter(row => !row.style.display);
  assert.deepEqual(visible.map(row => row.attrs["data-job-id"]).sort(), ["failed", "rejected", "unsent"]);
});

// 只放入执行前必须存在的记录。失败状态、派发记录和展示状态由预约引擎与适配器写入。
function scheduledFixture({ app, admin }) {
  const { store } = app;
  const now = Date.parse("2030-01-02T09:00:00+08:00");
  const account = { school_id: "haut", cloud_user_id: admin.user.id, auth_version: admin.user.auth_version ?? 1 };
  const binding = { ...account, id: "binding", student_no: "synthetic-reader", status: "DELEGATED_ACTIVE", consent_id: "consent" };
  store.schoolBindings.set(binding.id, binding);
  store.consents.set("consent", { ...account, id: "consent", school_binding_id: binding.id });
  const owner = { ...account, school_binding_id: binding.id, student_no: binding.student_no, consent_id: "consent" };
  const plan = { ...owner, id: "fire-plan", enabled: true, generation: 1, remaining_days: 1 };
  store.reservationPlans.set(plan.id, plan);
  const job = {
    ...owner, id: "fire-job", plan_id: plan.id, state: "FINAL_CHECK_OK", state_version: 1, generation: 1,
    booking_local_date: "2030-01-02", fire_at: new Date(now).toISOString(), expires_at: new Date(now + 1800000).toISOString(),
    attempt_count: 0, user_intent_state: "ACTIVE", school_cancellation_state: "NOT_REQUESTED"
  };
  store.reservationJobs.set(job.id, job);
  store.reservationJobs.set("next-day", { ...job, id: "next-day", state: "ARMED", booking_local_date: "2030-01-03" });
  const event = { id: "fire-event", ...account, job_id: job.id, plan_id: plan.id, generation: 1,
    status: "ARMED", kind: "FIRE", due_at: job.fire_at };
  store.scheduleEvents.set(event.id, event);
  store.indexScheduleEvent(event.id, event);
  return { now, job, plan, binding, event };
}

async function checkFailureProjection({ app, admin }, state, label, detail) {
  const home = visiblePage(await admin.read("/console"));
  assert.match(home.text, /需要核实的预约 · 0/);
  const { main } = await interact(app, admin, "jobs");
  const row = one(main, "article", "data-job-id", "fire-job");
  const follow = one(main, "article", "data-job-id", "next-day");
  assert.equal(row.attrs["data-job-state"], state);
  assert.equal(row.attrs["data-job-category"], "FAILED");
  assert.ok(row.text.includes(label) && row.text.includes("学校结果 · " + detail));
  assert.ok(follow.text.includes("fire-job") && follow.text.includes(label));
  if (state !== "SCHOOL_REJECTED") assert.doesNotMatch(main.text, /学校已拒绝|SCHOOL_REJECTED/);
  assert.doesNotMatch(main.text, /synthetic-reader|合成响应原文/);
  dispatch(one(main, "button", "data-job-state-filter", "FAILED"), "click");
  assert.equal(row.style.display, "");
  assert.equal(follow.style.display, "none");
  dispatch(one(main, "button", "data-job-state-filter", "REVIEW"), "click");
  assert.equal(row.style.display, "none");
}

test("H05 缺凭据走真实 FIRE 和适配器，零派发即使写成拒绝仍显示未派发", async t => {
  const fixture = consoleFixture();
  const { app } = fixture;
  const { job, now, event } = scheduledFixture(fixture);
  app.schoolProvider.allowSandboxFallback = false;
  const submit = t.mock.method(app.schoolProvider, "executeMockOrAuthorizedCreate");
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("禁止外联"); });
  await app.reservationEngine.runScheduleEvent(job.id, "FIRE", now);
  assert.equal(submit.mock.callCount(), 1);
  assert.equal((await submit.mock.calls[0].result).writeDispatched, false);
  assert.equal(network.mock.callCount(), 0);
  assert.equal(app.store.attemptsForJob(job.id).length, 0);
  assert.equal(event.status, "FAILED");
  assert.equal(job.last_error_code, "SCHOOL_CREDENTIAL_REQUIRED");
  assert.equal(job.attempt_count, 1);
  await checkFailureProjection(fixture, "NOT_DISPATCHED", "未派发", "未派发到学校");
});

test("H05 普通失败任务保存并重新打开快照后不变成学校拒绝", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cis-h05-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const snapshotPath = path.join(dir, "state.json");
  const before = consoleFixture({ snapshotPath });
  const { job } = scheduledFixture(before);
  assert.equal(before.app.reservationEngine.casJobState(job.id, 1, "FAILED", { last_error_code: "INTERNAL_ERROR" }), true);
  assert.equal(job.external_execution_state, undefined);
  await checkFailureProjection(before, "FAILED", "执行失败", "执行失败，暂无匹配回执");
  before.app.store.flushSnapshotStrictSync();
  const restored = consoleFixture({ snapshotPath });
  const recovered = restored.app.store.reservationJobs.get(job.id);
  assert.notEqual(recovered, job);
  assert.equal(recovered.state, "FAILED");
  assert.equal(recovered.external_execution_state, "SCHOOL_REJECTED");
  assert.equal(restored.app.store.attemptsForJob(job.id).length, 0);
  await checkFailureProjection(restored, "FAILED", "执行失败", "执行失败，暂无匹配回执");
  restored.app.store.flushSnapshotStrictSync();
});

test("H05 只有同一派发的明确学校拒绝才显示拒绝，其他任务的响应无效", async t => {
  const fixture = consoleFixture();
  const { app } = fixture;
  const { job, now } = scheduledFixture(fixture);
  const provider = app.schoolProvider;
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("禁止外联"); });
  const response = t.mock.method(provider, "wslibGetJson", async () => ({ code: 404, msg: "该座位已被预约，合成响应原文" }));
  // 隔离登录与选座，只传合成候选。由正式适配器识别学校响应并调用引擎的写入前后回调。
  t.mock.method(provider, "executeMockOrAuthorizedCreate", async args => {
    const result = await provider.submitCandidateSeatAndVerify({
      cand: { id: "seat-one", seat_name: "合成候选" }, targetDate: job.booking_local_date,
      startFull: "2030-01-02 09:00:00", endFull: "2030-01-02 18:00:00",
      assertLiveWriteAuthorized: args.assertStillAuthorized,
      onBeforeExternalWrite: args.onBeforeExternalWrite, onAfterExternalWrite: args.onAfterExternalWrite
    });
    assert.equal(result.action, "SEAT_OCCUPIED_BY_OTHERS");
    return { outcome: "FAILED", writeDispatched: true, errorCode: "SCHOOL_REJECTED" };
  });
  await app.reservationEngine.runScheduleEvent(job.id, "FIRE", now);
  assert.equal(network.mock.callCount(), 0);
  assert.equal(response.mock.callCount(), 1);
  const attempt = app.store.reservationAttempts.get(job.latest_attempt_id);
  assert.equal(attempt.raw_response_code, "404");
  assert.equal(attempt.external_execution_state, "SCHOOL_REJECTED");
  assert.equal(job.last_error_code, "SCHOOL_REJECTED");
  await checkFailureProjection(fixture, "SCHOOL_REJECTED", "学校已拒绝", "学校已拒绝");
  const raw = attempt.raw_response_code;
  attempt.raw_response_code = "401";
  await checkFailureProjection(fixture, "FAILED", "执行失败", "执行失败，暂无匹配回执");
  attempt.raw_response_code = raw;
  attempt.cloud_user_id = "different-user";
  await checkFailureProjection(fixture, "FAILED", "执行失败", "执行失败，暂无匹配回执");
});

for (const stopped of [false, true]) {
  test("H05 " + (stopped ? "停止后仍有预约" : "预约成功") + "须有同单学校回执，其他日期与总览同步降级", async () => {
    const { app, admin } = consoleFixture();
    const { store, reservationEngine } = app;
    const plan = { id: "receipt-plan", school_id: "haut", cloud_user_id: admin.user.id };
    store.reservationPlans.set(plan.id, plan);
    const scope = { plan_id: plan.id, school_id: plan.school_id, cloud_user_id: plan.cloud_user_id };
    const job = { ...scope, id: "booking", state: "EXECUTING", state_version: 1, booking_local_date: "2026-12-17" };
    store.reservationJobs.set(job.id, job);
    store.reservationJobs.set("follow", { ...scope, id: "follow", state: "ARMED", booking_local_date: "2026-12-18" });
    assert.equal(reservationEngine.casJobState(job.id, 1, "CONFIRMED", {
      external_execution_state: "SCHOOL_CONFIRMED", external_booking_id: "synthetic-number",
      school_cancellation_state: "NOT_REQUESTED", user_intent_state: stopped ? "STOP_REQUESTED" : "ACTIVE"
    }), true);
    const expected = stopped ? "DELEGATION_STOPPED_SCHOOL_CONFIRMED" : "SCHOOL_CONFIRMED";
    const unknown = stopped ? "DELEGATION_STOPPED_RESULT_UNKNOWN" : "RESULT_UNKNOWN";
    const badge = stopped ? /委托已停，学校仍有预约/ : /预约已确认/;
    assert.equal(job.display_status, expected);
    const valid = confirmedReceipt(job);
    store.schoolReservations.set(job.id, valid);
    const ok = visiblePage(await admin.read("/console/jobs"));
    const success = one(ok, "article", "data-job-id", job.id);
    assert.equal(success.attrs["data-job-state"], expected);
    assert.match(success.text, /学校结果 · 学校已确认预约/);
    assert.match(one(ok, "article", "data-job-id", "follow").text, badge);
    assert.doesNotMatch(ok.text, /synthetic-number/);
    assert.match(visiblePage(await admin.read("/console")).text, /需要核实的预约 · 0/);

    for (const [jobPatch, receiptPatch] of [
      [{}, null], [{}, { job_id: "different-job" }], [{}, { school_id: "different-school" }],
      [{}, { cloud_user_id: "different-user" }], [{}, { plan_id: "different-plan" }],
      [{}, { school_binding_id: "different-binding" }], [{}, { external_booking_id: "different-number" }],
      [{ external_booking_id: undefined }, {}], [{}, { external_booking_id: undefined }],
      [{ external_booking_id: " " }, { external_booking_id: " ", confirmed_booking_evidence: null }],
      [{}, { confirmed_booking_evidence: { external_booking_id: "different-number" } }],
      [{}, { official_status: undefined }], [{}, { official_status: "REJECTED" }],
      [{}, { confirmed_official_status: "REJECTED" }], [{ external_execution_state: "NOT_DISPATCHED" }, {}],
      [{ capability: "MOCK_ONLY" }, {}]
    ]) {
      store.reservationJobs.set(job.id, { ...job, ...jobPatch });
      if (receiptPatch) store.schoolReservations.set(job.id, { ...valid, ...receiptPatch });
      else store.schoolReservations.delete(job.id);
      const page = visiblePage(await admin.read("/console/jobs", 1));
      const row = one(page, "article", "data-job-id", job.id);
      assert.equal(row.attrs["data-job-category"], "REVIEW");
      assert.equal(row.attrs["data-job-state"], unknown);
      assert.match(row.text, /待核实.*学校结果.*待核实/);
      assert.match(one(page, "article", "data-job-id", "follow").text, /2026-12-17.*booking.*待核实/);
      assert.doesNotMatch(page.text, /预约已确认|学校仍有预约|学校已确认预约|synthetic-number|different-number/);
    }
    store.reservationJobs.set(job.id, job);
    store.schoolReservations.delete(job.id);
    const dashboard = visiblePage(await admin.read("/console", 1));
    const link = one(dashboard, "a", "href", "/console/jobs?scope=unresolved");
    assert.match(link.text, /需要核实的预约 · 1/);
    const unresolved = visiblePage(await admin.read(link.attrs.href, 1));
    assert.equal(one(unresolved, "article", "data-job-row").attrs["data-job-id"], job.id);
    store.schoolReservations.set(job.id, valid);
    plan.cloud_user_id = "different-user";
    const mismatch = visiblePage(await admin.read("/console/jobs", 1));
    assert.doesNotMatch(mismatch.text, /预约已确认|学校仍有预约|学校已确认预约/);
    assert.match(one(mismatch, "article", "data-job-id", "follow").text, /2026-12-17.*booking.*待核实/);
    assert.equal(job.display_status, expected);
  });
}

test("H05 退座徽标、详情、同计划记录和总览只认同单一致的学校回执", async () => {
  const { app, admin } = consoleFixture();
  const { store } = app;
  const released = "SCHOOL_CANCELLED";
  const job = { id: "released", plan_id: "p", cloud_user_id: admin.user.id, school_id: "haut",
    external_booking_id: "synthetic-number", state: released, external_execution_state: "SCHOOL_CONFIRMED",
    school_cancellation_state: released, user_intent_state: "STOP_REQUESTED" };
  store.syncJobDisplayStatus(job);
  const receipt = { job_id: job.id, school_id: job.school_id, external_booking_id: job.external_booking_id,
    official_status: released, school_cancellation_state: released, confirmed_official_status: "CONFIRMED",
    confirmed_booking_evidence: { external_booking_id: job.external_booking_id } };
  store.reservationPlans.set("p", { id: "p", school_id: job.school_id, cloud_user_id: admin.user.id });
  store.reservationJobs.set("follow", { id: "follow", plan_id: "p", state: "ARMED", school_id: job.school_id,
    cloud_user_id: admin.user.id });
  for (const [jobPatch, receiptPatch] of [
    [{}, null], [{}, { job_id: "unrelated" }], [{}, { school_id: "another" }], [{}, { cloud_user_id: "other" }],
    [{}, { external_booking_id: "wrong" }], [{ external_booking_id: "" }, { external_booking_id: "" }],
    [{}, { confirmed_booking_evidence: { external_booking_id: "wrong" } }],
    [{}, { confirmed_official_status: "REJECTED" }], [{}, { plan_id: "other" }],
    [{}, { official_status: "CONFIRMED" }], [{}, { school_cancellation_state: undefined }],
    [{}, { school_cancellation_state: "CANCEL_RESULT_UNKNOWN" }], [{}, { school_cancellation_state: "MANUAL_ACTION_REQUIRED" }],
    [{ state: "CONFIRMED" }, {}], [{ display_status: "SCHOOL_CONFIRMED" }, {}],
    [{ school_cancellation_state: "MANUAL_ACTION_REQUIRED" }, {}], [{ external_execution_state: "RESULT_UNKNOWN" }, {}],
    [{ _stopPersistencePending: true }, {}], [{ capability: "MOCK_ONLY" }, {}]
  ]) {
    store.reservationJobs.set(job.id, { ...job, ...jobPatch });
    if (receiptPatch) store.schoolReservations.set(job.id, { ...receipt, ...receiptPatch });
    else store.schoolReservations.delete(job.id);
    const dashboard = visiblePage(await admin.read("/console", 1));
    assert.match(one(dashboard, "a", "href", "/console/jobs?scope=unresolved").text, /需要核实的预约 · 1/);
    const page = visiblePage(await admin.read("/console/jobs", 1));
    const row = one(page, "article", "data-job-id", job.id);
    assert.equal(row.attrs["data-job-category"], "REVIEW");
    assert.match(row.text, /待核实.*学校结果.*待核实/);
    for (const item of all(page, "article", "data-job-row")) assert.doesNotMatch(item.text, /学校已退座|synthetic-number/);
  }
  store.reservationJobs.set(job.id, job);
  store.schoolReservations.set(job.id, receipt);
  const { main } = await interact(app, admin, "jobs");
  const row = one(main, "article", "data-job-id", job.id);
  assert.match(row.text, /学校已退座.*学校结果 · 学校已退座/);
  assert.doesNotMatch(row.text, /synthetic-number/);
  dispatch(one(main, "button", "data-job-state-filter", released), "click");
  assert.equal(row.style.display, "");
  assert.equal(one(main, "article", "data-job-id", "follow").style.display, "none");
  assert.equal(all(visiblePage(await admin.read("/console/jobs?scope=unresolved")), "article", "data-job-row").length, 0);
});

for (const outcome of ["SCHOOL_CONFIRMED", "DELEGATION_STOPPED_SCHOOL_CONFIRMED", "SCHOOL_CANCELLED"]) {
  test("H05 " + outcome + " 统一核查计划绑定、学号、原确认落盘和旧版模拟单号", async t => {
    const fixture = consoleFixture();
    const { app, admin } = fixture;
    const { store, schoolProvider } = app;
    const { job, plan, binding, now } = scheduledFixture(fixture);
    const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("禁止外联"); });
    // 走正式适配器的离线分支，取得有确认状态和摘要的模拟回读，不发起结算。
    schoolProvider.allowSandboxFallback = true;
    const created = await schoolProvider.executeMockOrAuthorizedCreate({ job, plan, binding, nowInstant: new Date(now) });
    const simulated = await schoolProvider.verifyBookingAuthoritative({
      job, plan, binding, expectedExternalBookingId: created.externalBookingId
    });
    assert.equal(network.mock.callCount(), 0);
    assert.equal(simulated.verified, true);
    assert.equal(simulated.officialStatus, "CONFIRMED");
    assert.match(simulated.externalBookingId, /^haut_mock_/);
    assert.match(simulated.evidenceSha256, /^[0-9a-f]{64}$/);
    assert.equal(job.capability, undefined);
    const cancelled = outcome === "SCHOOL_CANCELLED";
    const stopped = outcome !== "SCHOOL_CONFIRMED";
    assert.equal(app.reservationEngine.casJobState(job.id, 1, cancelled ? "SCHOOL_CANCELLED" : "CONFIRMED", {
      school_cancellation_state: cancelled ? "SCHOOL_CANCELLED" : "NOT_REQUESTED",
      user_intent_state: stopped ? "STOP_REQUESTED" : "ACTIVE", external_execution_state: "SCHOOL_CONFIRMED",
      external_booking_id: "synthetic-number"
    }), true);
    assert.equal(job.display_status, outcome);
    const receipt = confirmedReceipt(job);
    if (cancelled) Object.assign(receipt, { official_status: "SCHOOL_CANCELLED", school_cancellation_state: "SCHOOL_CANCELLED" });
    store.schoolReservations.set(job.id, receipt);
    const positive = visiblePage(await admin.read("/console/jobs"));
    assert.equal(one(positive, "article", "data-job-id", job.id).attrs["data-job-state"], outcome);
    const evidence = receipt.confirmed_booking_evidence;
    const mockReceipt = {
      ...receipt, external_booking_id: simulated.externalBookingId, evidence_sha256: simulated.evidenceSha256,
      confirmed_official_status: simulated.officialStatus, confirmed_booking_evidence: {
        external_booking_id: simulated.externalBookingId, evidence_sha256: simulated.evidenceSha256
      }
    };
    for (const [jobPatch, receiptPatch] of [
      [{ school_binding_id: "other-binding" }, {}],
      [{ student_no: "other-reader" }, {}],
      [{}, { confirmed_booking_evidence: { ...evidence, _stopPersistencePending: true } }],
      [{}, { confirmed_booking_evidence: { ...evidence, student_no: "other-reader" } }],
      [{ external_booking_id: simulated.externalBookingId }, mockReceipt]
    ]) {
      store.reservationJobs.set(job.id, { ...job, ...jobPatch });
      store.schoolReservations.set(job.id, { ...receipt, ...receiptPatch });
      const dashboard = visiblePage(await admin.read("/console", 1));
      const link = one(dashboard, "a", "href", "/console/jobs?scope=unresolved");
      assert.match(link.text, /需要核实的预约 · 1/);
      const pending = visiblePage(await admin.read(link.attrs.href, 1));
      assert.equal(one(pending, "article", "data-job-row").attrs["data-job-id"], job.id);
      const page = visiblePage(await admin.read("/console/jobs", 1));
      const row = one(page, "article", "data-job-id", job.id);
      assert.equal(row.attrs["data-job-category"], "REVIEW");
      assert.match(row.text, /待核实.*学校结果.*待核实/);
      if (jobPatch.external_booking_id) assert.match(row.text, /模拟环境.*待核实/);
      assert.match(one(page, "article", "data-job-id", "next-day").text, /2030-01-02.*fire-job.*待核实/);
      assert.doesNotMatch(page.text, /预约已确认|学校已确认预约|学校仍有预约|学校已退座|haut_mock_|synthetic-reader|other-reader/);
      assert.ok(!page.text.includes(simulated.evidenceSha256));
    }
    assert.equal(store.reservationOrders.size, 0);
  });
}

test("H05 按用户、日期、计划及状态检索时同步过滤事件、数量、时间和诊断", async () => {
  const { app, admin, login } = consoleFixture();
  const other = login("另一位读者", "member");
  for (const [id, owner, plan, status, diagnostic] of [
    ["early", admin.user.id, "first-plan", "CONFIRMED", "FIRST_CHECK"],
    ["late", other.user.id, "second-plan", "FAILED", "SECOND_CHECK"]
  ]) {
    app.store.reservationPlans.set(plan, { id: plan, timezone_id: id === "early" ? "Asia/Shanghai" : "Asia/Tokyo" });
    const job = { id, plan_id: plan, cloud_user_id: owner, school_id: id === "early" ? "haut" : "alternate", state: status,
      fire_at: "2026-12-16T15:20:00Z", updated_at: "2026-12-16T15:25:00Z" };
    if (status === "CONFIRMED") {
      job.external_booking_id = "synthetic-number-" + id;
      job.external_execution_state = "SCHOOL_CONFIRMED";
      app.store.schoolReservations.set(id, confirmedReceipt(job));
    }
    app.store.syncJobDisplayStatus(job);
    app.store.reservationJobs.set(id, job);
    for (const kind of id === "early" ? ["PRECHECK", "FIRE"] : ["FINAL_CHECK"]) {
      app.store.scheduleEvents.set(id + kind, { job_id: id, plan_id: plan, kind, status: "DONE",
        due_at: "2026-12-16T15:15:00Z", actual_at: "2026-12-16T15:15:07Z", diagnostic_code: diagnostic });
    }
  }
  app.store.scheduleEvents.set("wrong", { job_id: "late", plan_id: "first-plan", diagnostic_code: "FOREIGN" });
  const { main } = await interact(app, admin, "jobs");
  assert.doesNotMatch(main.text, /FOREIGN/);
  function visible(expectedJobs, expectedEvents, diagnostic, time) {
    const rows = all(main, "article", "data-job-row").filter(row => !row.style.display);
    const events = all(main, "article", "data-event-row").filter(row => !row.style.display);
    assert.equal(rows.length, expectedJobs);
    assert.equal(events.length, expectedEvents);
    assert.ok(one(main, "h2", "id", "jobs-count").textContent.startsWith("预约任务 (" + expectedJobs + ")"));
    assert.ok(one(main, "h2", "id", "events-count").textContent.startsWith("调度事件 (" + expectedEvents + ")"));
    if (!diagnostic) return;
    for (const node of [...rows, ...events]) {
      assert.ok(node.text.includes(diagnostic) && node.text.includes(time + ":00") && node.text.includes(time + ":07"));
      assert.ok(!node.text.includes(diagnostic === "FIRST_CHECK" ? "SECOND_CHECK" : "FIRST_CHECK"));
    }
  }
  for (const query of ["另一位读者", other.user.id, "second-plan", "2026-12-17"]) {
    search(main, "jobs-search", query);
    visible(1, 1, "SECOND_CHECK", "2026-12-17 00:15");
    assert.match(one(main, "article", "data-job-id", "late").text, /更新（Asia\/Tokyo）.*2026-12-17 00:25:00/);
  }
  dispatch(one(main, "button", "data-job-state-filter", "CONFIRMED"), "click");
  visible(0, 0);
  search(main, "jobs-search", "");
  visible(1, 2, "FIRST_CHECK", "2026-12-16 23:15");
  dispatch(one(main, "button", "data-job-state-filter", "ALL"), "click");
  visible(2, 3);
});

test("H05 总览按学校当地日期重算并保留下钻条件，统计不可用不能显示为零", async () => {
  const { app, admin } = consoleFixture();
  const { store } = app;
  const plan = { id: "local", timezone_id: "Asia/Tokyo" };
  store.reservationPlans.set(plan.id, plan);
  const job = { id: "match", state: "RESULT_UNKNOWN", plan_id: plan.id, cloud_user_id: admin.user.id,
    school_id: "east", fire_at: "2026-12-16T15:30:00Z" };
  store.reservationJobs.set(job.id, job);
  store.reservationJobs.set("other", { ...job, id: "other", school_id: "west" });
  store.reservationJobs.set("next", { ...job, id: "next", fire_at: "2026-12-17T15:30:00Z" });
  const url = "/console?school=east&date=2026-12-17";
  const dashboard = visiblePage(await admin.read(url));
  const form = one(dashboard, "form", "action", "/console");
  assert.equal(one(form, "input", "name", "date").attrs.value, "2026-12-17");
  assert.equal(one(form, "input", "name", "school").attrs.value, "east");
  assert.match(one(form, "button", "type", "submit").text, /筛选预约/);
  const link = one(dashboard, "a", "href", "/console/jobs?scope=unresolved&amp;school=east&amp;date=2026-12-17");
  assert.match(link.text, /需要核实的预约 · 1/);
  const detailUrl = link.attrs.href.replaceAll("&amp;", "&");
  const list = visiblePage(await admin.read(detailUrl));
  assert.equal(one(list, "article", "data-job-row").attrs["data-job-id"], "match");
  assert.match(one(list, "article", "data-job-row").text, /2026-12-17.*00:30:00/);
  plan.timezone_id = "Asia/Shanghai";
  store.reservationJobs.delete("next");
  assert.match(visiblePage(await admin.read(url, 1)).text, /需要核实的预约 · 0/);
  assert.match(visiblePage(await admin.read(detailUrl, 1)).text, /暂无预约任务/);
  plan.timezone_id = "Invalid/Zone";
  const broken = visiblePage(await admin.read(url, 1));
  assert.match(broken.text, /需要核实的预约 · 未取得统计/);
  assert.doesNotMatch(broken.text, /需要核实的预约 · 0/);
  const unavailable = visiblePage(await admin.read(detailUrl, 1));
  assert.match(unavailable.text, /未取得预约任务和调度事件/);
  assert.doesNotMatch(unavailable.text, /暂无预约任务|暂无调度事件/);
});

test("H05 有效绑定按账号去重，凭据待重确认、过期、待授权、撤销和失效账号不计入", async () => {
  const { app, admin, login } = consoleFixture();
  const { store } = app;
  const member = login("有效绑定用户", "member").user;
  const invalid = login("失效绑定用户", "member").user;
  const binding = { school_id: "haut", cloud_user_id: member.id, status: "DELEGATED_ACTIVE" };
  store.schoolBindings.set("one", { ...binding });
  store.schoolBindings.set("two", { ...binding, school_id: "east" });
  const base = { ...binding, cloud_user_id: invalid.id };
  store.consents.set("withdrawn", { ...base, withdrawn_at: new Date().toISOString() });
  for (const [key, patch] of Object.entries({
    revoked: { status: "REVOKED" }, pending: { status: "PENDING_DELEGATION" },
    ended: { revoked_at: new Date().toISOString() }, expired: { credential_expires_at: new Date(0).toISOString() },
    withdrawn: { consent_id: "withdrawn" }, stale: { auth_version: 99 }, unknown: { cloud_user_id: "removed" }
  })) store.schoolBindings.set(key, { ...base, ...patch });
  assert.match((await admin.open("overview")).main.text, /已绑定学号：1 人/);
  store.schoolBindings.set("valid", { ...base, credential_needs_reconfirmation: true });
  assert.match(visiblePage(await admin.read("/console", 1)).text, /已绑定学号：1 人/);
  assert.match(visiblePage(await admin.read("/console?school=haut", 1)).text, /已绑定学号：1 人/);
  store.schoolBindings.get("valid").credential_needs_reconfirmation = false;
  assert.match(visiblePage(await admin.read("/console", 1)).text, /已绑定学号：2 人/);
  assert.match(visiblePage(await admin.read("/console?school=east", 1)).text, /已绑定学号：1 人/);
  store.schoolBindings.get("two").credential_needs_reconfirmation = true;
  assert.match(visiblePage(await admin.read("/console?school=east", 1)).text, /已绑定学号：0 人/);
  assert.match(visiblePage(await admin.read("/console", 1)).text, /已绑定学号：2 人/);
  invalid.status = "DISABLED";
  assert.match(visiblePage(await admin.read("/console", 1)).text, /已绑定学号：1 人/);
});
