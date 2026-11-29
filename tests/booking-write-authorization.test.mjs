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
const studentNo = "synthetic-student-a";
const opening = Date.parse(`${targetDate}T07:00:00+08:00`);
const closing = Date.parse(`${targetDate}T21:30:00+08:00`);

async function prepareBooking(t, integration, extraPlan = {}, initialClock = fireAt - 60 * 60_000) {
  let nowMs = initialClock;
  t.mock.method(Date, "now", () => nowMs);
  const outbound = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("预约权限测试禁止外部网络");
  });
  const schoolProvider = new HautLibraryProvider({ allowSandboxFallback: false, clockNow: () => nowMs });
  const initialSession = `${randomUUID()}.${randomUUID()}`;
  const subjectLookup = t.mock.method(schoolProvider, "validateWslibTokenOnline", async (raw) =>
    raw === initialSession ? { userNo: studentNo } : null
  );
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
  const request = (method, url, body) => app.inject({ method, url, body, headers, nowMs });
  const post = (url, body) => request("POST", url, body);
  const consent = await post("/api/v1/me/consents", { school_id: "haut" });
  assert.equal(consent.status, 201);
  const consentId = consent.body.data.id;
  const binding = await post("/api/v1/school-bindings", {
    school_id: "haut", student_no: studentNo, consent_id: consentId
  });
  assert.equal(binding.status, 201);
  const bindingId = binding.body.data.id;
  const completeBinding = (session) => post(`/api/v1/school-bindings/${bindingId}/complete`, {
    consent_id: consentId,
    delegated_secret: JSON.stringify({ student_no: studentNo, raw_token: session })
  });
  const complete = await completeBinding(initialSession);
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
    app, job, plan, schoolProvider, providerEntry, candidate, prewarm, write, outbound, subjectLookup,
    initialSession, request, post, completeBinding,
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
    setClock(ms) {
      nowMs = ms;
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
      assert.equal(plan.enabled, false);
      assert.equal(plan.user_intent_state, "NEEDS_RECONFIRMATION");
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
      decryptedSecret: fixture.initialSession,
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
  const authenticate = schoolProvider.authenticateHautSession.bind(schoolProvider);
  const reauthenticate = t.mock.method(schoolProvider, "authenticateHautSession", async (bundle, binding, options) => {
    if (bundle.raw_token) return authenticate(bundle, binding, options);
    app.store.schoolIntegrations.get("haut").authorization_evidence_ref = null;
    return { rawToken: randomUUID(), userInfo: { userNo: studentNo } };
  });

  await fixture.runFire();
  await fixture.runFire(fireAt + 1_000);
  assert.equal(job.last_error_code, "SCHOOL_PERMISSION_REQUIRED");
  assert.equal(reauthenticate.mock.calls.filter(({ arguments: [bundle] }) => !bundle.raw_token).length, 1);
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

test("W0-11 托管填写的主体和旧会话证明不能代替当前凭据的学校回查", async (t) => {
  for (const readback of [{ userName: "合成姓名" }, { userNo: "synthetic-student-b" }]) {
    await t.test(readback.userNo ? "真实返回主体冲突" : "真实返回主体缺失", async (subtest) => {
      const fixture = await prepareBooking(subtest, syntheticSchoolAuthorization());
      const { subjectLookup, binding, initialSession } = fixture;
      fixture.setClock(fireAt - 30 * 60_000);
      const escrowRef = binding.credential_ref;
      subjectLookup.mock.mockImplementation(async () => readback);
      const bindResult = await fixture.post("/api/v1/school-bindings/bind-live", {
        school_id: "haut", student_no: studentNo, raw_token: initialSession
      });
      assert.equal(bindResult.body.code, "SCHOOL_AUTH_EXPIRED");
      assert.equal(binding.credential_ref, escrowRef);

      await fixture.runFire();
      assert.equal(fixture.job.last_error_code, "SCHOOL_AUTH_EXPIRED");
      assert.equal(subjectLookup.mock.calls.at(-1).arguments[0], initialSession);
      assert.equal(fixture.candidate.mock.callCount(), 0);
      expectNoSchoolWrite(fixture);
    });
  }
});

test("W0-11 学校回查期间续签后，旧凭据停止派发且同学号计划保留次日任务", async (t) => {
  const fixture = await prepareBooking(t, syntheticSchoolAuthorization(), { repeat_days: 2 });
  const { app, job, plan, binding, subjectLookup, initialSession } = fixture;
  const previousRef = binding.credential_ref;
  const replacement = `${randomUUID()}.${randomUUID()}`;
  subjectLookup.mock.mockImplementation(async (raw) => {
    assert.equal(raw, initialSession);
    assert.equal((await fixture.completeBinding(replacement)).status, 200);
    return { userNo: studentNo };
  });
  await fixture.runFire();
  assert.notEqual(binding.credential_ref, previousRef);
  assert.equal(job.last_error_code, "SCHOOL_AUTH_EXPIRED");
  assert.equal(plan.user_intent_state, "ACTIVE");
  assert.equal(app.store.reservationJobs.get(job.next_job_id).state, "ARMED");
  expectNoSchoolWrite(fixture);
});

function attachConfirmedReceipt(fixture, { unknown = false } = {}) {
  const bookingId = randomUUID();
  const receipt = {
    id: randomUUID(), job_id: fixture.job.id, school_id: fixture.job.school_id, external_booking_id: bookingId,
    official_status: unknown ? "CANCEL_RESULT_UNKNOWN" : "CONFIRMED", confirmed_official_status: "CONFIRMED",
    confirmed_booking_evidence: { external_booking_id: bookingId, evidence_sha256: "synthetic-evidence" }
  };
  Object.assign(fixture.job, {
    state: unknown ? "CANCEL_RESULT_UNKNOWN" : "CONFIRMED",
    external_booking_id: bookingId,
    external_execution_state: "SCHOOL_CONFIRMED",
    school_cancellation_state: unknown ? "CANCEL_RESULT_UNKNOWN" : "NOT_REQUESTED"
  });
  fixture.app.store.schoolReservations.set(fixture.job.id, receipt);
  return receipt;
}

test("W0-11 无校方写许可时，历史退座保留回执并交给官方渠道处理", async (t) => {
  const cases = [
    ["默认配置", undefined, () => {}],
    ["建单记录 MOCK_ONLY", syntheticSchoolAuthorization(), ({ job }) => { job.capability = "MOCK_ONLY"; }],
    ["校方许可已撤销", syntheticSchoolAuthorization(), ({ app }) => {
      app.store.schoolIntegrations.get("haut").authorization_evidence_ref = null;
    }],
    ["校方熔断开启", syntheticSchoolAuthorization(), ({ app }) => {
      app.store.schoolIntegrations.get("haut").kill_switch = true;
    }],
    ["旧退座结果待核对", undefined, () => {}, true]
  ];
  for (const [name, integration, change, unknown] of cases) {
    await t.test(name, async (subtest) => {
      const fixture = await prepareBooking(subtest, integration);
      const receipt = attachConfirmedReceipt(fixture, { unknown });
      const cancelProvider = subtest.mock.method(fixture.schoolProvider, "cancelLiveSeatBooking");
      change(fixture);
      fixture.setClock(fireAt);
      const url = `/api/v1/reservation-jobs/${fixture.job.id}/cancel-seat`;
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await fixture.post(url, {});
        assert.equal(result.status, 200);
        assert.equal(result.body.data.live_cancel.school_cancellation_state,
          unknown ? "CANCEL_RESULT_UNKNOWN" : "MANUAL_ACTION_REQUIRED");
        assert.equal(result.body.data.live_cancel.bookingId, receipt.external_booking_id);
      }
      const read = await fixture.request("GET", "/api/v1/schools/haut/library/live-regions");
      assert.equal(read.status, 200);
      assert.equal(cancelProvider.mock.callCount(), 0);
      assert.equal(fixture.write.mock.callCount(), 0);
      assert.equal(fixture.outbound.mock.callCount(), 0);
      assert.equal(receipt.confirmed_booking_evidence.external_booking_id, receipt.external_booking_id);
    });
  }
});

