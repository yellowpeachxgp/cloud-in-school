import test from 'node:test';
import assert from 'node:assert/strict';
import { createCampusCloudApp } from '../apps/api/src/app.mjs';
import { renderConsoleHtml } from '../apps/console/src/main.mjs';

for (const [micro, displayed] of [[15000, '1.5'], [1, '0.0001'], [10001, '1.0001']]) {
  test(`真实后台模板精确展示退还金额：${micro} 微桃`, () => {
    const html = renderConsoleHtml({ user: { id: 'test-admin', role: 'admin' }, activeNav: 'orders',
      refundRequests: [{ id: 'test-refund', order_id: 'test-order', status: 'PENDING_APPROVAL', amount_micropeach: micro }] });
    assert.ok(html.includes(`退还申请 ${displayed} 🍑`));
  });
}

test('后台按钮实际生成的申请路由能由真实 handler 受理，且未执行资金写入', async () => {
  const app = createCampusCloudApp({ requireAdminAccess: false });
  const user = app.store.findOrCreateCloudUser({ issuer: app.identity.expectedIssuer, subject: 'test-refund-admin', role: 'admin' });
  const session = app.identity.issueDeviceSession(user, '隔离验收');
  const order = { id: 'test-order', cloud_user_id: user.id, price_micropeach: 15000, price_peach: 1.5,
    payment_state: 'PAID', paid_at: new Date().toISOString() };
  app.store.reservationOrders.set(order.id, order);
  let moneyWrites = 0;
  app.financeBridge.adjustBalanceIdempotent = async () => { moneyWrites++; throw new Error('禁止资金写入'); };
  const html = renderConsoleHtml({ user, activeNav: 'orders', allOrders: [order] });
  // 从真实模板按钮代码提取路由后缀；请求体与按钮提交的 reason 一致，不补造金额。
  const suffix = html.match(/apiFetch\("\/api\/v1\/admin\/orders\/" \+ encodeURIComponent\(orderId\) \+ "([^"]+)"/)[1];
  const response = await app.inject({ method: 'POST', url: `/api/v1/admin/orders/${order.id}${suffix}`,
    headers: { authorization: `Bearer ${session.access_token}` }, body: { reason: '隔离全额退还申请' } });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  assert.equal(response.body.data.refund_request.amount_micropeach, 15000);
  assert.equal(response.body.data.refund_request.status, 'PENDING_APPROVAL');
  assert.equal(order.payment_state, 'PAID');
  assert.equal(moneyWrites, 0);
});

test("后台账单按微桃展示原价，分别标明待扣、欠费、暂停和零费用", () => {
  for (const [payment_state, micro, amount, label] of [
    ["DEBIT_PENDING", 1, "0.0001", "待扣费"], ["PAYMENT_DUE", 15001, "1.5001", "欠费待补扣"],
    ["HELD_PENDING_REVIEW", 10000, "1", "暂停结算，待核实"], ["NOT_REQUIRED", 0, "0", "无需扣费"],
    ["PAID", null, "待核实", "已扣费"]
  ]) {
    const html = renderConsoleHtml({ user: { id: "test-admin", role: "admin" }, activeNav: "orders",
      pricingMicropeach: 30000, allOrders: [{ id: "bill", price_micropeach: micro, payment_state }] });
    const row = html.split('data-order-row="bill"')[1].split("</article>")[0];
    assert.ok(row.includes("🍑 " + amount + "<"), payment_state);
    assert.ok(row.includes(label), payment_state);
  }
});
