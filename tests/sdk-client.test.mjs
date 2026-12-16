import test from "node:test";
import assert from "node:assert/strict";
import { CampusCloudClient } from "../packages/sdk-ts/src/index.mjs";

function clientWithResponse(baseUrl, body = { ok: true }, status = 200) {
  const calls = [];
  const client = new CampusCloudClient({
    baseUrl,
    async fetchImpl(url, { method, body: payload }) {
      calls.push([method, url, payload === undefined ? null : JSON.parse(payload)]);
      return { status, json: async () => body };
    }
  });
  return { client, calls };
}

test("内置方法按现行路由发出请求，保留代理子目录且不重复添加 API 前缀", async () => {
  const root = "https://campus.invalid/cloud";
  for (const suffix of ["", "/", "/api/", "/api/v1"]) {
    const { client, calls } = clientWithResponse(root + suffix);
    const parcel = { tracking_number: "SF12345678" };
    await client.getHealth();
    await client.startOidcLogin({ locale: "zh-CN" });
    await client.exchangeAppTicket({});
    await client.getWalletSummary();
    await client.listReservationOrders();
    await client.listParcels();
    await client.upsertParcel(parcel);
    await client.listPlugins();
    assert.deepEqual(calls, [
      ["GET", root + "/healthz", null],
      ["POST", root + "/api/v1/auth/mobile/start", { locale: "zh-CN" }],
      ["POST", root + "/api/v1/auth/mobile/exchange", {}],
      ["GET", root + "/api/v1/me/wallet", null],
      ["GET", root + "/api/v1/me/orders", null],
      ["GET", root + "/api/v1/parcels", null],
      ["POST", root + "/api/v1/parcels/imports", parcel],
      ["GET", root + "/api/v1/plugins/registry", null]
    ]);
  }
});

test("本人账单只按完整订单编号匹配，保留退还金额和请求标识", async () => {
  const order = { id: "order-1", payment_state: "REFUNDED", refund_amount_micropeach: 10 };
  const body = {
    ok: true, code: "ORDERS_LISTED", request_id: "list-test", meta: { request_id: "list-test" },
    data: { orders: [{ id: "order-11" }, order] }
  };
  const { client, calls } = clientWithResponse("/api", body);
  const found = await client.getReservationOrder("order-1");
  assert.deepEqual(found.data, order);
  const missing = await client.getReservationOrder("order");
  assert.equal(missing.status, 404);
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "NOT_FOUND");
  assert.equal(missing.data, undefined);
  assert.equal(missing.meta.request_id, body.request_id);
  assert.deepEqual(calls, Array(2).fill(["GET", "/api/v1/me/orders", null]));
});

test("查单保留服务失败，异常响应不能误报订单不存在", async () => {
  const body = { ok: false, code: "UNAVAILABLE", error: { retryable: true } };
  const failed = clientWithResponse("", body, 503);
  assert.deepEqual(await failed.client.getReservationOrder("order-1"), { status: 503, ...body });
  const malformed = clientWithResponse("", { ok: true, data: {} });
  await assert.rejects(malformed.client.getReservationOrder("order-1"), /缺少订单列表/);
});

test("旧下单方法在本地拒绝，不发起任何预约或账务请求", async () => {
  const { client, calls } = clientWithResponse("/api/");
  await assert.rejects(client.createReservationOrder({}, "unused"), /不支持直接创建预约订单/);
  assert.deepEqual(calls, []);
});