test("W0-11 退座重登跨过窗口上界时，保留之前请求并拒绝重试与签退", async (t) => {
  const fixture = await prepareBooking(t, syntheticSchoolAuthorization(),
    { target_local_time: "21:29:59" }, closing - 10 * 60_000);
  const { schoolProvider, write, job } = fixture;
  const receipt = attachConfirmedReceipt(fixture);
  write.mock.mockImplementation(async () => ({ code: 401 }));
  const authenticate = schoolProvider.authenticateHautSession.bind(schoolProvider);
  t.mock.method(schoolProvider, "authenticateHautSession", async (bundle, binding, options) => {
    if (bundle.raw_token) return authenticate(bundle, binding, options);
    fixture.setClock(closing);
    return { rawToken: randomUUID(), userInfo: { userNo: studentNo } };
  });
  fixture.setClock(closing - 1);
  const result = await fixture.post(`/api/v1/reservation-jobs/${job.id}/cancel-seat`, {});
  assert.equal(result.status, 200);
  assert.equal(result.body.data.live_cancel.school_cancellation_state, "CANCEL_RESULT_UNKNOWN");
  assert.equal(write.mock.callCount(), 1);
  assert.equal(receipt.confirmed_booking_evidence.external_booking_id, receipt.external_booking_id);
  assert.equal(fixture.outbound.mock.callCount(), 0);
});

