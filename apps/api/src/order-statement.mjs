import { buildDebitEventKey, buildRefundEventKey } from "../../../packages/finance/src/index.mjs";
import { orderWithRefundAmount } from "./routes/me.mjs";

const validAmount = value => Number.isSafeInteger(value) && value >= 0;

function monthOf(instant) {
  const ms = Date.parse(instant);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 7);
}

// 按订单创建月归集，跨月退还回到原订单。这里不声明外部钱包已平账。
export function orderStatement(store, params) {
  const month = params.get("month") || "";
  const keyword = (params.get("order") || "").trim();
  const differences = params.get("differences") === "1";
  const invalidMonth = !!month && !/^\d{4}-(0[1-9]|1[012])$/.test(month);
  const totals = { quoted: 0n, received: 0n, returned: 0n, due: 0n, pending: 0n };
  const rows = [];
  let unresolved = 0;
  const anomalies = new Set();
  for (const [key, op] of store.financeOperations) {
    if (op.kind !== "DEBIT" && op.kind !== "REFUND") continue;
    const expected = (op.kind === "DEBIT" ? buildDebitEventKey : buildRefundEventKey)(op.order_id);
    if (key !== expected || op.event_key !== expected) anomalies.add(op.order_id);
  }
  for (const raw of store.reservationOrders.values()) {
    const period = monthOf(raw.created_at);
    if (invalidMonth || (month && period !== month)) continue;
    if (keyword && ![raw.id, raw.job_id].some(value => value?.includes(keyword))) continue;
    const order = orderWithRefundAmount(store, raw);
    const price = order.price_micropeach;
    const state = order.payment_state;
    const debit = store.financeOperations.get(buildDebitEventKey(order.id));
    const refund = store.financeOperations.get(buildRefundEventKey(order.id));
    const settled = state === "PAID" || state === "REFUNDED";
    const confirmed = settled && validAmount(price) && price > 0 &&
      debit?.kind === "DEBIT" && debit.order_id === order.id &&
      debit.event_key === buildDebitEventKey(order.id) && debit.status === "SUCCEEDED" &&
      debit.amount_micropeach === price;
    const problems = [];
    if (!period) problems.push("缺少创建时间");
    if (!validAmount(price)) problems.push("金额无效");
    if (anomalies.has(order.id)) problems.push("流水编号不一致");
    if (settled && !confirmed) problems.push("扣款凭据缺失或矛盾");
    if (!settled && debit?.status === "SUCCEEDED") problems.push("扣款与订单状态不符");
    if (state === "REFUNDED" && !order.refund_amount_micropeach) problems.push("退还凭据缺失或矛盾");
    if (state !== "REFUNDED" && refund?.status === "SUCCEEDED") problems.push("退还与订单状态不符");
    if (refund && refund.status !== "SUCCEEDED") problems.push("退还尚未确认");
    if (state === "DEBIT_PENDING") problems.push("扣款待确认");
    else if (state === "PAYMENT_DUE") problems.push("尚有欠款");
    else if (!settled && !(state === "NOT_REQUIRED" && price === 0)) problems.push("订单状态待核实");
    if (problems.length) unresolved++;
    if (differences && !problems.length) continue;
    if (validAmount(price)) {
      totals.quoted += BigInt(price);
      if (confirmed) totals.received += BigInt(price);
      if (state === "PAYMENT_DUE") totals.due += BigInt(price);
      if (state === "DEBIT_PENDING") totals.pending += BigInt(price);
      if (state === "REFUNDED" && order.refund_amount_micropeach) totals.returned += BigInt(order.refund_amount_micropeach);
    }
    const user = store.users.get(order.cloud_user_id);
    rows.push({ ...order, period, problems, confirmed, username: user?.username || user?.display_name || order.cloud_user_id,
      sso_subject: user?.subject || "-" });
  }
  return { month, keyword, differences, invalidMonth, unresolved, rows,
    totals: Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, String(value)])) };
}
