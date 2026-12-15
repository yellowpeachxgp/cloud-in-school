import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";
import { renderConsoleHtml } from "../apps/console/src/main.mjs";
import { DeterministicMockSchoolBackend } from "../apps/mock-school/src/main.mjs";
import { SnapshotFs } from "./helpers/snapshot-fs.mjs";

const nowMs = Date.parse("2026-12-15T10:00:00+08:00");
const price = 15_001;
const quoteUrl = "/api/v1/reservation-quote";
const plansUrl = "/api/v1/reservation-plans";
const ruleUrl = "/api/v1/schools/haut/booking-rules";
const rules = { school_id: "haut", time_zone: "Asia/Shanghai", rule_version: "test",
  window_start: "09:13:15", window_end_exclusive: "16:44:32" };
const user = { id: "test-user" };
const initialBinding = { id: "binding", status: "ACTIVE", school_id: "haut", student_no: "20990001" };
const common = { user, activeNav: "reservations", pricingMicropeach: price, userBindings: [initialBinding] };
const settle = () => new Promise(resolve => setImmediate(resolve));

// 运行页面完整内联脚本，通过真实按钮和请求封装验证行为。所有外部传输均替换为隔离响应。
function receiptStorage() {
  const entries = new Map();
  return { entries, getItem(key) { return entries.get(key) ?? null; },
    setItem(key, value) { entries.set(key, value); }, removeItem(key) { entries.delete(key); } };
}

