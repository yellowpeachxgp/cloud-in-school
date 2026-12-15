import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCampusCloudApp } from '../apps/api/src/app.mjs';
import { IsolatedFinanceBridge, buildFinancePayloadHash, buildRefundEventKey } from '../packages/finance/src/index.mjs';
import { renderConsoleHtml } from '../apps/console/src/main.mjs';

function paidOrder(t, financeBridge) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refund-business-'));
  const app = createCampusCloudApp({ requireAdminAccess: false, ...(financeBridge ? { financeBridge } : {}),
    storeOptions: { snapshotPath: path.join(dir, 'state.json'), requireDurableSnapshot: true } });
  t.after(() => { clearTimeout(app.store._snapshotFlushTimer); fs.rmSync(dir, { recursive: true, force: true }); });
  const account = (subject, role) => app.store.findOrCreateCloudUser({ issuer: 'https://review.invalid', subject, role });
  const buyer = account('review-buyer', 'user');
  const adminA = account('review-admin-a', 'admin');
  const adminB = account('review-admin-b', 'admin');
  const token = user => ({ authorization: `Bearer ${app.identity.issueDeviceSession(user, '隔离业务回归').access_token}` });
  const headersA = token(adminA), headersB = token(adminB);
  const order = { id: '10000000-0000-4000-8000-000000000001', cloud_user_id: buyer.id, payment_state: 'PAID', price_micropeach: 10000,
    price_peach: 1, paid_at: new Date().toISOString() };
  app.store.reservationOrders.set(order.id, order);
  return { app, order, headersA, headersB, adminA };
}

