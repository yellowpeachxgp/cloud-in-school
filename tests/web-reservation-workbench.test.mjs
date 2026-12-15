import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";
import { renderConsoleHtml } from "../apps/console/src/main.mjs";
import { DeterministicMockSchoolBackend } from "../apps/mock-school/src/main.mjs";

const nowMs = Date.parse("2026-12-15T10:00:00+08:00");
const price = 15_001;
const quoteUrl = "/api/v1/reservation-quote";
const plansUrl = "/api/v1/reservation-plans";
const ruleUrl = "/api/v1/schools/haut/booking-rules";
const rules = { school_id: "haut", time_zone: "Asia/Shanghai", rule_version: "test",
  window_start: "09:13:15", window_end_exclusive: "16:44:32" };
const user = { id: "test-user" };
const common = { user, activeNav: "reservations", pricingMicropeach: price };
const settle = () => new Promise(resolve => setImmediate(resolve));

// 运行页面完整内联脚本，通过真实按钮和请求封装验证行为。所有外部传输均替换为隔离响应。
function workbench({ context = common, now = nowMs, intercept, inject } = {}) {
  const html = renderConsoleHtml(context);
  const nodes = new Map();
  for (const [, id] of html.matchAll(/\bid="([\w-]+)"/g)) {
    nodes.set(id, { value: "", style: {}, dataset: {}, events: {}, disabled: false,
      classList: { add() {}, remove() {}, toggle() {} }, querySelectorAll() { return []; },
      addEventListener(type, fn) { this.events[type] = fn; } });
  }
  const get = id => nodes.get(id) || null;
  const [, shown, account] = html.match(/id="plan-quote" data-price-micropeach="([^"]*)" data-user-id="([^"]+)"/);
  get("plan-quote").dataset = { priceMicropeach: shown, userId: account };
  get("plan-area").value = "五层中区";
  get("plan-repeat-days").value = "3";
  get("plan-slot").value = "08:00-22:00";
  const calls = [];
  const responses = {
    [ruleUrl]: rules,
    [quoteUrl]: { quote_id: "q_test", cloud_user_id: account, amount_micropeach: price,
      unit: "PER_CONFIRMED_RESERVATION", price_version: "test", expires_at: new Date(now + 600000).toISOString() },
    "/api/v1/me/wallet": { micropeach_balance: price },
    "/api/v1/school-bindings": { bindings: [{ id: "binding", status: "ACTIVE", school_id: "haut" }] },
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
    if (!(url in responses)) throw new Error("未配置隔离回执 " + url);
    return Response.json({ ok: true, data: responses[url] });
  }
  const window = { location: { search: "" } };
  const document = { getElementById: get, querySelectorAll() { return []; }, documentElement: { getAttribute() { return ""; } } };
  const script = html.slice(html.lastIndexOf("<script>") + "<script>".length, html.lastIndexOf("</script>"));
  vm.runInNewContext(script, { document, window, fetch, setTimeout() {}, Date: class extends Date { static now() { return now; } } });
  const click = (id = "btn-create-plan") => get(id).events.click();
  function select(date = "2026-12-15", time = "10:23:17") {
    get("plan-date").value = date;
    get("plan-time").value = time;
  }
  return { html, get, click, select, calls, feedback: () => get("plan-feedback").textContent };
}

test("C01 C02 C09 网页按非默认报价和恰足余额只建一单，重放复用回执，学校确认后仅一笔应付", async t => {
  let clock = nowMs;
  t.mock.method(Date, "now", () => clock);
  t.mock.method(globalThis, "fetch", async () => { throw new Error("隔离测试禁止外部网络"); });
  const app = createCampusCloudApp({ requireAdminAccess: false,
    schoolProviderOptions: { mockBackend: new DeterministicMockSchoolBackend(), clockNow: () => clock },
    financeBridgeOptions: { realDebitsEnabled: false, allowSandboxFallback: true } });
  app.schoolProvider.prewarmJobTargetSeats = async () => null;
  app.store.pricingMicropeach = price;
  const member = app.store.findOrCreateCloudUser({ issuer: "https://test.invalid", subject: "test_web_reservation" });
  app.financeBridge.setSandboxBalance(member.id, price);
  const session = app.identity.issueDeviceSession(member, "隔离设备", null, 1, clock);
  const headers = { authorization: `Bearer ${session.access_token}` };
  const inject = request => app.inject({ ...request, headers: { ...request.headers, ...headers }, nowMs: clock });
  const post = (url, body) => inject({ method: "POST", url, body });
  const consent = await post("/api/v1/me/consents", { school_id: "haut" });
  const consentId = consent.body.data.id;
  const binding = await post("/api/v1/school-bindings", { school_id: "haut", student_no: "20990001", consent_id: consentId });
  const complete = await post(`/api/v1/school-bindings/${binding.body.data.id}/complete`, {
    consent_id: consentId, delegated_secret: randomUUID() });
  assert.equal(complete.status, 200);
  const w = workbench({ context: { ...common, user: member }, inject });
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
  assert.match(refresh(), /账单 · 已结清 1\.5001 🍑/);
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
    const order = payment ? { id: "order", job_id: job.id, payment_state: payment, price_micropeach: 12345 } : null;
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
