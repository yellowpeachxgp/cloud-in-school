import test from "node:test";
import assert from "node:assert/strict";
import { buildDebitEventKey, buildRefundEventKey } from "../packages/finance/src/index.mjs";
import { all, consoleFixture, visiblePage, one } from "./helpers/console-page.mjs";

test("H05 从账单页按北京时间归集原单，跨月部分退还、凭据异常和筛选互不串页", async () => {
  const { app, admin } = consoleFixture();
  const { reservationOrders, financeOperations } = app.store;
  const month = "2026-12";
  const add = (id, state, price, time = "2026-11-30T16:00:00Z") => {
    reservationOrders.set(id, { id, job_id: "task-" + id, payment_state: state,
      price_micropeach: price, created_at: time, cloud_user_id: admin.user.id });
  };
  add("old", "PAID", 1, "2026-11-30T15:59:59Z");
  add("returned", "REFUNDED", 12501);
  add("missing", "PAID", 200);
  add("pending", "DEBIT_PENDING", 300);
  add("due", "PAYMENT_DUE", 500);
  const debit = buildDebitEventKey("returned");
  const refund = buildRefundEventKey("returned");
  financeOperations.set(debit, { order_id: "returned", event_key: debit, kind: "DEBIT",
    amount_micropeach: 12501, status: "SUCCEEDED" });
  financeOperations.set(refund, { order_id: "returned", event_key: refund, kind: "REFUND",
    amount_micropeach: 5101, status: "SUCCEEDED", created_at: "2027-01-01T00:00:00Z" });
  const page = await admin.open("orders");
  const form = one(page.main, "form", "action", "/console/orders");
  one(form, "input", "name", "month");
  one(form, "input", "name", "order");
  one(form, "input", "name", "differences");
  const query = async suffix => one(visiblePage(await admin.read(form.attrs.action + "?" + suffix, 1)), "main").text;
  const text = await query("month=" + month);
  assert.match(text, /报价合计 13501 · 凭据确认已收 12501 · 待扣 300 · 欠款 500 · 凭据确认已退 5101/);
  assert.doesNotMatch(text, /task-old/);
  assert.match(text, /扣款凭据缺失或矛盾/);
  assert.doesNotMatch(await query("differences=1"), /task-returned/);
  assert.doesNotMatch(await query("order=task-due"), /task-missing/);
  financeOperations.get(debit).amount_micropeach = 12500;
  assert.match(await query("order=returned&differences=1"), /扣款凭据缺失或矛盾/);
  assert.match(await query("month=2026-13"), /月份无效/);
});

test("H05 孤立流水、载荷冲突、重复流水和派发缺失均可从差异页回查", async () => {
  const { app, admin } = consoleFixture();
  const { reservationOrders, financeOperations, refundRequests } = app.store;
  const created_at = "2026-12-02T00:00:00Z";
  const order = { id: "verify", created_at, payment_state: "PAID", price_micropeach: 300, cloud_user_id: admin.user.id };
  const debit = buildDebitEventKey(order.id);
  const refund = buildRefundEventKey(order.id);
  const read = async (month = "2026-12") => one(visiblePage(await admin.read("/console/orders?differences=1&month=" + month, 1)), "main");
  const op = { kind: "DEBIT", order_id: order.id, created_at, event_key: debit, status: "SUCCEEDED", amount_micropeach: 300 };
  financeOperations.set(debit, op);
  assert.match((await read()).text, /缺少原订单.*verify.*扣款流水 300/);
  reservationOrders.set(order.id, order);
  op.payload_hash = "摘要不匹配";
  const page = await read();
  assert.match(page.text, /凭据确认已收 0/);
  assert.doesNotMatch(page.text, /已扣费|申请退还|本站记录相符/);
  delete op.payload_hash;
  financeOperations.set("duplicate", { ...op });
  assert.match((await read()).text, /流水编号不一致/);
  financeOperations.delete("duplicate");
  const req = { id: "dispatched", order_id: order.id, status: "RESULT_UNKNOWN", amount_micropeach: 200, cloud_user_id: admin.user.id };
  refundRequests.set(req.id, req);
  assert.match((await read()).text, /已派发申请缺少对应流水/);
  order.payment_state = req.status = "REFUNDED";
  financeOperations.set(refund, { kind: "REFUND", order_id: order.id, event_key: refund, status: "SUCCEEDED",
    created_at, refund_request_id: req.id, amount_micropeach: 200, payload_hash: "错误摘要" });
  const conflict = await read();
  assert.match(conflict.text, /凭据确认已退 0/);
  assert.match(conflict.text, /退还凭据缺失或矛盾/);
  // 历史申请保留可定位入口，下一账期不得重复列示原订单或累计金额。
  const nextMonth = await read("2027-01");
  assert.equal(all(nextMonth, "article", "data-order-row").length, 0);
  assert.match(nextMonth.text, /报价合计 0 · 凭据确认已收 0 · 待扣 0 · 欠款 0 · 凭据确认已退 0/);
  one(nextMonth, "article", "data-refund-request", req.id);
  reservationOrders.clear();
  assert.match((await read()).text, /缺少原订单.*退还流水 200/);
});
