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
  return { app, order, headersA, headersB, adminA, adminB };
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
  const req = app.store.refundRequests.get(requestId);
  const op = app.store.financeOperations.get(buildRefundEventKey(order.id));
  // 过期只阻断首次派款，已发出的原事件仍须允许只读核对。
  req.expires_at = new Date(0).toISOString();
  app.store.flushSnapshotStrictSync();
  const before = structuredClone({ req, op });
  app.store._persistFaultInject = 'tmp_fsync';
  assertStorageFailure(await execute());
  assert.deepEqual({ req, op }, before);
  app.store._persistFaultInject = null;
  assert.equal((await execute()).status, 409);
  assert.equal(op.last_reconcile_evidence.outcome, 'UNKNOWN');
  assert.equal(posts, 1, '未知结果不能自动再发退款');
  assert.equal(reads, 2);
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

// 从真实后台路由发起申请、审批和执行。重启时重建存储和会话，仅保留隔离资金桥的调用计数。
function approvalScenario(t) {
  const writes = [];
  const bridge = {
    async adjustBalanceIdempotent({ eventKey }) { writes.push(eventKey); return { ok: true }; }
  };
  const { app, order, headersA, headersB, adminA, adminB } = paidOrder(t, bridge);
  const routes = (current, creator, reviewer) => {
    const post = (path, headers, body) => current.inject({ method: 'POST', url: '/api/v1/admin/' + path, headers, body });
    return {
      store: current.store,
      create: () => post('orders/' + order.id + '/refund-requests', creator,
        { amount_micropeach: order.price_micropeach, reason: '退款审批持久化回归' }),
      approve: id => post('refund-requests/' + id + '/approve', reviewer),
      execute: id => post('refund-requests/' + id + '/execute', reviewer)
    };
  };
  const restart = () => {
    const restored = createCampusCloudApp({
      requireAdminAccess: false, redisEnabled: false, financeBridge: bridge,
      storeOptions: { snapshotPath: app.store.snapshotPath, requireDurableSnapshot: true }
    });
    t.after(() => clearTimeout(restored.store._snapshotFlushTimer));
    const token = id => {
      const session = restored.identity.issueDeviceSession(restored.store.users.get(id), '重启核对退款');
      return { authorization: 'Bearer ' + session.access_token };
    };
    return routes(restored, token(adminA.id), token(adminB.id));
  };
  return { ...routes(app, headersA, headersB), app, order, writes, restart, reviewerId: adminB.id };
}

function assertStorageFailure(response, published = false) {
  assert.equal(response.status, 503);
  assert.equal(response.body.ok, false);
  assert.equal(response.body.error.code, published ? 'STORAGE_COMMIT_UNKNOWN' : 'STORAGE_PERSISTENCE_FAILED');
}

function requestAudits(store, action, id) {
  return store.auditEvents.filter(row => row.action === action && row.resource_ref === id);
}

for (const previous of [false, true]) {
  test((previous ? '替换过期申请' : '首次申请') + '发布前失败，恢复申请、索引和审计并允许重建', async t => {
    const { store, order, create, approve, execute, restart, writes } = approvalScenario(t);
    let old;
    if (previous) {
      const first = await create();
      assert.equal(first.status, 202);
      old = store.refundRequests.get(first.body.data.refund_request.id);
      assert.equal((await approve(old.id)).status, 200);
      old.expires_at = new Date(0).toISOString();
    }
    store.flushSnapshotStrictSync();
    const ids = () => store.idsForUser('refundRequests', order.cloud_user_id);
    const originalIds = ids();
    const before = structuredClone({ requests: store.refundRequests, ids: originalIds, audit: store.auditEvents });
    const disk = fs.readFileSync(store.snapshotPath);
    let failedId;
    store.onPersistStage = stage => {
      if (stage === 'tmp_fsync') failedId = [...store.refundRequests.keys()].find(id => !before.requests.has(id));
    };
    store._persistFaultInject = 'tmp_fsync';
    assertStorageFailure(await create());
    store.onPersistStage = null;
    store._persistFaultInject = null;
    assert.ok(failedId);
    assert.deepEqual(store.refundRequests, before.requests);
    assert.equal(ids(), originalIds);
    assert.deepEqual(ids(), before.ids);
    assert.deepEqual(store.auditEvents, before.audit);
    assert.equal(store._snapshotFlushTimer, null);
    assert.ok(disk.equals(fs.readFileSync(store.snapshotPath)));
    if (old) assert.equal(store.refundRequests.get(old.id), old);
    assert.equal((await approve(failedId)).status, 404);
    assert.equal((await execute(failedId)).status, 404);
    assert.deepEqual(writes, []);
    const retry = await create();
    assert.equal(retry.status, 202);
    const id = retry.body.data.refund_request.id;
    if (old) assert.equal(old.status, 'EXPIRED');
    const restored = restart().store;
    assert.equal(restored.refundRequests.has(failedId), false);
    assert.deepEqual(restored.idsForUser('refundRequests', order.cloud_user_id), new Set(old ? [old.id, id] : [id]));
    assert.equal(requestAudits(restored, 'REFUND_REQUEST_CREATED', failedId).length, 0);
    assert.equal(requestAudits(restored, 'REFUND_REQUEST_CREATED', id).length, 1);
    assert.equal(restored.refundRequests.get(id).status, 'PENDING_APPROVAL');
    assert.deepEqual(writes, []);
  });
}