test("W0-11 历史退座的当前会话主体不符时，零写入并保留官方回执", async (t) => {
  const fixture = await prepareBooking(t, syntheticSchoolAuthorization());
  const receipt = attachConfirmedReceipt(fixture);
  fixture.subjectLookup.mock.mockImplementation(async () => ({ userNo: "synthetic-student-b" }));
  fixture.setClock(fireAt);
  const result = await fixture.post(`/api/v1/reservation-jobs/${fixture.job.id}/cancel-seat`, {});
  assert.equal(result.status, 200);
  assert.equal(result.body.data.live_cancel.school_cancellation_state, "MANUAL_ACTION_REQUIRED");
  assert.equal(fixture.write.mock.callCount(), 0);
  assert.equal(fixture.outbound.mock.callCount(), 0);
  assert.equal(receipt.official_status, "CONFIRMED");
});

test("W0-11 预约写入包含窗口下界，上界到达后只有已发送的预约可回查确认", async (t) => {
  await t.test("当前时钟早于窗口下界", async (subtest) => {
    const fixture = await prepareBooking(subtest, syntheticSchoolAuthorization(),
      { target_local_time: "07:00:00" }, opening - 60 * 60_000);
    fixture.setClock(opening - 1);
    await fixture.app.reservationEngine.runScheduleEvent(fixture.job.id, "FIRE", opening);
    assert.equal(fixture.job.last_error_code, "BOOKING_WINDOW_CLOSED");
    assert.equal(fixture.providerEntry.mock.callCount(), 0);
    expectNoSchoolWrite(fixture);
  });
  for (const [name, targetTime, dispatchAt] of [
    ["窗口下界可以派发", "07:00:00", opening],
    ["窗口上界前一毫秒可以派发", "21:29:59", closing - 1]
  ]) {
    await t.test(name, async (subtest) => {
      const fixture = await prepareBooking(subtest, syntheticSchoolAuthorization(),
        { target_local_time: targetTime }, opening - 60 * 60_000);
      const bookingId = randomUUID();
      fixture.write.mock.mockImplementation(async () => {
        fixture.setClock(closing);
        return { code: 200, bookingid: bookingId };
      });
      subtest.mock.method(fixture.schoolProvider, "fetchActiveBookings", async () =>
        fixture.write.mock.callCount() ? [{
          bookingId, seatId: 2, seatName: "01", regionId: 1, regionName: "模拟阅览室",
          startDate: `${targetDate} 09:00:00`, endDate: `${targetDate} 18:00:00`
        }] : []
      );
      await fixture.runFire(dispatchAt);
      assert.equal(fixture.write.mock.callCount(), 1);
      assert.equal(fixture.job.state, "CONFIRMED");
      assert.equal(fixture.job.external_booking_id, bookingId);
      assert.equal(fixture.outbound.mock.callCount(), 0);
    });
  }
});

