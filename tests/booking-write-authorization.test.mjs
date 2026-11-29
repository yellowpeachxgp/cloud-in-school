import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";
import { scanDueScheduleEvents } from "../apps/scheduler/src/main.mjs";
import { ContractError } from "../packages/contracts/src/index.mjs";
import { HautLibraryProvider } from "../packages/school-spi/src/index.mjs";
import {
  syntheticProviderWriteContext,
  syntheticSchoolAuthorization
} from "./helpers/school-booking-authorization.mjs";

const targetDate = "2030-01-02";
const fireAt = Date.parse(`${targetDate}T09:00:00+08:00`);

async function prepareBooking(t, integration, extraPlan = {}) {
  let nowMs = fireAt - 60 * 60_000;
  t.mock.method(Date, "now", () => nowMs);
  const outbound = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("预约权限测试禁止外部网络");
  });
  const schoolProvider = new HautLibraryProvider({ allowSandboxFallback: false });
  t.mock.method(schoolProvider, "parseCredentialBundle", () => ({
    isLiveCredential: true,
    raw_token: randomUUID()
  }));
  const prewarm = t.mock.method(schoolProvider, "prewarmJobTargetSeats", async () => null);
  t.mock.method(schoolProvider, "fetchActiveBookings", async () => []);
  t.mock.method(schoolProvider, "fetchLiveStudyRegions", async () => ({
    regions: [{ id: 1, region_name: "模拟阅览室" }]
  }));
  t.mock.method(schoolProvider, "fetchLiveRegionSeats", async () => ({
    seats: [{ id: 2, seat_name: "01", short_name: "01" }],
    start_full: `${targetDate} 09:00:00`,
    end_full: `${targetDate} 18:00:00`
  }));
  const providerEntry = t.mock.method(schoolProvider, "executeMockOrAuthorizedCreate");
  const candidate = t.mock.method(schoolProvider, "submitCandidateSeatAndVerify");
  const write = t.mock.method(schoolProvider, "wslibGetJson", async () => {
    throw new Error("合成写入探针收到意外调用");
  });

  const app = createCampusCloudApp({ schoolProvider, requireAdminAccess: false });
  if (integration) app.store.schoolIntegrations.set("haut", integration);
  const user = app.store.findOrCreateCloudUser({
    issuer: "https://test.invalid",
    subject: "synthetic-booking-user"
  });
  app.financeBridge.setSandboxBalance(user.id, 50_000);
  const session = app.identity.issueDeviceSession(user, "合成测试设备", null, 1, nowMs);
  const headers = { authorization: `Bearer ${session.access_token}` };
  const post = (url, body) => app.inject({ method: "POST", url, body, headers, nowMs });
  const consent = await post("/api/v1/me/consents", { school_id: "haut" });
  assert.equal(consent.status, 201);
  const consentId = consent.body.data.id;
  const binding = await post("/api/v1/school-bindings", {
    school_id: "haut", student_no: "2030000101", consent_id: consentId
  });
  assert.equal(binding.status, 201);
  const bindingId = binding.body.data.id;
  const complete = await post(`/api/v1/school-bindings/${bindingId}/complete`, {
    consent_id: consentId, delegated_secret: randomUUID()
  });
  assert.equal(complete.status, 200);
  const created = await post("/api/v1/reservation-plans", {
    school_binding_id: bindingId,
    consent_id: consentId,
    target_local_date: targetDate,
    target_local_time: "09:00:00",
    area_name: "模拟阅览室",
    candidate_seats: ["01"],
    ...extraPlan
  });
  assert.equal(created.status, 201);
  const job = app.store.reservationJobs.get(created.body.data.job_id);
  const plan = app.store.reservationPlans.get(job.plan_id);
  return {
    app, job, plan, schoolProvider, providerEntry, candidate, prewarm, write, outbound,
    binding: app.store.schoolBindings.get(bindingId),
    consent: app.store.consents.get(consentId),
    scan(ms) {
      nowMs = ms;
      return scanDueScheduleEvents(app, nowMs);
    },
    runFire(ms = fireAt) {
      nowMs = ms;
      return app.reservationEngine.runScheduleEvent(job.id, "FIRE", nowMs);
    },
    executeNow() {
      nowMs = fireAt;
      return post(`/api/v1/reservation-jobs/${job.id}/execute-now`, {});
    }
  };
}

function expectNoSchoolWrite(fixture) {
  assert.equal(fixture.write.mock.callCount(), 0);
  assert.equal(fixture.outbound.mock.callCount(), 0);
  assert.equal(fixture.app.store.schoolReservations.size, 0);
  assert.equal(fixture.app.store.reservationOrders.size, 0);
  assert.equal(fixture.app.store.financeOperations.size, 0);
  assert.equal(fixture.job.external_execution_state, "NOT_DISPATCHED");
}