for (const reboot of [false, true]) {
  test('审批发布前失败后立即执行不得派款，' + (reboot ? '重启后' : '同进程') + '重新审批才可执行', async t => {
    const ctx = approvalScenario(t);
    const { store, order, writes } = ctx;
    const id = (await ctx.create()).body.data.refund_request.id;
    const req = store.refundRequests.get(id);
    // 审计数组到达容量时写入会淘汰最早一条，失败后也必须恢复被淘汰的记录。
    if (reboot) {
      while (store.auditEvents.length < 2000) {
        store.auditEvents.push({ id: 'prior-' + store.auditEvents.length, action: 'PRIOR' });
      }
      store.flushSnapshotStrictSync();
    }
    const before = structuredClone({ req, audit: store.auditEvents });
    const disk = fs.readFileSync(store.snapshotPath);
    store._persistFaultInject = 'tmp_fsync';
    assertStorageFailure(await ctx.approve(id));
    // 先撤掉故障再立即执行，避免第二次落盘失败掩盖越权派款。
    store._persistFaultInject = null;
    const immediate = await ctx.execute(id);
    assert.deepEqual(writes, []);
    assert.equal(immediate.status, 409);
    assert.equal(store.refundRequests.get(id), req);
    assert.deepEqual({ req, audit: store.auditEvents }, before);
    assert.equal(store._snapshotFlushTimer, null);
    assert.ok(disk.equals(fs.readFileSync(store.snapshotPath)));
    assert.equal(store.financeOperations.size, 0);
    assert.equal(order.payment_state, 'PAID');

    const current = reboot ? ctx.restart() : ctx;
    const pending = current.store.refundRequests.get(id);
    assert.equal(pending.status, 'PENDING_APPROVAL');
    assert.equal(pending.approved_by, null);
    assert.equal(pending.approved_at, null);
    assert.equal(requestAudits(current.store, 'REFUND_REQUEST_APPROVED', id).length, 0);
    assert.equal((await current.execute(id)).status, 409);
    assert.deepEqual(writes, []);
    assert.equal((await current.approve(id)).status, 200);
    assert.equal(pending.approved_by, ctx.reviewerId);
    assert.equal(requestAudits(current.store, 'REFUND_REQUEST_APPROVED', id).length, 1);
    assert.equal(persistedRefund(current.store, order.id, id).request.status, 'APPROVED');
    assert.equal((await current.execute(id)).status, 200);
    assert.equal((await current.execute(id)).status, 200);
    assert.deepEqual(writes, [buildRefundEventKey(order.id)]);
  });
}