async function approvedRefund(t, financeBridge) {
  const { app, order, headersA, headersB, adminA } = paidOrder(t, financeBridge);
  const created = await app.inject({ method: 'POST', url: `/api/v1/admin/orders/${order.id}/refund-requests`,
    headers: headersA, body: { amount_micropeach: 10000, reason: '隔离退款回归' } });
  assert.equal(created.status, 202);
  const requestId = created.body.data.refund_request.id;
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/admin/refund-requests/${requestId}/approve`, headers: headersB })).status, 200);
  const execute = () => app.inject({ method: 'POST', url: `/api/v1/admin/refund-requests/${requestId}/execute`, headers: headersB });
  return { app, order, requestId, execute, adminA };
}

test('真实资金桥收到上游 409 时不能把订单伪装为已退款，重试只查原键', async t => {
  const originalFetch = globalThis.fetch;
  let posts = 0, reads = 0;
  // 使用真实资金桥和隔离 HTTP 端口；不向任何外部服务发请求。
  globalThis.fetch = async (url, options) => {
    assert.equal(new URL(url).origin, 'https://sso.review.invalid');
    assert.equal(options.method, 'POST');
    posts++;
    return new Response(JSON.stringify({ ok: false, error: 'operation_conflict' }), { status: 409 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const bridge = new IsolatedFinanceBridge({ realDebitsEnabled: true, allowSandboxFallback: false,
    ssoBaseUrl: 'https://sso.review.invalid', internalServiceKey: 'isolated-review-only' });
  bridge.queryOperationResult = async () => { reads++; return { outcome: 'UNKNOWN' }; };
  const { app, order, requestId, execute } = await approvedRefund(t, bridge);
  const first = await execute();
  assert.equal(first.status, 202);
  assert.equal(first.body.ok, false);
  assert.equal(first.body.code, 'PAYMENT_RECONCILING');
  assert.equal(first.body.error.code, 'PAYMENT_RECONCILING');
  assert.equal(order.payment_state, 'PAID');
  assert.equal(app.store.refundRequests.get(requestId).status, 'RESULT_UNKNOWN');
  assert.equal(posts, 1);
  assert.equal((await execute()).body.ok, false);
  assert.equal(posts, 1, '未知结果不能自动再发退款');
  assert.equal(reads, 1);
});

test('真实退款 handler 已返回到账时，后台实际回调展示已到账', async t => {
  const { app, order, execute, adminA } = await approvedRefund(t);
  let moneyCalls = 0;
  app.financeBridge.adjustBalanceIdempotent = async () => { moneyCalls++; return { ok: true, ssoRequestId: 'review-applied' }; };
  const response = await execute();
  assert.equal(response.status, 200);
  assert.equal(response.body.data.refund_request.status, 'REFUNDED');
  const html = renderConsoleHtml({ user: adminA, activeNav: 'orders', allOrders: [order] });
  const section = html.slice(html.indexOf('document.querySelectorAll("[data-execute-refund]")'));
  const callback = section.match(/\.then\(function \(res\) \{([\s\S]*?)\n\s*\}\)/)[1];
  const messages = [];
  new Function('res', 'showToast', 'setTimeout', 'window', callback)(
    response.body, message => messages.push(message), () => {}, { location: { reload() {} } });
  assert.deepEqual(messages, ['退还已到账，账单已同步。']);
  assert.equal(moneyCalls, 1);
});

function persistedRefund(store, orderId, requestId) {
  const data = JSON.parse(fs.readFileSync(store.snapshotPath, 'utf8'));
  const key = buildRefundEventKey(orderId);
  return {
    request: new Map(data.refundRequests).get(requestId),
    order: new Map(data.reservationOrders).get(orderId),
    op: new Map(data.financeOperations).get(key),
    audits: data.auditEvents.filter(row => row.action === 'REFUND_ORDER' && row.resource_ref === orderId)
  };
}

// 资金请求和只读核对均在隔离端口中计数。只有上游已确认成功后才注入最终快照故障。
for (const [stage, published] of [['tmp_fsync', false], ['dir_fsync', true]]) {
  test('退款成功后严格落盘失败，重启按原键恢复且资金只发一次 ' + stage, async t => {
    const writes = [], reads = [];
    const bridge = {
      async adjustBalanceIdempotent({ eventKey }) {
        writes.push(eventKey);
        store._persistFaultInject = stage;
        return { ok: true, ssoRequestId: 'isolated-settlement' };
      },
      async queryOperationResult(eventKey, expected) {
        reads.push({ eventKey, expected });
        return { outcome: 'APPLIED', event_key: eventKey };
      }
    };
    const { app, order, requestId, execute, adminA } = await approvedRefund(t, bridge);
    const { store } = app;
    const key = buildRefundEventKey(order.id);
    const first = await execute();
    assert.equal(first.status, 503);
    assert.equal(first.body.ok, false);
    assert.equal(first.body.code, published ? 'STORAGE_COMMIT_UNKNOWN' : 'STORAGE_PERSISTENCE_FAILED');
    assert.equal(store.lastPersistenceError.persistStage, stage);
    assert.equal(store._snapshotFlushTimer, null, '失败不得降级为延时保存');
    const disk = persistedRefund(store, order.id, requestId);
    assert.equal(disk.request.status, published ? 'REFUNDED' : 'EXECUTING');
    assert.equal(disk.order.payment_state, published ? 'REFUNDED' : 'PAID');
    assert.equal(disk.op.status, published ? 'SUCCEEDED' : 'IN_FLIGHT');
    assert.equal(disk.op.refund_request_id, requestId);
    assert.equal(disk.audits.length, published ? 1 : 0);
    assert.equal(store.storageCommitUnknown, published);
    assert.equal(store.refundRequests.get(requestId).status, disk.request.status);
    assert.equal(order.payment_state, disk.order.payment_state);
    assert.equal(store.financeOperations.get(key).status, disk.op.status);
    assert.equal(store.auditEvents.filter(row => row.action === 'REFUND_ORDER').length, disk.audits.length);

    // 同进程持续故障时，不得从内存成功态或只读回执绕过严格保存。
    assert.equal((await execute()).status, 503);
    assert.equal(store._snapshotFlushTimer, null);
    assert.deepEqual(writes, [key]);
    assert.equal(reads.length, published ? 0 : 1);

    const restarted = createCampusCloudApp({
      requireAdminAccess: false, redisEnabled: false, financeBridge: bridge,
      storeOptions: { snapshotPath: store.snapshotPath, requireDurableSnapshot: true }
    });
    t.after(() => clearTimeout(restarted.store._snapshotFlushTimer));
    const operator = restarted.store.users.get(adminA.id);
    const session = restarted.identity.issueDeviceSession(operator, '原退款回读');
    const retry = () => restarted.inject({
      method: 'POST', url: '/api/v1/admin/refund-requests/' + requestId + '/execute',
      headers: { authorization: 'Bearer ' + session.access_token }
    });
    assert.equal((await retry()).status, 200);
    assert.equal((await retry()).status, 200);
    assert.deepEqual(writes, [key]);
    assert.equal(reads.length, published ? 0 : 2);
    for (const read of reads) {
      assert.deepEqual(read, {
        eventKey: key, expected: { expectedMicropeach: order.price_micropeach, cloudUserId: order.cloud_user_id }
      });
    }
    const recovered = persistedRefund(restarted.store, order.id, requestId);
    assert.equal(recovered.request.status, 'REFUNDED');
    assert.equal(recovered.order.payment_state, 'REFUNDED');
    assert.equal(recovered.op.status, 'SUCCEEDED');
    assert.equal(recovered.op.attempt_count, 1);
    assert.equal(recovered.audits.length, 1);
  });
}

test('原退款载荷冲突时申请、旧流水归属、审计和磁盘均保持不变', async t => {
  let writes = 0, reads = 0;
  const { app, order, requestId, execute } = await approvedRefund(t, {
    async adjustBalanceIdempotent() { writes++; return { ok: true }; },
    async queryOperationResult() { reads++; return { outcome: 'APPLIED' }; }
  });
  const { store } = app;
  const key = buildRefundEventKey(order.id);
  const req = store.refundRequests.get(requestId);
  const op = {
    kind: 'REFUND', event_key: key, order_id: order.id, amount_micropeach: req.amount_micropeach,
    refund_request_id: 'previous-request', status: 'FAILED', attempt_count: 1,
    legacy_reconcile_required: true, reconcile_evidence: { outcome: 'PROVEN_NOT_APPLIED' },
    payload_hash: buildFinancePayloadHash({
      kind: 'REFUND', orderId: order.id, eventKey: key, amountMicropeach: req.amount_micropeach + 1
    })
  };
  store.financeOperations.set(key, op);
  for (const [status, expired] of [['APPROVED', false], ['APPROVED', true], ['RESULT_UNKNOWN', true]]) {
    req.status = status;
    if (expired) req.expires_at = new Date(0).toISOString();
    if (status === 'RESULT_UNKNOWN') {
      op.refund_request_id = requestId;
      op.status = 'FAILED_RETRYABLE';
    }
    store.flushSnapshotStrictSync();
    const before = structuredClone({ req, order, op, audit: store.auditEvents });
    const disk = fs.readFileSync(store.snapshotPath);
    const response = await execute();
    assert.equal(response.status, 409);
    assert.deepEqual({ req, order, op, audit: store.auditEvents }, before);
    assert.equal(store.financeOperations.get(key), op);
    assert.ok(disk.equals(fs.readFileSync(store.snapshotPath)));
  }
  assert.equal(writes, 0);
  assert.equal(reads, 0);
});

test('旧流水重新审批后派发前落盘失败，恢复原关联且上游没有收到请求', async t => {
  let writes = 0;
  const { app, order, requestId, execute } = await approvedRefund(t, {
    async adjustBalanceIdempotent() { writes++; return { ok: true }; }
  });
  const { store } = app;
  const key = buildRefundEventKey(order.id);
  const req = store.refundRequests.get(requestId);
  const op = {
    kind: 'REFUND', order_id: order.id, event_key: key, amount_micropeach: req.amount_micropeach,
    status: 'FAILED', attempt_count: 1, refund_request_id: 'previous-request',
    reconcile_evidence: { outcome: 'PROVEN_NOT_APPLIED' }, legacy_reconcile_required: true
  };
  store.financeOperations.set(key, op);
  store.flushSnapshotStrictSync();
  const before = structuredClone({ req, op });
  store._persistFaultInject = 'tmp_write';
  const response = await execute();
  assert.equal(response.status, 503);
  assert.equal(response.body.code, 'STORAGE_PERSISTENCE_FAILED');
  assert.equal(writes, 0);
  assert.deepEqual({ req, op }, before);
  const disk = persistedRefund(store, order.id, requestId);
  assert.deepEqual(disk.request, before.req);
  assert.deepEqual(disk.op, before.op);
});

test('旧退款对账核实载荷后严格保存，故障恢复只读原事件且仅记录一次成功', async t => {
  const reads = [], writes = [];
  const { app, order, headersA } = paidOrder(t, {
    async adjustBalanceIdempotent({ eventKey }) { writes.push(eventKey); return { ok: true }; },
    async queryOperationResult(eventKey) {
      reads.push(eventKey);
      if (reads.length === 1) op.payload_hash = 'changed';
      return { outcome: 'APPLIED', event_key: eventKey };
    }
  });
  const { store } = app;
  const key = buildRefundEventKey(order.id);
  const op = {
    kind: 'REFUND', event_key: key, order_id: order.id, amount_micropeach: order.price_micropeach,
    refund_request_id: null, status: 'IN_FLIGHT', legacy_reconcile_required: true, payload_hash: 'conflict'
  };
  const reconcile = () => app.inject({
    method: 'POST', url: '/api/v1/admin/orders/' + order.id + '/refund-reconcile', headers: headersA
  });
  store.financeOperations.set(key, op);
  assert.equal((await reconcile()).status, 409);
  assert.deepEqual(reads, []);
  op.payload_hash = null;
  assert.equal((await reconcile()).status, 409);
  assert.deepEqual(reads, [key]);
  assert.equal(op.status, 'IN_FLIGHT');
  assert.equal(order.payment_state, 'PAID');

  op.payload_hash = null;
  store.flushSnapshotStrictSync();
  const before = structuredClone({ order, op, audit: store.auditEvents });
  const disk = fs.readFileSync(store.snapshotPath);
  store._persistFaultInject = 'tmp_fsync';
  const failed = await reconcile();
  assert.equal(failed.status, 503);
  assert.equal(failed.body.code, 'STORAGE_PERSISTENCE_FAILED');
  assert.equal(store._snapshotFlushTimer, null);
  assert.ok(disk.equals(fs.readFileSync(store.snapshotPath)));
  assert.deepEqual({ order, op, audit: store.auditEvents }, before);

  store._persistFaultInject = null;
  assert.equal((await reconcile()).status, 200);
  assert.deepEqual(reads, [key, key, key]);
  assert.deepEqual(writes, []);
  const data = JSON.parse(fs.readFileSync(store.snapshotPath, 'utf8'));
  assert.equal(new Map(data.reservationOrders).get(order.id).payment_state, 'REFUNDED');
  assert.equal(new Map(data.financeOperations).get(key).status, 'SUCCEEDED');
  assert.equal(data.auditEvents.filter(row => row.action === 'LEGACY_REFUND_RECONCILED').length, 1);
});

test('上游等待期间流水被替换，迟到成功不能凭脱离存储的对象报到账', async t => {
  let writes = 0;
  const { app, order, requestId, execute } = await approvedRefund(t, {
    async adjustBalanceIdempotent({ eventKey }) {
      writes++;
      const op = app.store.financeOperations.get(eventKey);
      app.store.financeOperations.set(eventKey, { ...op, refund_request_id: 'other-request' });
      return { ok: true };
    }
  });
  assert.equal((await execute()).status, 409);
  assert.equal((await execute()).status, 409);
  assert.equal(writes, 1);
  const { store } = app;
  assert.equal(store.financeOperations.get(buildRefundEventKey(order.id)).refund_request_id, 'other-request');
  assert.equal(store.refundRequests.get(requestId).status, 'EXECUTING');
  assert.equal(order.payment_state, 'PAID');
  assert.equal(store.auditEvents.some(row => row.action === 'REFUND_ORDER'), false);
  assert.equal(persistedRefund(store, order.id, requestId).request.status, 'EXECUTING');
});