function workbench({ storage = receiptStorage(), context = common, now = nowMs, intercept, inject, confirm = () => true } = {}) {
  const html = renderConsoleHtml(context);
  const nodes = new Map();
  for (const [, id] of html.matchAll(/\bid="([\w-]+)"/g)) {
    nodes.set(id, { value: "", style: {}, dataset: {}, events: {}, disabled: false,
      classList: { add() {}, remove() {}, toggle() {} }, querySelectorAll() { return []; },
      addEventListener(type, fn) { this.events[type] = fn; } });
  }
  const get = id => nodes.get(id) || null;
  const [, shown, account] = html.match(/id="plan-quote" data-price-micropeach="([^"]*)" data-user-id="([^"]+)"/);
  const [, receiptScope, bindingVersion] = html.match(/data-receipt-scope="([^"]*)" data-binding-version="([^"]*)"/);
  get("plan-quote").dataset = { priceMicropeach: shown, userId: account, receiptScope, bindingVersion };
  const bindingId = html.match(/id="btn-revoke-binding" data-binding-id="([^"]*)"/)?.[1];
  if (bindingId) get("btn-revoke-binding").getAttribute = key => key === "data-binding-id" ? bindingId : null;
  const student = get("bind-student-no");
  student.defaultValue = student.value = html.match(/id="bind-student-no"[^>]* value="([^"]*)"/)[1];
  get("bind-school").value = "haut";
  get("plan-area").value = "五层中区";
  get("plan-repeat-days").value = "3";
  get("plan-slot").value = "08:00-22:00";
  const calls = [];
  const responses = {
    [ruleUrl]: rules,
    [quoteUrl]: { quote_id: "q_test", cloud_user_id: account, amount_micropeach: price,
      unit: "PER_CONFIRMED_RESERVATION", price_version: "test", expires_at: new Date(now + 600000).toISOString() },
    "/api/v1/me/wallet": { cloud_user_id: account, source: "xpeach-sso-live", micropeach_balance: price },
    "/api/v1/me/orders": { orders: [] },
    "/api/v1/school-bindings": { bindings: [{ ...initialBinding }] },
    "/api/v1/me/consents": { consents: [{ id: "consent", school_id: "haut" }] },
    [plansUrl]: { job_id: "job", plan_id: "plan" }
  };
  async function fetch(url, options) {
    const request = { url, method: options.method, headers: options.headers, body: options.body && JSON.parse(options.body) };
    calls.push(request);
    if (url.includes("/live-regions?")) return Response.json({ data: { regions: [] } });
    const override = await intercept?.(request, responses);
    if (override) return override;
    if (inject) {
      const result = await inject(request);
      return Response.json(result.body, { status: result.status });
    }
    if (url === plansUrl && request.method === "GET") return Response.json({ data: { plans: [] } });
    if (!(url in responses)) throw new Error("未配置隔离回执 " + url);
    return Response.json({ ok: true, data: responses[url] });
  }
  const window = { location: { search: "" }, confirm, localStorage: storage };
  const actions = [];
  const stops = [];
  for (const [, attrs] of html.matchAll(/<button\b([^>]*\bdata-(?:(?:cancel-seat|verify-seat|execute-now|cancel)-job|stop-plan)="[^"]+"[^>]*)>/g)) {
    const attributes = Object.fromEntries([...attrs.matchAll(/(data-[\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
    const group = attributes["data-cancel-job"] || attributes["data-stop-plan"] ? stops : actions;
    group.push({ events: {}, dataset: {}, disabled: false, getAttribute: key => attributes[key] ?? null,
      setAttribute(key, value) { attributes[key] = value; }, removeAttribute(key) { delete attributes[key]; },
      addEventListener(type, fn) { this.events[type] = fn; } });
  }
  const document = { getElementById: get, documentElement: { getAttribute() { return ""; } },
    querySelectorAll(selector) {
      return [...actions, ...stops].filter(node => node.getAttribute(selector.slice(1, -1)) !== null);
    } };
  const script = html.slice(html.lastIndexOf("<script>") + "<script>".length, html.lastIndexOf("</script>"));
  vm.runInNewContext(script, { document, window, fetch, setTimeout() {}, Date: class extends Date { static now() { return now; } } });
  const click = (id = "btn-create-plan") => get(id).events.click();
  function select(date = "2026-12-15", time = "10:23:17") {
    get("plan-date").value = date;
    get("plan-time").value = time;
  }
  return { html, get, click, select, calls, actions, stops, feedback: () => get("plan-feedback").textContent };
}

async function reservationFixture(t, readClock = () => nowMs, storeOptions) {
  t.mock.method(Date, "now", readClock);
  t.mock.method(globalThis, "fetch", async () => { throw new Error("隔离测试禁止外部网络"); });
  const app = createCampusCloudApp({ requireAdminAccess: false, storeOptions,
    schoolProviderOptions: { mockBackend: new DeterministicMockSchoolBackend(), clockNow: readClock },
    financeBridgeOptions: { realDebitsEnabled: false, allowSandboxFallback: true } });
  app.schoolProvider.prewarmJobTargetSeats = async () => null;
  app.store.pricingMicropeach = price;
  const member = app.store.findOrCreateCloudUser({ issuer: "https://test.invalid", subject: "test_web_reservation" });
  app.financeBridge.setSandboxBalance(member.id, price);
  const session = app.identity.issueDeviceSession(member, "隔离设备", null, 1, readClock());
  const headers = { authorization: `Bearer ${session.access_token}` };
  const inject = request => app.inject({ ...request, headers: { ...request.headers, ...headers }, nowMs: readClock() });
  const post = (url, body) => inject({ method: "POST", url, body });
  const consent = await post("/api/v1/me/consents", { school_id: "haut" });
  const consentId = consent.body.data.id;
  const binding = await post("/api/v1/school-bindings", { school_id: "haut", student_no: "20990001", consent_id: consentId });
  const complete = await post(`/api/v1/school-bindings/${binding.body.data.id}/complete`, {
    consent_id: consentId, delegated_secret: randomUUID() });
  assert.equal(complete.status, 200);
  const context = { ...common, user: member, userBindings: app.store.recordsForUser("schoolBindings", member.id) };
  return { app, member, inject, context };
}

test("C01 C02 C09 网页按非默认报价和恰足余额只建一单，重放复用回执，学校确认后仅一笔应付", async t => {
  let clock = nowMs;
  const { app, member, inject, context } = await reservationFixture(t, () => clock);
  const storage = receiptStorage();
  const w = workbench({ context, inject, storage });
  assert.match(w.html, /当前报价 1\.5001 🍑/);
  w.select("2026-12-15", "11:23:17");
  await Promise.all([w.click(), w.click("btn-fire-now"), w.click()]);
  assert.match(w.feedback(), /计划已创建/);
  assert.doesNotMatch(w.feedback(), /已同步|已扣费|已续期/);
  assert.deepEqual(w.calls.filter(r => r.method === "POST").map(r => r.url), [plansUrl]);
  const request = w.calls.find(r => r.url === plansUrl);
  assert.equal(request.body.expected_price_micropeach, price);
  assert.equal(request.body.target_local_time, "11:23:17");
  assert.equal(request.body.time_zone, rules.time_zone);
  assert.ok(request.headers["Idempotency-Key"]);
  const replay = await inject(request);
  assert.equal(replay.body.code, "REQUEST_DUPLICATE");
  const { job_id: jobId, plan_id: planId } = replay.body.data;
  const plan = app.store.reservationPlans.get(planId);
  assert.equal(plan.acceptance_source, "SERVER_QUOTE");
  assert.equal(plan.accepted_quote_id, request.body.quote_id);
  assert.equal(plan.accepted_price_micropeach, price);
  assert.equal(app.store.reservationPlans.size, 1);
  assert.equal(app.store.reservationJobs.size, 1);
  assert.equal(app.store.reservationOrders.size, 0);
  assert.equal(storage.entries.size, 0);
  const target = Date.parse("2026-12-15T11:23:17+08:00");
  await settle();
  clock = target - 1800000;
  await app.reservationEngine.runScheduleEvent(jobId, "PRECHECK", clock);
  clock = target - 300000;
  await app.reservationEngine.runScheduleEvent(jobId, "FINAL_CHECK", clock);
  app.financeBridge.setSandboxBalance(member.id, 0);
  app.store.pricingMicropeach = 30000;
  clock = target + 4200;
  const fired = await app.reservationEngine.runScheduleEvent(jobId, "FIRE", clock);
  assert.equal(fired.job.state, "CONFIRMED");
  assert.equal(fired.order.payment_state, "PAYMENT_DUE");
  assert.equal(fired.order.price_micropeach, price);
  await app.reservationEngine.runScheduleEvent(jobId, "FIRE", clock + 1000);
  assert.equal(app.store.reservationOrders.size, 1);
  const refresh = () => renderConsoleHtml({ user: member, pricingMicropeach: app.store.pricingMicropeach,
    userPlans: [plan], userJobs: [fired.job], userOrders: [...app.store.reservationOrders.values()] });
  assert.match(refresh(), /账单 · 欠费待补扣 1\.5001 🍑/);
  assert.match(refresh(), /延迟 4\.2 秒/);
  app.financeBridge.setSandboxBalance(member.id, price);
  await app.financeService.executeDebitForOrder(fired.order.id, clock + 2000);
  assert.equal(fired.job.billing_state, "PAYMENT_DUE", "补扣后任务仍保留先前状态");
  assert.match(refresh(), /账单 · 已结清 1\.5001 🍑/);
  assert.doesNotMatch(refresh().split("<script src=")[0], /欠费待补扣|欠费，后续续期已停止/);
  assert.match(refresh(), /后续续期已停止/);
  assert.equal(app.store.reservationOrders.size, 1);
  assert.equal(app.financeBridge.getSandboxBalance(member.id), 0);
});

test("C01 低于默认价格时余额刚好可建单，少一微桃或余额查询失败均不建单", async () => {
  for (const balance of [4999, 4998, null]) {
    const w = workbench({ context: { ...common, pricingMicropeach: 4999 },
      intercept({ url }, data) {
        data[quoteUrl].amount_micropeach = 4999;
        if (url === "/api/v1/me/wallet") {
          if (balance == null) throw new Error("余额查询失败");
          data[url].micropeach_balance = balance;
        }
      } });
    w.select();
    await w.click();
    const sent = w.calls.filter(r => r.method === "POST");
    if (balance === 4999) {
      assert.equal(sent.length, 1);
      assert.equal(sent[0].body.expected_price_micropeach, 4999);
    } else {
      assert.equal(sent.length, 0);
      assert.match(w.feedback(), /余额/);
    }
  }
});

test("C01 调价、过期、服务端调价冲突及提交未知都停止，重复点击不产生第二笔请求", async () => {
  for (const situation of ["调价", "过期", "冲突", "未知", "断网", "缺回执"]) {
    const w = workbench({ intercept({ url }, data) {
      if (url === quoteUrl && situation === "调价") data[url].amount_micropeach++;
      if (url === quoteUrl && situation === "过期") data[url].expires_at = new Date(nowMs).toISOString();
      if (url !== plansUrl) return;
      if (situation === "冲突") return Response.json({ ok: false, code: "CONFLICT",
        error: { message: "需要重新确认", detail: { current_price_micropeach: 16000 } } }, { status: 409 });
      if (situation === "未知") return Response.json({ ok: false, code: "STORAGE_COMMIT_UNKNOWN" }, { status: 503 });
      if (situation === "断网") throw new Error("断网");
      if (situation === "缺回执") return Response.json({ ok: true, data: {} });
    } });
    w.select();
    await w.click("btn-fire-now");
    await w.click();
    assert.equal(w.calls.filter(r => r.method === "POST").length, ["调价", "过期"].includes(situation) ? 0 : 1, situation);
    assert.equal(w.get("btn-refresh-plan").hidden, false);
    assert.equal(w.get("btn-create-plan").disabled, true);
    assert.match(w.feedback(), ["调价", "过期", "冲突"].includes(situation) ? /刷新报价并重新确认/ : /建单结果待核实/);
  }
});

test("C02 学校结果、账单、续期和设备拉取分别展示，立即执行与刷新后均不虚报完成", async () => {
  for (const [payment, expected] of [
    ["DEBIT_PENDING", "待扣费"], ["PAYMENT_DUE", "欠费待补扣"], ["PAID", "已结清"],
    ["REFUNDED", "已退还"], [null, "暂无结算回执"]
  ]) {
    const job = { id: "job", plan_id: "plan", state: "CONFIRMED", repeat_days: 3, billing_state: "PAID",
      booking_local_date: "2026-12-15", target_local_time: "10:23:17", attempt_started_at: "2026-12-15T02:23:22Z" };
    const order = payment ? { id: "order", job_id: job.id, payment_state: payment, price_micropeach: 12345,
        refund_amount_micropeach: payment === "REFUNDED" ? 5001 : null } : null;
    if (payment === "PAID") job.next_job_id = "next";
    const w = workbench({ intercept({ url }) {
      if (url.endsWith("/execute-now")) return Response.json({ data: { job, order, next_job_id: job.next_job_id } });
    } });
    w.select();
    await w.click("btn-fire-now");
    const refreshed = renderConsoleHtml({ ...common, userJobs: [job], userOrders: order ? [order] : [
      { id: "other", job_id: "other", payment_state: "PAID", price_micropeach: price }
    ] });
    const records = refreshed.slice(refreshed.indexOf('id="jobs-tbody"'), refreshed.indexOf('id="section-user-orders"'));
    for (const output of [w.feedback(), records]) {
      assert.match(output, /学校已确认预约/);
      assert.ok(output.includes("账单 · " + expected), payment);
      if (payment) assert.ok(output.includes("1.2345 🍑"));
      if (payment === "REFUNDED") assert.ok(output.includes("已退还 0.5001 🍑（部分退还），原价 1.2345 🍑"));
      assert.match(output, /延迟 5 秒/);
      assert.equal(output.includes("已生成下一次任务"), payment === "PAID");
      assert.doesNotMatch(output, /已从|已同步|1\.5001 🍑/);
      if (payment !== "PAID") assert.doesNotMatch(output, /已结清/);
    }
    assert.match(w.feedback(), /设备最后拉取时间暂无回执/);
    assert.match(refreshed, /手机离线时，记录可能滞后/);
  }
});

test("C09 学校窗口按秒生效，空值、过去、结束边界、跨日立即执行和不支持的时区均拒绝", async () => {
  const w = workbench();
  await settle();
  assert.equal(w.get("plan-time").min, "09:13:15");
  assert.equal(w.get("plan-time").max, "16:44:31");
  assert.match(w.get("plan-window").textContent, /北京时间.*不含结束时刻/);
  assert.doesNotMatch(w.html + renderConsoleHtml(), /07:00|零延迟|毫秒级准点|已同步至日在校园|<select [^>]*id="plan-time"/);
  for (const [day, time, error, button] of [
    ["", "11:20", /补选/], ["2026-12-15", "", /补选/], ["2026-12-14", "10:23", /已过/],
    ["2026-12-15", "09:59", /已过/], ["2026-12-16", "09:13:14", /窗口/],
    ["2026-12-16", "16:44:32", /窗口/], ["2026-12-16", "11:23", /今天/, "btn-fire-now"]
  ]) {
    w.select(day, time);
    await w.click(button);
    assert.match(w.feedback(), error);
  }
  assert.equal(w.calls.filter(r => r.method === "POST").length, 0);
  for (const rule of [null, { ...rules, time_zone: "UTC" }, { ...rules, window_start: "" }]) {
    const invalid = workbench({ intercept({ url }) {
      if (url === ruleUrl) return Response.json({ data: rule });
    } });
    invalid.select();
    await invalid.click();
    assert.match(invalid.feedback(), /无法确认学校开放窗口/);
    assert.equal(invalid.calls.some(r => r.method === "POST"), false);
  }
});

test("C09 北京时间跨年后按本地日期选明天，窗口起点可选，分钟输入补秒", async () => {
  for (const [input, expected] of [["09:13:15", "09:13:15"], ["11:17", "11:17:00"], ["16:44:31", "16:44:31"]]) {
    const w = workbench({ now: Date.parse("2026-12-31T16:01:00Z") });
    assert.equal(w.get("plan-date").min, "2027-01-01");
    await w.click("btn-date-tomorrow");
    await settle();
    assert.equal(w.get("plan-date").value, "2027-01-02");
    w.get("plan-time").value = input;
    await w.click();
    const sent = w.calls.find(r => r.url === plansUrl);
    assert.equal(sent.body.target_local_date, "2027-01-02");
    assert.equal(sent.body.target_local_time, expected);
  }
});

test("C09 报价返回前用户修改时刻，不能以旧选择下单", async () => {
  const w = workbench({ intercept({ url }) {
    if (url === quoteUrl) w.get("plan-time").value = "13:23";
  } });
  w.select();
  await w.click();
  assert.match(w.feedback(), /预约选项发生变化/);
  assert.equal(w.calls.some(r => r.method === "POST"), false);
});

test("C01 余额来源优先于快照时间，缓存、未知和未初始化余额不能放行或误判余额不足", async () => {
  for (const [source, amount, label] of [
    ["xpeach-sso-cached", 90000, /缓存余额.*可能已过期/],
    ["xpeach-sso-cached", 0, /缓存余额.*可能已过期/],
    ["xpeach-sso-uninitialized", 0, /余额尚未初始化/],
    ["other", price, /余额待核实/],
    [undefined, price, /余额待核实/]
  ]) {
    const wallet = { cloud_user_id: user.id, source, micropeach_balance: amount, fetched_at: new Date(nowMs).toISOString() };
    const w = workbench({ context: { ...common, wallet }, intercept({ url }) {
      if (url === "/api/v1/me/wallet") return Response.json({ data: wallet });
    } });
    assert.match(w.html.split("<script src=")[0], label);
    await w.click("btn-sync-wallet");
    assert.match(w.get("wallet-balance-text").textContent, label);
    assert.match(w.get("toast-banner").className, /danger/);
    w.select();
    await w.click("btn-fire-now");
    assert.match(w.feedback(), /无法核实可用余额/);
    assert.doesNotMatch(w.feedback(), /余额不足/);
    assert.equal(w.calls.some(r => r.method === "POST"), false);
  }
});

test("C01 余额必须属于报价账号，重新取得本账号有效余额才允许提交", async () => {
  let account = "other";
  const w = workbench({ intercept({ url }, responses) {
    if (url === "/api/v1/me/wallet") responses[url].cloud_user_id = account;
  } });
  w.select();
  await w.click();
  assert.equal(w.calls.some(r => r.method === "POST"), false);
  assert.equal(w.get("wallet-balance-text").textContent, "余额待核实");
  account = user.id;
  await w.click("btn-sync-wallet");
  assert.equal(w.get("wallet-balance-text").textContent, "🍑 1.5001");
  await w.click();
  assert.match(w.feedback(), /计划已创建/);
  assert.equal(w.calls.filter(r => r.method === "POST").length, 1);
});

test("C02 旧任务立即执行缺少订单和计划时，分别回查同一任务的账单和所属计划", async () => {
  const job = { id: "job", plan_id: "plan", state: "ARMED", repeat_days: 3, booking_local_date: "2026-12-15" };
  for (const [payment, displayed] of [["PAID", "已结清"], ["REFUNDED", "已退还"], ["PAYMENT_DUE", "欠费待补扣"]]) {
    const w = workbench({ context: { ...common, userJobs: [job] }, intercept({ url, method }) {
      if (url.endsWith("/execute-now")) return Response.json({ data: {
        job: { ...job, state: "CONFIRMED", billing_state: "PAYMENT_DUE", next_job_id: "old-next" }
      } });
      if (url === "/api/v1/me/orders") return Response.json({ data: { orders: [
        { id: "other", job_id: "elsewhere", payment_state: "PAYMENT_DUE", price_micropeach: price },
        { id: "order", job_id: job.id, payment_state: payment, price_micropeach: 12345,
        refund_amount_micropeach: payment === "REFUNDED" ? 5001 : null }
      ] } });
      if (url === plansUrl && method === "GET") return Response.json({ data: { plans: [
        { id: "other", enabled: true }, { id: job.plan_id, enabled: false }
      ] } });
    } });
    assert.equal(w.actions.length, 1);
    await w.actions[0].events.click();
    assert.ok(w.feedback().includes("账单 · " + displayed + (payment === "REFUNDED" ? " 0.5001 🍑" : " 1.2345 🍑")));
    assert.match(w.feedback(), /后续续期已停止/);
    assert.doesNotMatch(w.feedback(), /已生成下一次任务|1\.5001 🍑/);
    if (payment !== "PAYMENT_DUE") assert.doesNotMatch(w.feedback(), /欠费/);
    assert.deepEqual(w.calls.filter(r => r.method === "POST").map(r => r.url), ["/api/v1/reservation-jobs/job/execute-now"]);
  }
});

test("C02 立即执行没有对应回执时保留学校结果，不从任务快照推断欠费、扣款或停止续期", async () => {
  for (const billing of ["PAYMENT_DUE", "DEBIT_PENDING", "PAID", "REFUNDED", "NOT_REQUIRED"]) {
    const job = { id: "job", plan_id: "plan", state: "CONFIRMED", billing_state: billing, repeat_days: 3 };
    const w = workbench({ intercept({ url, method }) {
      if (url.endsWith("/execute-now")) return Response.json({ data: { job } });
      if (url === "/api/v1/me/orders") return Response.json({ data: { orders: [
        { id: "elsewhere", job_id: "other", payment_state: "PAID" }
      ] } });
      if (url === plansUrl && method === "GET") throw new Error("计划读取失败");
    } });
    w.select();
    await w.click("btn-fire-now");
    const refreshed = renderConsoleHtml({ ...common, userJobs: [job] }).split("<script src=")[0];
    for (const output of [w.feedback(), refreshed]) {
      assert.match(output, /学校已确认预约/);
      assert.match(output, /暂无结算回执/);
      assert.match(output, /下一次任务待核实/);
      assert.doesNotMatch(output, /已结清|已退还|待扣费|无需扣费|欠费|续期已停止|已生成下一次任务/);
    }
  }
});

test("C02 欠费回执与停续期回执独立，计划缺失时不虚报已停止", async () => {
  const w = workbench({ intercept({ url }) {
    if (url.endsWith("/execute-now")) return Response.json({ data: {
      job: { id: "job", plan_id: "plan", state: "CONFIRMED", billing_state: "PAID", repeat_days: 3 },
      order: { id: "order", job_id: "job", payment_state: "PAYMENT_DUE", price_micropeach: price },
      plan: { id: "other", enabled: false }
    } });
  } });
  w.select();
  await w.click("btn-fire-now");
  assert.match(w.feedback(), /欠费待补扣 1\.5001 🍑/);
  assert.match(w.feedback(), /计划状态待核实/);
  assert.doesNotMatch(w.feedback(), /已结清|续期已停止/);
});

test("C02 退座读取嵌套回执，人工处理、待核实与学校确认退座分开，重复点击不重发", async () => {
  const job = { id: "job", state: "CONFIRMED", external_booking_id: "school-ref" };
  for (const [state, outcome, label, message] of [
    ["DELEGATION_STOPPED_SCHOOL_CONFIRMED", "MANUAL_ACTION_REQUIRED", "退座需人工处理", "请持预约号在学校端自行处理"],
    ["CANCEL_RESULT_UNKNOWN", "CANCEL_RESULT_UNKNOWN", "退座结果待核实", "学校已退座，座位已释放"],
    ["SCHOOL_CANCELLED", "SCHOOL_CANCELLED", "学校已退座", "该预约号已经核实释放"]
  ]) {
    const updated = { ...job, state, school_cancellation_state: outcome };
    const w = workbench({ context: { ...common, userJobs: [job] }, intercept({ url }) {
      if (url.endsWith("/evidence")) return Response.json({ data: { job_id: job.id, state: job.state } });
      if (url.endsWith("/cancel-seat")) return Response.json({ data: { job: updated, message: "过时消息",
        live_cancel: { cancelled: state === "SCHOOL_CANCELLED", school_cancellation_state: outcome, message } } });
    } });
    const button = w.actions[0];
    await Promise.all([button.events.click(), button.events.click()]);
    assert.equal(w.calls.filter(r => r.url.endsWith("/cancel-seat")).length, 1);
    assert.equal(button.textContent, state === "CANCEL_RESULT_UNKNOWN" ? "只读核实退座结果" : label);
    if (state === "CANCEL_RESULT_UNKNOWN") {
      assert.match(w.feedback(), /退座结果待核实.*核对原预约/);
      assert.doesNotMatch(w.feedback(), /已退座|已释放/);
    } else {
      assert.ok(w.feedback().includes(message));
    }
    assert.doesNotMatch(w.feedback(), /过时消息/);
    const records = renderConsoleHtml({ ...common, userJobs: [updated] }).split("<script src=")[0];
    assert.ok(records.includes(label));
    if (outcome === "MANUAL_ACTION_REQUIRED") {
      assert.match(records, /学校已确认预约.*退座需人工处理/);
      assert.doesNotMatch(records, /学校已退座|data-cancel-seat-job=/);
    }
    assert.equal(w.get("toast-banner").className.includes("danger"), state !== "SCHOOL_CANCELLED");
  }
});

test("C02 退座未知及处理中仅允许读取本任务证据，旧确认、错单与断网均不恢复写入", async () => {
  for (const pending of [
    { state: "CANCEL_RESULT_UNKNOWN" },
    { state: "CONFIRMED", school_cancellation_state: "CANCEL_RESULT_UNKNOWN" },
    { state: "CONFIRMED", school_cancellation_state: "CANCEL_IN_PROGRESS" },
    { state: "CONFIRMED", display_status: "CANCEL_RESULT_UNKNOWN" },
    { state: "SCHOOL_CANCELLED" },
    { state: "CONFIRMED", school_cancellation_state: "SCHOOL_CANCELLED" },
    { state: "SCHOOL_CANCELLED", school_cancellation_state: "SCHOOL_CANCELLED", _stopPersistencePending: true }
  ]) {
    const job = { id: "held", ...pending };
    let evidence = null;
    const w = workbench({ context: { ...common, userJobs: [job] }, intercept({ url }) {
      if (url.endsWith("/evidence")) {
        if (!evidence) throw new Error("只读查询断网");
        return Response.json({ data: evidence });
      }
    } });
    const [button] = w.actions;
    assert.equal(button.getAttribute("data-verify-seat-job"), job.id);
    assert.equal(button.getAttribute("data-cancel-seat-job"), null);
    assert.doesNotMatch(w.html.split("<script src=")[0], /再次核对\/退座|退座释放|学校已退座|退座并停止后续委托/);
    for (evidence of [null, { job_id: job.id, state: "CONFIRMED" },
      { job_id: "wrong", state: "SCHOOL_CANCELLED", school_cancellation_state: "SCHOOL_CANCELLED" }]) {
      await button.events.click();
      assert.match(w.feedback(), /退座结果待核实/);
      assert.equal(button.disabled, false);
    }
    evidence = { job_id: job.id, state: "SCHOOL_CANCELLED", school_cancellation_state: "SCHOOL_CANCELLED" };
    await button.events.click();
    assert.match(w.feedback(), /学校已退座/);
    assert.equal(w.calls.filter(r => r.url === "/api/v1/reservation-jobs/held/evidence").length, 4);
    assert.ok(w.calls.every(r => r.method === "GET" && !r.url.endsWith("/cancel-seat")));
  }
});

test("C02 旧页面跨设备退座、退座超时及未知回执后，后续点击只核实不重发", async () => {
  for (const scenario of ["跨设备", "超时", "结果未知"]) {
    const job = { id: "job", state: "CONFIRMED" };
    let evidenceCount = 0;
    const w = workbench({ context: { ...common, userJobs: [job] }, intercept({ url }) {
      if (url.endsWith("/evidence")) {
        evidenceCount++;
        const unknown = scenario === "跨设备" && evidenceCount === 1;
        return Response.json({ data: { job_id: job.id, state: unknown ? "CANCEL_RESULT_UNKNOWN" : "CONFIRMED" } });
      }
      if (url.endsWith("/cancel-seat")) {
        if (scenario === "超时") throw new Error("退座请求超时");
        return Response.json({ data: { job: { ...job, state: "CANCEL_RESULT_UNKNOWN" },
          live_cancel: { cancelled: false, school_cancellation_state: "CANCEL_RESULT_UNKNOWN" } } });
      }
    } });
    const [button] = w.actions;
    await button.events.click();
    assert.equal(button.getAttribute("data-cancel-seat-job"), null);
    assert.equal(button.getAttribute("data-verify-seat-job"), job.id);
    await button.events.click();
    assert.equal(evidenceCount, 2);
    assert.match(w.feedback(), /仅查询了云端记录/);
    assert.equal(w.calls.filter(r => r.method === "POST").length, scenario === "跨设备" ? 0 : 1);
  }
});

test("C01 报价等待期间换绑、撤销或原绑定信息变化，旧选择清空且不再授权、建单或执行", async () => {
  for (const change of [
    { id: "replacement", student_no: "20990002" }, { id: "replacement" }, { student_no: "20990002" },
    { school_id: "other" }, { revoked_at: new Date(nowMs).toISOString() }, { auth_version: 2 }
  ]) {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    let binding = { ...initialBinding };
    const w = workbench({ async intercept({ url }) {
      if (url === "/api/v1/school-bindings") return Response.json({ data: { bindings: [binding] } });
      if (url === quoteUrl) await pending;
    } });
    w.select();
    w.get("plan-seat-2").value = "02桌 A座";
    w.get("plan-seat-3").value = "03桌 B座";
    const submission = w.click("btn-fire-now");
    await settle();
    assert.ok(w.calls.some(r => r.url === quoteUrl));
    assert.equal(w.calls.filter(r => r.url === "/api/v1/school-bindings").length, 1);
    binding = { ...initialBinding, ...change };
    release();
    await submission;
    assert.match(w.feedback(), /绑定已变化.*重新选择/);
    for (const id of ["plan-area", "plan-seat-1", "plan-seat-2", "plan-seat-3", "plan-date", "plan-time"]) {
      assert.equal(w.get(id).value, "", id);
    }
    assert.equal(w.get("btn-refresh-plan").hidden, false);
    assert.equal(w.get("btn-create-plan").disabled, true);
    assert.equal(w.get("btn-fire-now").disabled, true);
    w.select();
    await w.click();
    assert.ok(w.calls.every(r => r.method === "GET"));
  }
});

test("C01 页面仍显示旧绑定时先拒绝，更新绑定后重新选择才可按新绑定建单", async () => {
  const binding = { ...initialBinding, id: "new-binding", student_no: "20990002" };
  const intercept = ({ url }) => {
    if (url === "/api/v1/school-bindings") return Response.json({ data: { bindings: [binding] } });
  };
  const old = workbench({ intercept });
  old.select();
  await old.click();
  assert.match(old.feedback(), /绑定已变化/);
  assert.equal(old.calls.some(r => r.url === quoteUrl || r.method === "POST"), false);
  const fresh = workbench({ context: { ...common, userBindings: [binding] }, intercept });
  fresh.select();
  fresh.get("plan-seat-1").value = "03桌 A座";
  await fresh.click();
  const writes = fresh.calls.filter(r => r.method === "POST");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.school_binding_id, binding.id);
  assert.deepEqual(writes[0].body.candidate_seats, ["03桌 A座"]);
});

test("C01 补齐授权期间再次换绑，迟到授权不能使旧选择进入建单", async () => {
  let binding = initialBinding;
  const w = workbench({ intercept({ url, method }) {
    if (url === "/api/v1/school-bindings") return Response.json({ data: { bindings: [binding] } });
    if (url === "/api/v1/me/consents") {
      if (method === "GET") return Response.json({ data: { consents: [] } });
      binding = { ...initialBinding, id: "other" };
      return Response.json({ data: { id: "new-consent" } });
    }
  } });
  w.select();
  await w.click();
  assert.match(w.feedback(), /绑定已变化.*重新选择/);
  assert.deepEqual(w.calls.filter(r => r.method === "POST").map(r => r.url), ["/api/v1/me/consents"]);
});

test("C01 同页重新绑定期间即使查询仍返回旧快照，原报价也不能继续下单", async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const w = workbench({ async intercept({ url }) {
    if (url === quoteUrl) await pending;
    if (url.endsWith("/bind-live")) return Response.json({ data: { id: "changed" } });
  } });
  w.select();
  const submission = w.click();
  await settle();
  assert.ok(w.calls.some(r => r.url === quoteUrl));
  w.get("bind-secret").value = randomUUID();
  w.click("btn-save-binding");
  await settle();
  assert.equal(w.get("btn-save-binding").disabled, false);
  release();
  await submission;
  assert.match(w.feedback(), /绑定已变化.*重新选择/);
  assert.equal(w.get("plan-seat-1").value, "");
  assert.deepEqual(w.calls.filter(r => r.method === "POST").map(r => r.url), ["/api/v1/school-bindings/bind-live"]);
});

test("C03 两个停止入口均按原任务回读，阻塞、超时和空回执不能证明未发出", async () => {
  for (const mode of ["等待", "连续", "独立"]) {
    const planId = mode === "独立" ? "" : "plan";
    const job = { id: "stop", plan_id: planId, state: mode === "连续" ? "CONFIRMED" : "ARMED",
      booking_local_date: "2026-12-15" };
    const context = { ...common, userJobs: [job], userPlans: planId ? [{ id: planId, enabled: true }] : [] };
    let current;
    const w = workbench({ context, intercept({ method, url }) {
      if (method !== "GET") {
        if (mode === "等待") throw new Error("写入后断网");
        return Response.json({ data: mode === "独立" ? null : { blocking_jobs: [{ id: "sibling" }] } });
      }
      if (url !== "/api/v1/reservation-jobs/stop") return;
      if (!current) throw new Error("读取失败");
      return Response.json({ data: current });
    } });
    const [button] = w.stops;
    await Promise.all([button.events.click(), button.events.click()]);
    assert.match(w.feedback(), /停止结果待核实/);
    assert.doesNotMatch(w.feedback(), /续期已停止|已停止委托|未扣费/);
    assert.equal(button.textContent, "只读核实停止结果");
    assert.ok(w.actions.filter(a => a.getAttribute("data-execute-now-job")).every(a => a.disabled));
    const stopped = { ...job, user_intent_state: "STOP_REQUESTED", parent_plan_enabled: false,
      parent_plan_user_intent_state: "STOP_REQUESTED", state: "CANCELLED", external_execution_state: "NOT_DISPATCHED" };
    for (current of [{ ...stopped, id: "other" }, { ...stopped, plan_id: "other" },
      { ...stopped, _stopPersistencePending: true }, job]) {
      await button.events.click();
      assert.match(w.feedback(), /停止结果待核实/);
      assert.doesNotMatch(w.feedback(), /未发出|续期已停止/);
    }
    current = { ...stopped, state: "EXECUTING", external_execution_state: "DISPATCH_INTENT" };
    await button.events.click();
    assert.match(w.feedback(), /处理中，学校结果待核实/);
    current = { ...stopped, state: "RESULT_UNKNOWN", external_execution_state: "RESULT_UNKNOWN" };
    await button.events.click();
    assert.match(w.feedback(), /学校结果待核实/);
    current = mode === "连续" ? { ...stopped, state: "CONFIRMED", external_execution_state: "SCHOOL_CONFIRMED" } : stopped;
    await button.events.click();
    assert.match(w.feedback(), mode === "连续" ? /后续续期已停止.*学校已确认预约.*另有已发出/ : /已停止委托，预约未发出/);
    assert.doesNotMatch(w.feedback(), /学校已退座|未扣费/);
    assert.equal(button.disabled, true);
    assert.deepEqual(w.calls.filter(r => r.method !== "GET").map(r => [r.method, r.url]),
      planId ? [["DELETE", plansUrl + "/plan"]] : [["POST", "/api/v1/reservation-jobs/stop/cancel"]]);
  }
});

test("C03 同计划不同任务共用停止保护，其他计划仍可操作", async () => {
  const jobs = ["a", "b", "c"].map(id => ({ id, plan_id: id === "c" ? "other" : "group", state: "ARMED" }));
  const w = workbench({ context: { ...common, userJobs: jobs }, intercept({ method, url }) {
    if (method === "DELETE") return Response.json({ data: {} });
    if (url.endsWith("/a")) return Response.json({ data: { ...jobs[0], parent_plan_enabled: true } });
  } });
  const stop = id => w.stops.find(btn => btn.getAttribute("data-cancel-job") === id);
  await Promise.all([stop("a").events.click(), stop("b").events.click()]);
  assert.equal(w.calls.filter(r => r.method === "DELETE").length, 1);
  assert.equal(stop("a").textContent, "只读核实停止结果");
  assert.equal(stop("b").disabled, true);
  assert.equal(stop("c").disabled, false);
});

test("C03 退座先披露全计划影响，取消确认零写入，人工处理与超时独立核对续期", async () => {
  for (const mode of ["取消确认", "人工", "超时", "未核实", "成功"]) {
    const job = { id: "seat", plan_id: "plan", state: "CONFIRMED", repeat_days: 3 };
    const sibling = { id: "next", plan_id: "plan", state: "ARMED", booking_local_date: "2026-12-15" };
    const state = mode === "成功" ? "SCHOOL_CANCELLED" : "DELEGATION_STOPPED_SCHOOL_CONFIRMED";
    const outcome = mode === "成功" ? "SCHOOL_CANCELLED" : "MANUAL_ACTION_REQUIRED";
    let prompt;
    const w = workbench({ context: { ...common, userJobs: [job, sibling], userPlans: [{ id: "plan", enabled: true }] },
      confirm(message) { prompt = message; return mode !== "取消确认"; },
      intercept({ url }) {
        if (url.endsWith("/evidence")) return Response.json({ data: { job_id: job.id, state: job.state } });
        if (url.endsWith("/cancel-seat")) {
          if (mode === "超时") throw new Error("写入后断网");
          return Response.json({ data: { job: { ...job, state, school_cancellation_state: outcome },
            live_cancel: { cancelled: mode === "成功", school_cancellation_state: outcome } } });
        }
        if (url.endsWith("/seat")) return Response.json({ data: { ...job, state, school_cancellation_state: outcome,
          user_intent_state: "STOP_REQUESTED",
          parent_plan_enabled: mode === "未核实", parent_plan_user_intent_state: "STOP_REQUESTED" } });
      } });
    const btn = w.actions.find(action => action.getAttribute("data-cancel-seat-job"));
    await btn.events.click();
    assert.match(prompt, /停止同一计划的续期.*取消尚未发出的任务.*人工处理.*不会自动退款/);
    assert.equal(w.calls.filter(r => r.method === "POST").length, mode === "取消确认" ? 0 : 1);
    if (mode === "取消确认") {
      assert.equal(btn.disabled, false);
      assert.ok(w.stops.every(action => !action.disabled));
      continue;
    }
    assert.ok(w.stops.every(action => action.disabled));
    assert.match(w.feedback(), mode === "未核实" ? /后续委托是否停止待核实/ : /后续续期已停止/);
    assert.match(w.feedback(), mode === "超时" ? /退座结果待核实/ : mode === "成功" ? /学校已退座/ : /退座需人工处理/);
  }
});

test("C01 响应丢失前只保存作用域摘要与原键，刷新或手动核实均不重放写请求", async () => {
  const storage = receiptStorage();
  let sent;
  const first = workbench({ storage, intercept(request) {
    if (request.url !== plansUrl) return;
    sent = request;
    assert.equal([...storage.entries.values()][0], request.headers["Idempotency-Key"]);
    throw new Error("响应丢失");
  } });
  first.select();
  await first.click("btn-fire-now");
  assert.match(first.feedback(), /建单结果待核实/);
  const key = sent.headers["Idempotency-Key"];
  assert.deepEqual([...storage.entries.values()], [key]);
  assert.match([...storage.entries.keys()][0], /^cis:pending-plan:v1:[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify([...storage.entries]), /test-user|binding|20990001|2026-12-15|五层|座|consent|bearer/i);

  for (const context of [
    { ...common, user: { id: "another" } },
    { ...common, userBindings: [{ ...initialBinding, id: "new" }] },
    { ...common, userBindings: [{ ...initialBinding, auth_version: 2 }] },
    { ...common, userBindings: [{ ...initialBinding, school_id: "other" }] }
  ]) {
    const different = workbench({ storage, context });
    await settle();
    assert.equal(different.calls.some(r => r.url === plansUrl), false);
    assert.equal(storage.entries.size, 1);
  }
  const plan = { id: "one", cloud_user_id: user.id, auth_version: 1, school_binding_id: initialBinding.id,
    acceptance_source: "SERVER_QUOTE", accepted_quote_id: sent.body.quote_id };
  let response;
  const reloaded = workbench({ storage, intercept({ method, url, headers }) {
    if (url !== plansUrl) return;
    assert.equal(method, "GET");
    assert.equal(headers["Idempotency-Key"], key);
    if (!response) throw new Error("暂时离线");
    return Response.json(response);
  } });
  reloaded.select();
  await reloaded.click();
  await settle();
  assert.match(reloaded.feedback(), /上次建单结果待核实/);
  assert.equal(reloaded.get("btn-create-plan").disabled, true);
  const meta = { reservation_receipt: { plan_id: plan.id, job_id: "job" } };
  for (response of [
    { data: { plans: [plan] } }, { meta, data: { plans: [] } },
    ...[{ id: "wrong" }, { cloud_user_id: "another" }, { auth_version: 2 }, { school_binding_id: "other" },
      { accepted_quote_id: "q_other" }, { acceptance_source: "CLIENT_PINNED_PRICE" }]
      .map(change => ({ meta, data: { plans: [{ ...plan, ...change }] } }))
  ]) {
    await reloaded.click("btn-check-plan");
    await reloaded.click("btn-fire-now");
    assert.match(reloaded.feedback(), /待核实/);
    assert.equal(storage.entries.size, 1);
  }
  response = { meta, data: { plans: [plan] } };
  await reloaded.click("btn-check-plan");
  assert.match(reloaded.feedback(), /上次计划已创建/);
  assert.equal(storage.entries.size, 0);
  assert.equal(reloaded.get("btn-check-plan").hidden, true);
  assert.ok(reloaded.calls.every(r => r.method === "GET" && r.url !== quoteUrl));
  assert.ok(reloaded.calls.filter(r => r.url === plansUrl).every(r => r.headers["Idempotency-Key"] === key));
  assert.equal(first.calls.filter(r => r.method === "POST").length, 1);
});

test("C01 保存失败禁止建单，明确拒绝清理原键，未知提交和迟到回执保留待查凭证", async () => {
  for (const mode of ["禁止读取", "禁止保存", "调价", "存储未知", "迟到回执"]) {
    const storage = receiptStorage();
    if (mode === "禁止读取") storage.getItem = () => { throw new Error("不可读"); };
    if (mode === "禁止保存") storage.setItem = () => { throw new Error("不可写"); };
    const w = workbench({ storage, intercept({ url }) {
      if (url !== plansUrl) return;
      if (mode === "调价") return Response.json({ ok: false, code: "CONFLICT", error: { message: "报价已变化" } }, { status: 409 });
      if (mode === "存储未知") return Response.json({ ok: false, code: "STORAGE_COMMIT_UNKNOWN" }, { status: 503 });
      if (mode === "迟到回执") storage.setItem([...storage.entries.keys()][0], "web-plan-q_new");
    } });
    w.select();
    await w.click("btn-fire-now");
    assert.equal(w.calls.filter(r => r.method !== "GET").length, mode.startsWith("禁止") ? 0 : 1);
    assert.deepEqual([...storage.entries.values()], mode === "存储未知" ? ["web-plan-q_test"] :
      mode === "迟到回执" ? ["web-plan-q_new"] : []);
    assert.equal(w.calls.some(r => r.url.endsWith("/execute-now")), false);
  }
});

test("C01 调价后余额不足按已接受报价预检，通知与立即执行回执金额一致", async t => {
  const { app, member, context, inject } = await reservationFixture(t);
  const w = workbench({ context, inject });
  w.select("2026-12-15", "11:23:17");
  await w.click();
  assert.match(w.feedback(), /计划已创建/);
  const [job] = app.store.recordsForUser("reservationJobs", member.id);
  app.store.pricingMicropeach = 5000;
  app.financeBridge.setSandboxBalance(member.id, price - 1);
  const execution = await inject({ method: "POST", url: "/api/v1/reservation-jobs/" + job.id + "/execute-now", body: {} });
  assert.equal(execution.status, 200);
  const current = execution.body.data.job;
  assert.equal(current.state, "SKIPPED_FINANCE");
  const skipped = app.store.recordsForUser("notifications", member.id)
    .find(n => n.category === "RESERVATION_SKIPPED_FINANCE");
  for (const message of [current.last_error_message, current.last_diagnostic_message, skipped?.body]) {
    assert.match(message, /本计划每次确认预约需 1\.5001 🍑/);
  }
  assert.equal(app.store.reservationOrders.size, 0);
});

test("C01 C03 隔离路由丢失建单与停止响应，原键核实和任务回读均不重写", async t => {
  const { app, context, inject } = await reservationFixture(t);
  const storage = receiptStorage();
  const dropped = async request => {
    const result = await inject(request);
    if (request.method !== "GET") throw new Error("写入后丢失响应");
    return result;
  };
  const w = workbench({ context, inject: dropped, storage });
  w.select("2026-12-15", "11:23:17");
  await w.click("btn-fire-now");
  assert.match(w.feedback(), /建单结果待核实/);
  const request = w.calls.find(r => r.url === plansUrl);
  const key = request.headers["Idempotency-Key"];
  assert.deepEqual([...storage.entries.values()], [key]);
  assert.equal(app.store.reservationJobs.size, 1);
  const reread = workbench({ context, inject, storage });
  await settle();
  assert.match(reread.feedback(), /上次计划已创建/);
  assert.equal(storage.entries.size, 0);
  assert.ok(reread.calls.every(r => r.method === "GET"));
  assert.equal(reread.calls.find(r => r.url === plansUrl).headers["Idempotency-Key"], key);
  const absent = await inject({ method: "GET", url: plansUrl, headers: { "Idempotency-Key": key + "x" } });
  assert.equal(absent.body.meta.reservation_receipt, undefined);
  const other = app.store.findOrCreateCloudUser({ issuer: "https://test.invalid", subject: "test_other_reader" });
  const otherSession = app.identity.issueDeviceSession(other, "隔离对账", null, 1, nowMs);
  const foreign = await app.inject({ method: "GET", url: plansUrl, nowMs,
    headers: { authorization: "Bearer " + otherSession.access_token, "idempotency-key": key } });
  assert.equal(foreign.status, 200);
  assert.equal(foreign.body.meta.reservation_receipt, undefined);
  assert.deepEqual(foreign.body.data.plans, []);
  assert.equal(app.store.reservationJobs.size, 1);
  const [job] = app.store.reservationJobs.values();
  const plan = app.store.reservationPlans.get(job.plan_id);
  const stop = workbench({ context: { ...context, userJobs: [job], userPlans: [plan] }, inject: dropped, storage });
  await stop.stops[0].events.click();
  assert.match(stop.feedback(), /后续续期已停止.*预约未发出/);
  assert.equal(plan.enabled, false);
  assert.equal(job.state, "CANCELLED");
  assert.equal(stop.calls.filter(r => r.method !== "GET").length, 1);
  assert.equal(app.store.reservationOrders.size, 0);
});

test("C03 停止记录尚未持久化时首屏只读，不把内存状态当作停止回执", async () => {
  const job = { id: "stopping", plan_id: "p", state: "CANCELLED", user_intent_state: "STOP_REQUESTED",
    external_execution_state: "NOT_DISPATCHED", _stopPersistencePending: true };
  const context = { ...common, userJobs: [job], userPlans: [{ id: "p", enabled: false, _stopPersistencePending: true }] };
  const w = workbench({ context, intercept({ url }) {
    if (url.endsWith("/stopping")) return Response.json({ data: { ...job, parent_plan_enabled: false,
      parent_plan_user_intent_state: "STOP_REQUESTED" } });
  } });
  const rows = w.html.split('id="jobs-tbody"')[1].split('id="section-user-orders"')[0];
  assert.match(rows, /停止结果待核实，记录尚未保存/);
  assert.doesNotMatch(rows, /续期已停止|已停止委托/);
  await w.stops[0].events.click();
  assert.match(w.feedback(), /停止结果待核实/);
  assert.ok(w.calls.every(r => r.method === "GET"));
});

test("C03 等待开放窗口时收到停止请求，迟到的规则不得触发立即执行", async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const job = { id: "race", plan_id: "plan", state: "ARMED", booking_local_date: "2026-12-15" };
  const w = workbench({ context: { ...common, userJobs: [job] }, async intercept({ url, method }) {
    if (url === ruleUrl) await pending;
    if (method === "DELETE") return Response.json({ data: {} });
    if (url.endsWith("/race")) return Response.json({ data: { ...job, state: "CANCELLED", parent_plan_enabled: false,
      user_intent_state: "STOP_REQUESTED", parent_plan_user_intent_state: "STOP_REQUESTED",
      external_execution_state: "NOT_DISPATCHED" } });
  } });
  const execute = w.actions[0].events.click();
  await w.stops[0].events.click();
  release();
  await execute;
  assert.equal(w.calls.some(r => r.url.endsWith("/execute-now")), false);
  assert.match(w.feedback(), /已停止委托，预约未发出/);
});

test("建单未送达，原报价确实过期且未消费才允许重新选择，核实不重发", async t => {
  let clock = nowMs;
  const { app, context, inject } = await reservationFixture(t, () => clock);
  const storage = receiptStorage();
  const first = workbench({ storage, context, inject: request => {
    if (request.url === plansUrl && request.method === "POST") throw new Error("送达前离线");
    return inject(request);
  } });
  first.select("2026-12-15", "11:23:17");
  await first.click();
  assert.equal(storage.entries.size, 1);
  const check = workbench({ storage, context, inject });
  await settle();
  assert.equal(storage.entries.size, 1);
  clock += 601000;
  await check.click("btn-check-plan");
  assert.match(check.feedback(), /过期且未使用/);
  assert.equal(storage.entries.size, 0);
  assert.ok(check.calls.every(call => call.method === "GET"));
  assert.equal(app.store.reservationPlans.size, 0);
});

async function confirmedSeatFixture(t) {
  const snapshotFs = new SnapshotFs();
  const snapshotPath = "/cis-tests/seat.json";
  const fixture = await reservationFixture(t, () => nowMs, { snapshotFs, snapshotPath, requireDurableSnapshot: true });
  const { app, member, context, inject } = fixture;
  t.after(() => clearTimeout(app.store._snapshotFlushTimer));
  const create = workbench({ context, inject });
  create.get("plan-repeat-days").value = "1";
  create.select();
  await create.click("btn-fire-now");
  const [job] = app.store.recordsForUser("reservationJobs", member.id);
  assert.equal(job?.state, "CONFIRMED");
  const plan = app.store.reservationPlans.get(job.plan_id);
  const path = "/api/v1/reservation-jobs/" + job.id;
  const savedJob = () => new Map(JSON.parse(snapshotFs.readFileSync(snapshotPath, "utf8")).reservationJobs).get(job.id);
  return { ...fixture, job, plan, path, savedJob };
}

test("C03 #61 学校回查后快照故障，退座证据和任务详情连续拒绝，保存后只读恢复", async t => {
  for (const stage of ["rename", "verify_content"]) {
    await t.test(stage === "rename" ? "发布前失败" : "发布后核验失败", async sub => {
      const { app, inject, job, plan, path, context, savedJob } = await confirmedSeatFixture(sub);
      const other = app.store.findOrCreateCloudUser({ issuer: "https://test.invalid", subject: "other-seat-reader" });
      const session = app.identity.issueDeviceSession(other, "其他测试设备", null, 1, nowMs);
      const cancel = sub.mock.method(app.schoolProvider, "cancelLiveSeatBooking", async ({ externalBookingId }) => {
        app.store._persistFaultInject = stage;
        return { bookingId: externalBookingId, cancelled: true, outcome: "SCHOOL_CANCELLED",
          school_cancellation_state: "SCHOOL_CANCELLED", message: "已确认释放" };
      });
      const read = () => inject({ method: "GET", url: path + "/evidence" });
      const before = await read();
      assert.equal(before.status, 200);
      const response = await inject({ method: "POST", url: path + "/cancel-seat", body: {} });
      assert.equal(response.status, 503);
      assert.equal(response.body.code, stage === "rename" ? "STORAGE_PERSISTENCE_FAILED" : "STORAGE_COMMIT_UNKNOWN");
      assert.equal(job._stopPersistencePending, true);
      assert.equal(before.body.data.school_reservation.official_status, "CONFIRMED");
      if (stage === "rename") assert.equal(savedJob().school_cancellation_state, "CANCEL_IN_PROGRESS");

      app.store._persistFaultInject = null;
      const foreign = await app.inject({ method: "GET", url: path + "/evidence", nowMs,
        headers: { authorization: "Bearer " + session.access_token } });
      assert.equal(foreign.status, 403);
      if (stage === "verify_content") {
        // 发布后恢复须仅凭原快照和只读查询完成，不借助第二次资金或学校写入。
        for (const url of [path, path + "/evidence", plansUrl, "/api/v1/reservation-jobs", "/api/v1/sync/snapshot"]) {
          const result = await inject({ method: "GET", url });
          assert.equal(result.status, 200, url);
        }
        assert.equal(job._stopPersistencePending, undefined);
        assert.equal((await read()).body.data.school_reservation.official_status, "SCHOOL_CANCELLED");
        assert.equal(cancel.mock.callCount(), 1);
        return;
      }
      const w = workbench({ context: { ...context, userJobs: [job], userPlans: [plan] }, inject });
      const [btn] = w.actions;
      assert.equal(btn.getAttribute("data-verify-seat-job"), job.id);
      assert.doesNotMatch(w.html.split("<script src=")[0], /学校已退座|data-cancel-seat-job=/);
      for (let attempt = 0; attempt < 2; attempt++) {
        for (const url of [path, path + "/evidence", plansUrl, "/api/v1/reservation-jobs", "/api/v1/sync/snapshot"]) {
          const result = await inject({ method: "GET", url });
          assert.equal(result.status, 503);
          assert.equal(result.body.code, "STORAGE_PERSISTENCE_FAILED");
          assert.doesNotMatch(JSON.stringify(result.body), /SCHOOL_CANCELLED|已退座/);
        }
        const push = await inject({ method: "POST", url: "/api/v1/sync/snapshot", body: {} });
        assert.equal(push.status, 503);
        assert.equal(push.body.code, "STORAGE_PERSISTENCE_FAILED");
        await btn.events.click();
        assert.match(w.feedback(), /退座结果待核实/);
        assert.equal(btn.disabled, false);
        assert.equal(job._stopPersistencePending, true);
      }
      app.store.flushSnapshotStrictSync();
      assert.equal(savedJob().school_cancellation_state, "SCHOOL_CANCELLED");
      assert.equal((await read()).body.data.school_reservation.official_status, "SCHOOL_CANCELLED");
      await btn.events.click();
      assert.match(w.feedback(), /学校已退座/);
      assert.ok(w.calls.every(r => r.method === "GET"));
      assert.equal(cancel.mock.callCount(), 1);
    });
  }
});

test("C03 #61 父计划单独待保存时禁止预检写入，错单回执保持待核实并保留原预约", async t => {
  const { app, inject, job, plan, path, context } = await confirmedSeatFixture(t);
  const cancel = t.mock.method(app.schoolProvider, "cancelLiveSeatBooking", async () => ({
    bookingId: "other-booking", cancelled: true, outcome: "SCHOOL_CANCELLED",
    school_cancellation_state: "SCHOOL_CANCELLED", message: "学校已退座"
  }));
  const page = () => workbench({ context: { ...context, userJobs: [job], userPlans: [plan] }, inject });
  const stale = page();
  plan._stopPersistencePending = true;
  assert.equal((await inject({ method: "GET", url: path + "/evidence" })).status, 503);
  await stale.actions[0].events.click();
  app.store.flushSnapshotStrictSync();
  await stale.actions[0].events.click();
  assert.ok(stale.calls.every(r => r.method === "GET"));
  assert.equal(cancel.mock.callCount(), 0);

  const w = page();
  const [btn] = w.actions;
  await btn.events.click();
  await btn.events.click();
  assert.equal(w.calls.filter(r => r.method === "POST").length, 1);
  assert.equal(cancel.mock.callCount(), 1);
  assert.match(w.feedback(), /退座结果待核实/);
  assert.doesNotMatch(w.feedback(), /学校已退座/);
  const evidence = await inject({ method: "GET", url: path + "/evidence" });
  assert.equal(evidence.body.data.state, "CANCEL_RESULT_UNKNOWN");
  assert.equal(evidence.body.data.school_reservation.confirmed_booking_evidence.external_booking_id, job.external_booking_id);
});

test("C03 #61 成功文案不能代替任务回读，连续核实只发查询且须等同单终态一致", async () => {
  const job = { id: "seat", plan_id: "series", state: "CONFIRMED" };
  const terminal = { state: "SCHOOL_CANCELLED", school_cancellation_state: "SCHOOL_CANCELLED" };
  const saved = { ...job, ...terminal, user_intent_state: "STOP_REQUESTED",
    parent_plan_enabled: false, parent_plan_user_intent_state: "STOP_REQUESTED" };
  let current = null;
  let evidence = { state: job.state };
  const w = workbench({ context: { ...common, userJobs: [job], userPlans: [{ id: job.plan_id, enabled: true }] },
    intercept({ url }) {
      if (url.endsWith("/evidence")) return Response.json({ data: { job_id: job.id, ...evidence } });
      if (url.endsWith("/cancel-seat")) return Response.json({ data: { job: saved,
        live_cancel: { ...terminal, cancelled: true, message: "座位已释放" } } });
      if (url.endsWith("/seat")) return current ? Response.json({ data: current }) : Response.json({}, { status: 503 });
    } });
  const [btn] = w.actions;
  for ([evidence, current] of [
    [evidence, null],
    [terminal, { ...saved, _stopPersistencePending: true }],
    [terminal, { ...saved, parent_plan_enabled: true }],
    [terminal, { ...saved, school_cancellation_state: "CANCEL_IN_PROGRESS" }],
    [terminal, { ...saved, plan_id: "other" }],
    [{ ...terminal, _stopPersistencePending: true }, saved],
    [{ ...terminal, school_reservation: { ...terminal, official_status: "CONFIRMED" } }, saved],
    [{ ...terminal, state: "CONFIRMED" }, saved]
  ]) {
    await Promise.all([btn.events.click(), btn.events.click()]);
    assert.equal(btn.getAttribute("data-verify-seat-job"), job.id);
    assert.equal(btn.disabled, false);
    assert.match(w.feedback(), /退座结果待核实/);
    assert.doesNotMatch(w.feedback(), /学校已退座|已释放|已确认退座/);
    assert.equal(w.get("school-state-seat").textContent, "退座结果待核实");
  }
  evidence = terminal;
  current = saved;
  await btn.events.click();
  assert.match(w.feedback(), /学校已退座/);
  assert.equal(w.get("school-state-seat").textContent, "学校已退座");
  assert.equal(btn.disabled, true);
  assert.deepEqual(w.calls.filter(r => r.method !== "GET").map(r => r.url), ["/api/v1/reservation-jobs/seat/cancel-seat"]);
});