for (const approval of [false, true]) {
  test((approval ? '审批' : '创建') + '退款发布后故障冻结写入，重启核实原申请后方能继续', async t => {
    const ctx = approvalScenario(t);
    const { store, order, writes } = ctx;
    if (approval) assert.equal((await ctx.create()).status, 202);
    store._persistFaultInject = 'dir_fsync';
    assertStorageFailure(approval ? await ctx.approve([...store.refundRequests.keys()][0]) : await ctx.create(), true);
    assert.equal(store.storageCommitUnknown, true);
    const [req] = store.refundRequests.values();
    const id = req.id;
    const expected = approval ? 'APPROVED' : 'PENDING_APPROVAL';
    assert.equal(req.status, expected);
    assert.equal(persistedRefund(store, order.id, id).request.status, expected);
    assert.deepEqual(store.idsForUser('refundRequests', order.cloud_user_id), new Set([id]));
    assertStorageFailure(await ctx.execute(id), true);
    assertStorageFailure(await ctx.approve(id), true);
    assertStorageFailure(await ctx.create(), true);
    await assert.rejects(ctx.app.financeService.executeRefundRequest({ requestId: id, actorRef: ctx.reviewerId }),
      { code: 'STORAGE_COMMIT_UNKNOWN' });
    assert.deepEqual(writes, []);
    assert.equal(store.financeOperations.size, 0);
    assert.equal(store._snapshotFlushTimer, null);

    const restored = ctx.restart();
    assert.equal(restored.store.storageCommitUnknown, false);
    assert.equal(restored.store.refundRequests.get(id).status, expected);
    assert.deepEqual(restored.store.idsForUser('refundRequests', order.cloud_user_id), new Set([id]));
    assert.equal(requestAudits(restored.store, 'REFUND_REQUEST_CREATED', id).length, 1);
    assert.equal(requestAudits(restored.store, 'REFUND_REQUEST_APPROVED', id).length, approval ? 1 : 0);
    assert.equal((await restored.create()).status, 409);
    assert.equal((await restored.approve(id)).status, approval ? 409 : 200);
    assert.equal((await restored.execute(id)).status, 200);
    assert.deepEqual(writes, [buildRefundEventKey(order.id)]);
  });
}

for (const [label, approved, change, expected, status] of [
  ['审批前过期', false, req => { req.expires_at = new Date(0).toISOString(); }, 409, 'EXPIRED'],
  ['审批前申请人停用', false, (req, store) => { store.users.get(req.created_by).status = 'DISABLED'; }, 403, 'FAILED'],
  ['执行前过期', true, req => { req.expires_at = new Date(0).toISOString(); }, 409, 'EXPIRED'],
  ['执行前订单变化', true, (req, store, order) => { order.price_micropeach++; }, 409, 'FAILED']
]) {
  test(label + '时状态变更发布失败，保留原记录且重试仍拒绝派款', async t => {
    const { store, order, create, approve, execute, writes } = approvalScenario(t);
    const id = (await create()).body.data.refund_request.id;
    if (approved) assert.equal((await approve(id)).status, 200);
    const req = store.refundRequests.get(id);
    change(req, store, order);
    store.flushSnapshotStrictSync();
    const before = structuredClone(req);
    const submit = approved ? execute : approve;
    store._persistFaultInject = 'tmp_fsync';
    assertStorageFailure(await submit(id));
    assert.deepEqual(req, before);
    assert.deepEqual(persistedRefund(store, order.id, id).request, before);
    store._persistFaultInject = null;
    assert.equal((await submit(id)).status, expected);
    assert.equal(req.status, status);
    assert.equal(persistedRefund(store, order.id, id).request.status, status);
    assert.equal(store.financeOperations.size, 0);
    assert.deepEqual(writes, []);
  });
}

function assertRefundExpired(ctx, id, response, approved) {
  assert.equal(response.status, 409);
  assert.equal(response.body.ok, false);
  assert.equal(response.body.error.code, 'CONFLICT');
  assert.deepEqual(ctx.writes, []);
  const { store, order } = ctx;
  const req = store.refundRequests.get(id);
  assert.equal(req.status, 'EXPIRED');
  assert.equal(req.executed_at, null);
  assert.equal(req.approved_by, approved ? ctx.reviewerId : null);
  assert.equal(requestAudits(store, 'REFUND_REQUEST_APPROVED', id).length, approved ? 1 : 0);
  assert.equal(store.financeOperations.size, 0);
  const disk = persistedRefund(store, order.id, id);
  assert.deepEqual(disk.request, req);
  assert.equal(disk.order.payment_state, 'PAID');
  assert.equal(disk.op, undefined);
  assert.equal(disk.audits.length, 0);
}

