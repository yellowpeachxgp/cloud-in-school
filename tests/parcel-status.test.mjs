import test from "node:test";
import assert from "node:assert/strict";
import { ParcelHubService } from "../packages/parcel-hub/src/index.mjs";
import { createSyncRoutes } from "../apps/api/src/routes/sync.mjs";

const input = { cloudUserId: "student-a", trackingNumber: "SF12345678" };

test("重建服务按用户和规范化运单号复用包裹，高优先级旧消息也不能撤销已取件", () => {
  const store = { parcels: new Map() };
  const hub = new ParcelHubService(store, {});
  const picked = hub.upsertParcel({ ...input, status: "PICKED_UP" });
  const other = hub.upsertParcel({ ...input, cloudUserId: "student-b" });
  const restored = structuredClone(store);
  restored.parcels.get(picked.id).tracking_number = "sf-12345678";
  const next = new ParcelHubService(restored, {});
  for (const providerId of ["parcel.manual", "parcel.campus-station"]) {
    const updated = next.upsertParcel({ ...input, providerId, status: "IN_TRANSIT", itemTitle: "教材" });
    assert.equal(updated.id, picked.id);
    assert.equal(updated.status, "PICKED_UP");
    assert.deepEqual(updated.field_provenance.status, picked.field_provenance.status);
    assert.equal(updated.item_title, "教材");
  }
  const ready = next.upsertParcel({ ...input, cloudUserId: "student-b", status: "READY_FOR_PICKUP" });
  assert.equal(ready.id, other.id);
  assert.equal(ready.status, "READY_FOR_PICKUP");
  assert.equal(restored.parcels.size, 2);
});

test("重建索引跳过无效单号，保留全部历史重复记录并优先复用已取件记录", () => {
  const store = { parcels: new Map() };
  const picked = new ParcelHubService(store, {}).upsertParcel({ ...input, status: "PICKED_UP" });
  const stale = { ...structuredClone(picked), id: "older", status: "IN_TRANSIT" };
  const invalid = { ...structuredClone(picked), id: "invalid", tracking_number: "" };
  for (const rows of [[picked, stale, invalid], [invalid, stale, picked]]) {
    const restored = { parcels: new Map(rows.map(row => [row.id, structuredClone(row)])) };
    const hub = new ParcelHubService(restored, {});
    assert.deepEqual([...restored.parcels.values()], rows);
    const result = hub.upsertParcel({ ...input, status: "READY_FOR_PICKUP" });
    assert.equal(result.id, picked.id);
    assert.equal(result.status, "PICKED_UP");
    assert.equal(restored.parcels.size, rows.length);
    assert.deepEqual(restored.parcels.get(stale.id), stale);
  }
});

test("快照按编号标记取件后，迟到的导入、单号更新和编号更新均不回退状态", async () => {
  const store = { parcels: new Map(), users: new Map(), recordsForUser: () => [] };
  const parcelHub = new ParcelHubService(store, {});
  const parcel = parcelHub.upsertParcel(input);
  const push = createSyncRoutes({
    store, parcelHub,
    reservationEngine: { assertUserReservationsPersisted() {} },
    syncUserToSso: async () => {},
    buildUserSyncSnapshot: async cloudUserId => ({ parcels: parcelHub.listUserParcels(cloudUserId) })
  }).find(route => route.operationId === "pushUserSyncSnapshot");
  async function sync(body) {
    const response = await push.handler({ auth: { cloudUserId: input.cloudUserId }, body, nowMs: 0 });
    assert.equal(response.status, 200);
    assert.equal(response.data.parcels.length, 1);
    assert.equal(response.data.parcels[0].status, "PICKED_UP");
  }
  await sync({ parcel_status_updates: [{ parcel_id: parcel.id, status: "PICKED_UP" }] });
  await sync({ parcel_upserts: [{ tracking_number: input.trackingNumber, status: "READY_FOR_PICKUP" }] });
  await sync({ parcel_status_updates: [{ tracking_number: input.trackingNumber, status: "IN_TRANSIT" }] });
  await sync({ parcel_status_updates: [{ parcel_id: parcel.id, status: "EXCEPTION" }] });
});

test("重启后按规范单号更新历史包裹，不影响同号的其他用户", async () => {
  const store = { parcels: new Map(), users: new Map(), recordsForUser: () => [] };
  const old = new ParcelHubService(store, {});
  old.upsertParcel(input).tracking_number = "sf-12345678";
  const other = old.upsertParcel({ ...input, cloudUserId: "student-b", status: "IN_TRANSIT" });
  const parcelHub = new ParcelHubService(store, {});
  const push = createSyncRoutes({
    store, parcelHub,
    reservationEngine: { assertUserReservationsPersisted() {} },
    syncUserToSso: async () => {},
    buildUserSyncSnapshot: async cloudUserId => ({ parcels: parcelHub.listUserParcels(cloudUserId) })
  }).find(route => route.operationId === "pushUserSyncSnapshot");
  async function sync(body) {
    const response = await push.handler({ auth: { cloudUserId: input.cloudUserId }, body, nowMs: 0 });
    assert.equal(response.status, 200);
    assert.equal(response.data.parcels.length, 1);
    assert.equal(response.data.parcels[0].status, "PICKED_UP");
  }
  await sync({ parcel_status_updates: [{ tracking_number: input.trackingNumber, status: "PICKED_UP" }] });
  assert.equal(other.status, "IN_TRANSIT");
});
