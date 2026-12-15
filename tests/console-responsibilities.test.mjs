import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { renderConsoleHtml } from "../apps/console/src/main.mjs";
import { buildRefundEventKey } from "../packages/finance/src/index.mjs";
import { all, consoleFixture, one, visiblePage } from "./helpers/console-page.mjs";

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
      return request.then(res => ({ ok: res.status < 400, json: async () => res.body }));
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

test("H05 overview、users 局部核对总览计数、接入用户行和最近记录入口", async () => {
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
  const users = all(main, "article", "data-user-row");
  assert.equal(users.length, 2);
  assert.ok(users.some(row => row.text.includes("@h05-reader") && row.text.includes("ACTIVE") &&
    row.text.includes(member.user.id.slice(0, 12))));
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
  const order = { id: "h05-bill", cloud_user_id: admin.user.id, payment_state: "PAID", price_micropeach: 15300 };
  app.store.reservationOrders.set(order.id, order);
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
  const order = { id: "h05-old", cloud_user_id: admin.user.id, payment_state: "PAID", price_micropeach: 16500 };
  const eventKey = buildRefundEventKey(order.id);
  app.store.reservationOrders.set(order.id, order);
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