test("W0-11 学校许可不完整时，三阶段保持只读且 FIRE 与重跑均不进入学校写适配器", async (t) => {
  const cases = [
    ["默认配置", undefined],
    ["旧审批只有引用", syntheticSchoolAuthorization({
      capability_status: undefined, authorization_expires_at: undefined
    })],
    ["校方许可为空白", syntheticSchoolAuthorization({ authorization_evidence_ref: " " })],
    ["审批为同一人", syntheticSchoolAuthorization({
      approver_primary_ref: "synthetic-reviewer", approver_secondary_ref: " Synthetic-Reviewer "
    })],
    ["许可已经过期", syntheticSchoolAuthorization({ authorization_expires_at: "2029-12-31T00:00:00Z" })],
    ["缺少显式熔断状态", syntheticSchoolAuthorization({ kill_switch: null })],
    ["学校或适配器归属不符", syntheticSchoolAuthorization({ provider_id: "synthetic-other-provider" })]
  ];
  for (const [label, integration] of cases) {
    await t.test(label, async (subtest) => {
      const fixture = await prepareBooking(subtest, integration);
      const { app, job, plan, prewarm, providerEntry, candidate } = fixture;
      assert.equal(job.capability, "MOCK_ONLY");
      await fixture.scan(fireAt - 30 * 60_000);
      await fixture.scan(fireAt - 5 * 60_000);
      assert.equal(job.state, "FINAL_CHECK_OK");
      assert.ok(prewarm.mock.callCount() >= 2);
      await fixture.scan(fireAt);
      await fixture.runFire(fireAt + 1_000);
      assert.deepEqual(app.store.eventsForJob(job.id).map(({ status }) => status), [
        "PRECHECK_OK", "FINAL_CHECK_OK", "FAILED"
      ]);
      assert.equal(job.last_error_code, "SCHOOL_PERMISSION_REQUIRED");
      assert.equal(providerEntry.mock.callCount(), 0);
      assert.equal(candidate.mock.callCount(), 0);
      assert.equal(app.store.reservationAttempts.size, 0);
      assert.equal(app.store.reservationPlans.get(plan.id), plan);
      expectNoSchoolWrite(fixture);
    });
  }
});

test("W0-11 立即执行与重跑均拒绝后续授权升级 Mock 计划，并兼容缺少摘要的旧计划", async (t) => {
  for (const legacy of [false, true]) {
    await t.test(legacy ? "旧任务缺少许可摘要" : "Mock 任务建单后补齐许可", async (subtest) => {
      const fixture = await prepareBooking(subtest, legacy ? syntheticSchoolAuthorization() : undefined);
      if (legacy) delete fixture.plan.school_authorization_digest;
      else fixture.app.store.schoolIntegrations.set("haut", syntheticSchoolAuthorization());
      const response = await fixture.executeNow();
      assert.equal(response.status, 200);
      assert.equal(response.body.data.job.last_error_code, "SCHOOL_PERMISSION_REQUIRED");
      await fixture.runFire(fireAt + 1_000);
      assert.equal(fixture.providerEntry.mock.callCount(), 0);
      expectNoSchoolWrite(fixture);
    });
  }
});

test("W0-11 初检和复检后撤权、授权到期或变更同意范围时，FIRE 与重跑写入为零", async (t) => {
  const cases = [
    ["撤销书面授权", ({ app }) => {
      app.store.schoolIntegrations.get("haut").authorization_evidence_ref = null;
    }, "SCHOOL_PERMISSION_REQUIRED"],
    ["许可在目标时刻到期", () => {}, "SCHOOL_PERMISSION_REQUIRED"],
    ["撤销托管凭据授权范围", ({ consent }) => {
      consent.scope_list = ["LIBRARY_SEAT_RESERVATION"];
    }, null],
    ["计划引用的策略版本变化", ({ plan }) => {
      plan.policy_version = "synthetic-older-policy";
    }, "SCHOOL_PERMISSION_REQUIRED"],
    ["校园账号绑定实体变更", ({ app, binding }) => {
      app.store.schoolBindings.set(binding.id, { ...binding, student_no: "2030000102" });
    }, null]
  ];
  for (const [label, change, errorCode] of cases) {
    await t.test(label, async (subtest) => {
      const integration = label === "许可在目标时刻到期"
        ? syntheticSchoolAuthorization({ authorization_expires_at: new Date(fireAt).toISOString() })
        : syntheticSchoolAuthorization();
      const fixture = await prepareBooking(subtest, integration);
      assert.equal(fixture.job.capability, "AUTHORIZED_AUTOMATION");
      await fixture.scan(fireAt - 30 * 60_000);
      await fixture.scan(fireAt - 5 * 60_000);
      change(fixture);
      await fixture.runFire();
      await fixture.runFire(fireAt + 1_000);
      if (errorCode) assert.equal(fixture.job.last_error_code, errorCode);
      else assert.equal(fixture.job.state, "CANCELLED");
      assert.equal(fixture.providerEntry.mock.callCount(), 0);
      assert.equal(fixture.app.store.reservationAttempts.size, 0);
      expectNoSchoolWrite(fixture);
    });
  }
});