test("W0-11 候选查询或退避跨过窗口时，截止后零新增写入", async (t) => {
  await t.test("候选到达上界", async (subtest) => {
    const fixture = await prepareBooking(subtest, syntheticSchoolAuthorization(), { target_local_time: "21:29:59" });
    const query = fixture.schoolProvider.fetchLiveRegionSeats.bind(fixture.schoolProvider);
    subtest.mock.method(fixture.schoolProvider, "fetchLiveRegionSeats", async (...args) => {
      const seats = await query(...args);
      fixture.setClock(closing);
      return seats;
    });
    await fixture.runFire(closing - 1);
    assert.equal(fixture.job.last_error_code, "BOOKING_WINDOW_CLOSED");
    assert.equal(fixture.app.store.reservationAttempts.size, 0);
    expectNoSchoolWrite(fixture);
  });
  await t.test("候选退避后到达上界", async (subtest) => {
    const fixture = await prepareBooking(subtest, syntheticSchoolAuthorization(), { target_local_time: "21:29:59" });
    fixture.write.mock.mockImplementation(async () => {
      fixture.setClock(closing);
      return { code: 1122, msg: "本座位已锁定 请稍后再试" };
    });
    await fixture.runFire(closing - 1);
    assert.equal(fixture.job.last_error_code, "BOOKING_WINDOW_CLOSED");
    assert.equal(fixture.write.mock.callCount(), 1);
    assert.equal(fixture.app.store.reservationOrders.size, 0);
    assert.equal(fixture.outbound.mock.callCount(), 0);
  });
});

test("W0-11 校方日窗仍开放时，FIRE 计划截止只包含最后一个毫秒", async (t) => {
  for (const offset of [0, 1]) {
    await t.test(offset === 0 ? "最后一毫秒派发后继续确认" : "截止后一毫秒不派发", async (subtest) => {
      const fixture = await prepareBooking(subtest, syntheticSchoolAuthorization());
      const { app, job, schoolProvider, write } = fixture;
      const deadline = Date.parse(job.expires_at);
      assert.ok(deadline + 1 < closing);
      // 旧版任务仍按原规则享有从 FIRE 开始的 30 分钟宽限。
      if (offset === 0) job.expires_at = job.fire_at;
      const querySeats = schoolProvider.fetchLiveRegionSeats.bind(schoolProvider);
      subtest.mock.method(schoolProvider, "fetchLiveRegionSeats", async (...args) => {
        const result = await querySeats(...args);
        fixture.setClock(deadline + offset);
        return result;
      });
      const bookingId = randomUUID();
      write.mock.mockImplementation(async () => {
        fixture.setClock(deadline + 1);
        return { code: 200, bookingid: bookingId };
      });
      subtest.mock.method(schoolProvider, "fetchActiveBookings", async () => write.mock.callCount() ? [{
        bookingId, seatId: 2, seatName: "01", regionId: 1, regionName: "模拟阅览室",
        startDate: `${targetDate} 09:00:00`, endDate: `${targetDate} 18:00:00`
      }] : []);

      const result = await fixture.runFire(deadline - 1);
      assert.equal(fixture.outbound.mock.callCount(), 0);
      if (offset === 0) {
        assert.equal(write.mock.callCount(), 1);
        assert.equal(job.state, "CONFIRMED");
        assert.equal(result.schoolReservation.external_booking_id, bookingId);
        const attempt = app.store.latestAttemptForJob(job.id);
        assert.equal(attempt.external_execution_state, "SCHOOL_CONFIRMED");
        assert.equal(attempt.external_booking_id, bookingId);
      } else {
        assert.equal(job.state, "EXPIRED");
        assert.equal(job.last_error_code, "MISSED_WINDOW");
        assert.equal(result.event.status, "MISSED_WINDOW");
        assert.equal(app.store.reservationAttempts.size, 0);
        expectNoSchoolWrite(fixture);
      }
    });
  }
});