for (const approved of [false, true]) {
  const action = approved ? '首次执行' : '审批';
  test('退款' + action + '恰好到达有效期上界返回 409，零派款且可重新申请', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2032, 0, 1) });
    const ctx = approvalScenario(t);
    const created = (await ctx.create()).body.data.refund_request;
    const expires = Date.parse(created.expires_at);
    assert.equal(expires, Date.now() + 24 * 3600 * 1000);
    t.mock.timers.setTime(expires - 1);
    // 重新签发会话，避免令牌到期掩盖退款有效期判断。
    const current = { ...ctx, ...ctx.restart() };
    if (approved) assert.equal((await current.approve(created.id)).status, 200);
    t.mock.timers.setTime(expires);
    const response = await (approved ? current.execute : current.approve)(created.id);
    assertRefundExpired(current, created.id, response, approved);
    assert.equal((await current.execute(created.id)).status, 409);
    assert.equal((await current.create()).status, 202);
    assert.deepEqual(ctx.writes, []);
  });

  test('退款' + action + '在同进程恢复快照期间到期，不能按原请求时间放款', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2032, 0, 1) });
    const ctx = approvalScenario(t);
    const { id } = (await ctx.create()).body.data.refund_request;
    if (approved) assert.equal((await ctx.approve(id)).status, 200);
    ctx.store.refundRequests.get(id).expires_at = new Date(Date.now() + 1).toISOString();
    ctx.store._persistFaultInject = 'verify_content';
    assert.throws(() => ctx.store.flushSnapshotStrictSync(), { code: 'STORAGE_COMMIT_UNKNOWN' });
    ctx.store._persistFaultInject = null;
    ctx.store.onPersistStage = stage => {
      if (stage === 'recovery_file_fsync') t.mock.timers.tick(1);
    };
    assertRefundExpired(ctx, id, await (approved ? ctx.execute : ctx.approve)(id), approved);
  });

  test('退款' + action + '等待订单锁期间恰好过期，不沿用入站时间放款', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2032, 0, 1) });
    const ctx = approvalScenario(t);
    const { id } = (await ctx.create()).body.data.refund_request;
    if (approved) assert.equal((await ctx.approve(id)).status, 200);
    ctx.store.refundRequests.get(id).expires_at = new Date(Date.now() + 1).toISOString();
    const service = ctx.app.financeService;
    const lock = service.withOrderLock.bind(service);
    const queued = Promise.withResolvers();
    let response;
    await lock(ctx.order.id, async () => {
      t.mock.method(service, 'withOrderLock', (key, work) => {
        const waiting = lock(key, work);
        queued.resolve();
        return waiting;
      });
      response = (approved ? ctx.execute : ctx.approve)(id);
      assert.equal(await Promise.race([queued.promise.then(() => true), response.then(() => false)]), true);
      t.mock.timers.tick(1);
    });
    assertRefundExpired(ctx, id, await response, approved);
  });

  test('退款' + action + '拒绝无效截止时间，零派款', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2032, 0, 1) });
    const ctx = approvalScenario(t);
    for (const invalid of ['无效时间', null, '2032-02-30T00:00:00.000Z', '2032-02-01T00:00:00']) {
      const id = (await ctx.create()).body.data.refund_request.id;
      if (approved) assert.equal((await ctx.approve(id)).status, 200);
      ctx.store.refundRequests.get(id).expires_at = invalid;
      ctx.store.flushSnapshotStrictSync();
      assertRefundExpired(ctx, id, await (approved ? ctx.execute : ctx.approve)(id), approved);
    }
  });
}

test('创建新退款与审批、派发共用截止判断，坏时间不能长期占用原订单', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2032, 0, 1) });
  const ctx = approvalScenario(t);
  const id = (await ctx.create()).body.data.refund_request.id;
  ctx.store.refundRequests.get(id).expires_at = '无效时间';
  assert.equal((await ctx.create()).status, 202);
  assert.equal(persistedRefund(ctx.store, ctx.order.id, id).request.status, 'EXPIRED');
  assert.deepEqual(ctx.writes, []);
});