test("W0-11 派发意图持久化时撤权，重查许可阻断写入并保留未发出的意图记录", async (t) => {
  const fixture = await prepareBooking(t, syntheticSchoolAuthorization());
  const { app, job, providerEntry, candidate } = fixture;
  const flush = app.store.flushSnapshotStrictSync.bind(app.store);
  t.mock.method(app.store, "flushSnapshotStrictSync", () => {
    flush();
    if (job.external_execution_state === "DISPATCH_INTENT") {
      app.store.schoolIntegrations.set("haut", syntheticSchoolAuthorization({
        approver_secondary_ref: "synthetic-primary"
      }));
    }
  });

  await fixture.runFire();
  assert.equal(job.last_error_code, "SCHOOL_PERMISSION_REQUIRED");
  assert.equal(providerEntry.mock.callCount(), 1);
  assert.equal(candidate.mock.callCount(), 1);
  const attempt = app.store.latestAttemptForJob(job.id);
  assert.equal(attempt.external_execution_state, "NOT_DISPATCHED");
  assert.ok(attempt.completed_at);
  app.store.schoolIntegrations.set("haut", syntheticSchoolAuthorization());
  await fixture.runFire(fireAt + 1_000);
  assert.equal(providerEntry.mock.callCount(), 1);
  expectNoSchoolWrite(fixture);
});

test("W0-11 School SPI 缺少当次授权校验时，即使有学校记录也拒绝派发", async (t) => {
  const fixture = await prepareBooking(t, syntheticSchoolAuthorization());
  const { job, plan, binding, schoolProvider, candidate } = fixture;
  await assert.rejects(
    schoolProvider.executeMockOrAuthorizedCreate({
      ...syntheticProviderWriteContext(job, plan),
      assertLiveWriteAuthorized: undefined,
      job,
      plan,
      binding,
      nowInstant: new Date(fireAt)
    }),
    { code: "SCHOOL_PERMISSION_REQUIRED" }
  );
  assert.equal(candidate.mock.callCount(), 0);
  expectNoSchoolWrite(fixture);
});

test("W0-11 会话更新期间撤销学校授权，候选座位重试不再派发", async (t) => {
  const fixture = await prepareBooking(t, syntheticSchoolAuthorization());
  const { app, job, schoolProvider, write, outbound } = fixture;
  write.mock.mockImplementation(async () => {
    throw new ContractError("SCHOOL_AUTH_EXPIRED", "合成适配器拒绝旧会话");
  });
  const reauthenticate = t.mock.method(schoolProvider, "authenticateHautSession", async () => {
    app.store.schoolIntegrations.get("haut").authorization_evidence_ref = null;
    return { rawToken: randomUUID() };
  });

  await fixture.runFire();
  await fixture.runFire(fireAt + 1_000);
  assert.equal(job.last_error_code, "SCHOOL_PERMISSION_REQUIRED");
  assert.equal(reauthenticate.mock.callCount(), 1);
  assert.equal(write.mock.callCount(), 1, "许可撤销之后的写入次数应为 0");
  assert.equal(outbound.mock.callCount(), 0);
  assert.equal(app.store.reservationOrders.size, 0);
});

test("W0-11 审批登记覆盖引用时，原学校许可仍不能用于旧计划", async (t) => {
  const fixture = await prepareBooking(t, syntheticSchoolAuthorization());
  const { app } = fixture;
  const owner = app.store.findOrCreateCloudUser({
    issuer: "https://test.invalid", subject: "synthetic-booking-admin", role: "owner"
  });
  const session = app.identity.issueDeviceSession(owner, "合成审批设备");
  const approval = await app.inject({
    method: "POST",
    url: "/api/v1/admin/schools/haut/authorization-approval",
    headers: { authorization: `Bearer ${session.access_token}` },
    body: {
      authorization_evidence_ref: "synthetic-unverified-evidence",
      secondary_approver_ref: "synthetic-new-reviewer"
    }
  });
  assert.equal(approval.status, 200);
  assert.equal(app.store.schoolIntegrations.get("haut").authorization_expires_at, null);
  await fixture.runFire();
  assert.equal(fixture.job.last_error_code, "SCHOOL_PERMISSION_REQUIRED");
  assert.equal(fixture.providerEntry.mock.callCount(), 0);
  expectNoSchoolWrite(fixture);
});
