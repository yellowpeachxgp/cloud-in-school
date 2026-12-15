import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";
import { buildRefundEventKey } from "../packages/finance/src/index.mjs";

// 只使用注入的内存账本。沿用撤权前签发的会话，请求体中的身份不能代替当前角色。
function fixture() {
  const writes = [];
  const reads = [];
  const bridge = {
    async adjustBalanceIdempotent({ eventKey }) {
      writes.push(eventKey);
      return { ok: true };
    },
    async queryOperationResult(key) {
      reads.push(key);
      return { outcome: "UNKNOWN" };
    }
  };
  const app = createCampusCloudApp({
    financeBridge: bridge, requireAdminAccess: false, redisEnabled: false,
    storeOptions: { adminSsoSubjects: [] }
  });
  const { store, identity, financeService: service } = app;
  function account(subject, roles) {
    const user = store.findOrCreateCloudUser({ issuer: identity.expectedIssuer, subject, role: "member" });
    store.setUserRoles(user.id, roles);
    const session = identity.issueDeviceSession(user, "财务撤权隔离回归");
    return {
      id: user.id,
      post: (path, body = {}) => app.inject({
        method: "POST", url: "/api/v1/admin/" + path, body,
        headers: { authorization: "Bearer " + session.access_token }
      }),
      revoke: () => store.setUserRoles(user.id, ["ADMIN"])
    };
  }
  const buyer = account("buyer", []);
  const initiator = account("initiator", ["ADMIN", "FINANCE_OPERATOR"]);
  const reviewer = account("reviewer", ["FINANCE_OPERATOR"]);
  const executor = account("executor", ["ADMIN", "FINANCE_OPERATOR"]);
  const owner = account("owner", ["PLATFORM_OWNER"]);
  const order = {
    id: randomUUID(), cloud_user_id: buyer.id, school_result: "CONFIRMED",
    payment_state: "PAID", price_micropeach: 15001, paid_at: new Date().toISOString()
  };
  store.reservationOrders.set(order.id, order);
  const path = "orders/" + order.id + "/";
  const body = { amount_micropeach: 5001, reason: "隔离账本核对" };
  async function request() {
    const response = await initiator.post(path + "refund-requests", body);
    assert.equal(response.status, 202);
    return store.refundRequests.get(response.body.data.refund_request.id);
  }
  async function approved() {
    const req = await request();
    assert.equal((await reviewer.post("refund-requests/" + req.id + "/approve")).status, 200);
    assert.equal(req.status, "APPROVED");
    return req;
  }
  return { store, service, bridge, writes, reads, initiator, reviewer, executor, owner, order, path, body, request, approved };
}

test("撤销财务权限后仍持有管理权限或旧角色的账号不能从任何入口创建退款", async () => {
  const { store, service, initiator, order, path, body, writes } = fixture();
  initiator.revoke();
  for (const roles of [["ADMIN"], ["FINANCE"], ["ADMIN", "FINANCE"]]) {
    store.setUserRoles(initiator.id, roles);
    for (const action of ["quick-refund", "refund", "refund-requests"]) {
      assert.equal((await initiator.post(path + action, body)).status, 403);
    }
    await assert.rejects(service.createRefundRequest({
      orderId: order.id, amountMicropeach: body.amount_micropeach, actorRef: initiator.id
    }), { code: "FORBIDDEN" });
  }
  // 旧标签与当前授权不一致时，不能靠账号标签恢复财务权限。
  store.users.get(initiator.id).role = "admin";
  assert.equal((await initiator.post(path + "quick-refund", body)).status, 403);
  assert.equal(store.refundRequests.size, 0);
  assert.equal(store.financeOperations.size, 0);
  assert.deepEqual(writes, []);
});

test("审批时重新检查双方，已撤权的复核人不能写入，失权的申请人不能继续流转", async () => {
  const { request, initiator, reviewer, owner, service, writes } = fixture();
  const req = await request();
  const path = "refund-requests/" + req.id + "/approve";
  reviewer.revoke();
  assert.equal((await reviewer.post(path, { approverRef: owner.id })).status, 403);
  await assert.rejects(service.approveRefundRequest({
    requestId: req.id, approverRef: reviewer.id
  }), { code: "FORBIDDEN" });
  assert.equal(req.status, "PENDING_APPROVAL");
  assert.equal(req.approved_by, null);
  initiator.revoke();
  assert.equal((await owner.post(path)).status, 403);
  assert.equal(req.status, "FAILED");
  assert.equal(req.result_error, "APPROVER_ROLE_LOST");
  assert.deepEqual(writes, []);
});

for (const [party, label] of [["initiator", "申请人"], ["reviewer", "复核人"]]) {
  test("首次执行前" + label + "只保留管理员权限，不能发出退款或通过重试恢复", async () => {
    const ctx = fixture();
    const req = await ctx.approved();
    ctx[party].revoke();
    const path = "refund-requests/" + req.id + "/execute";
    assert.equal((await ctx.executor.post(path)).status, 403);
    assert.equal(req.status, "FAILED");
    assert.equal(req.result_error, "APPROVER_ROLE_LOST");
    assert.equal((await ctx.owner.post(path)).status, 409);
    assert.equal(ctx.order.payment_state, "PAID");
    assert.equal(ctx.store.financeOperations.size, 0);
    assert.deepEqual(ctx.writes, []);
    assert.deepEqual(ctx.reads, []);
  });
}

test("等订单锁期间撤销独立执行人权限，保留审批结果给其他有权人员执行", async () => {
  const { approved, service, executor, owner, order, writes } = fixture();
  const req = await approved();
  let waiting;
  await service.withOrderLock(order.id, async () => {
    waiting = service.executeRefundRequest({ requestId: req.id, actorRef: executor.id });
    executor.revoke();
  });
  await assert.rejects(waiting, { code: "FORBIDDEN" });
  assert.equal(req.status, "APPROVED");
  assert.deepEqual(writes, []);
  const path = "refund-requests/" + req.id + "/execute";
  assert.equal((await owner.post(path)).status, 200);
  assert.equal(req.status, "REFUNDED");
  assert.deepEqual(writes, [buildRefundEventKey(order.id)]);
  await assert.rejects(service.executeRefundRequest({ requestId: req.id, actorRef: executor.id }), { code: "FORBIDDEN" });
  assert.equal((await owner.post(path)).status, 200);
  assert.equal(writes.length, 1);
});

test("手动补扣等待订单锁期间撤权，禁止创建资金流水", async () => {
  const { service, executor, order, store, writes } = fixture();
  order.payment_state = "DEBIT_PENDING";
  let waiting;
  await service.withOrderLock(order.id, async () => {
    waiting = service.executeDebitForOrder(order.id, Date.now(), executor.id);
    executor.revoke();
  });
  await assert.rejects(waiting, { code: "FORBIDDEN" });
  assert.equal(order.payment_state, "DEBIT_PENDING");
  assert.equal(store.financeOperations.size, 0);
  assert.deepEqual(writes, []);
});