test("W0-11 计划截止发生在派发意图落盘后时，审计保留且学校写入为零", async (t) => {
  const fixture = await prepareBooking(t, syntheticSchoolAuthorization());
  const { app, job } = fixture;
  const deadline = Date.parse(job.expires_at);
  const flush = app.store.flushSnapshotStrictSync.bind(app.store);
  t.mock.method(app.store, "flushSnapshotStrictSync", () => {
    flush();
    if (job.external_execution_state === "DISPATCH_INTENT") fixture.setClock(deadline + 1);
  });
  const result = await fixture.runFire(deadline);
  assert.equal(result.event.status, "MISSED_WINDOW");
  assert.equal(job.state, "EXPIRED");
  assert.equal(app.store.reservationAttempts.size, 1);
  const attempt = app.store.latestAttemptForJob(job.id);
  assert.equal(attempt.external_execution_state, "NOT_DISPATCHED");
  assert.equal(attempt.raw_response_code, "MISSED_WINDOW");
  expectNoSchoolWrite(fixture);
});

test("W0-11 候选退避或续签跨过计划截止后，学校写入只保留截止前的一次", async (t) => {
  for (const renewSession of [false, true]) {
    await t.test(renewSession ? "续签后越过截止" : "退避后越过截止", async (subtest) => {
      const fixture = await prepareBooking(subtest, syntheticSchoolAuthorization());
      const { app, job, schoolProvider, write } = fixture;
      const deadline = Date.parse(job.expires_at);
      let renewCount = 0;
      if (renewSession) {
        const authenticate = schoolProvider.authenticateHautSession.bind(schoolProvider);
        subtest.mock.method(schoolProvider, "authenticateHautSession", async (bundle, binding, options) => {
          if (bundle.raw_token) return authenticate(bundle, binding, options);
          renewCount++;
          fixture.setClock(deadline + 1);
          return { rawToken: randomUUID(), userInfo: { userNo: studentNo } };
        });
      }
      write.mock.mockImplementation(async () => {
        if (renewSession) throw new ContractError("SCHOOL_AUTH_EXPIRED", "合成会话需要续签");
        fixture.setClock(deadline + 1);
        return { code: 1122, msg: "本座位已锁定 请稍后再试" };
      });
      const result = await fixture.runFire(deadline);
      assert.equal(result.event.status, "MISSED_WINDOW");
      assert.equal(job.state, "EXPIRED");
      assert.equal(renewCount, Number(renewSession));
      assert.equal(write.mock.callCount(), 1);
      assert.equal(app.store.reservationAttempts.size, 1);
      assert.equal(app.store.reservationOrders.size, 0);
      assert.equal(fixture.outbound.mock.callCount(), 0);
    });
  }
});

test("W0-11 立即执行的真实派发同样受计划截止限制", async (t) => {
  const fixture = await prepareBooking(t, syntheticSchoolAuthorization());
  const { app, job } = fixture;
  const nowMs = Date.parse(job.expires_at) + 1;
  fixture.setClock(nowMs);
  const result = await app.reservationEngine.runScheduleEvent(job.id, "FIRE", nowMs, { manualExecuteNow: true });
  assert.equal(result.event.status, "MISSED_WINDOW");
  assert.equal(fixture.providerEntry.mock.callCount(), 0);
  expectNoSchoolWrite(fixture);
});
