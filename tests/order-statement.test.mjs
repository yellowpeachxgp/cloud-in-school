import test from "node:test";
import assert from "node:assert/strict";
import { buildDebitEventKey, buildRefundEventKey } from "../packages/finance/src/index.mjs";
import { consoleFixture, visiblePage, one } from "./helpers/console-page.mjs";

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
