// 管理页面只投影排查所需字段，不透传学号、学校单号、原始响应、授权与凭据。
const reviewStates = new Set(["RESULT_UNKNOWN", "CANCEL_RESULT_UNKNOWN", "DELEGATION_STOPPED_RESULT_UNKNOWN",
  "NEEDS_RECONFIRMATION", "MANUAL_ACTION_REQUIRED"]);
const waitingStates = new Set(["ARMED", "QUEUED", "PRECHECK_OK", "FINAL_CHECK_OK", "READY_TO_FIRE", "EXECUTING"]);

export function needsReview(state) {
  return reviewStates.has(state);
}

function matchesPlan(job, plan) {
  return plan && (plan.id == null || plan.id === job.plan_id) &&
    (plan.cloud_user_id == null || plan.cloud_user_id === job.cloud_user_id) &&
    (plan.school_id == null || plan.school_id === job.school_id);
}

function matchesOwner(job, record) {
  return (record.cloud_user_id == null || record.cloud_user_id === job.cloud_user_id) &&
    (record.plan_id == null || record.plan_id === job.plan_id) &&
    (record.school_binding_id == null || record.school_binding_id === job.school_binding_id);
}

function matchesBooking(job, receipt) {
  const id = job.external_booking_id;
  const evidence = receipt?.confirmed_booking_evidence;
  return typeof id === "string" && id.trim().length > 0 && id === id.trim() && !/^(null|undefined)$/i.test(id) &&
    Boolean(job.id && job.school_id) && receipt?.job_id === job.id && receipt.school_id === job.school_id &&
    matchesOwner(job, receipt) && receipt.external_booking_id === id &&
    (evidence == null || (evidence.external_booking_id === id && matchesOwner(job, evidence) &&
      (evidence.job_id == null || evidence.job_id === job.id) &&
      (evidence.school_id == null || evidence.school_id === job.school_id))) &&
    (receipt.confirmed_official_status == null || receipt.confirmed_official_status === "CONFIRMED") &&
    job.capability !== "MOCK_ONLY";
}

function confirmedBooking(job, receipt) {
  // 学校回执以任务号和学校归属定位。旧回执未必另存用户和计划，有这些字段时必须同时匹配。
  return matchesBooking(job, receipt) && receipt.official_status === "CONFIRMED" &&
    (job.external_execution_state == null || job.external_execution_state === "SCHOOL_CONFIRMED") &&
    (job.school_cancellation_state == null || job.school_cancellation_state === "NOT_REQUESTED") &&
    (receipt.school_cancellation_state == null || receipt.school_cancellation_state === "NOT_REQUESTED");
}

export function operationalState(job, parent, receipt) {
  if (parent && !matchesPlan(job, parent)) return "RESULT_UNKNOWN";
  const states = [job.state, job.display_status, job.external_execution_state, job.school_cancellation_state,
    receipt?.official_status, receipt?.school_cancellation_state];
  const has = state => states.includes(state);
  if (has("MANUAL_ACTION_REQUIRED")) return "MANUAL_ACTION_REQUIRED";
  if (job._stopPersistencePending || parent?._stopPersistencePending || receipt?._stopPersistencePending) return "RESULT_UNKNOWN";
  const stopped = ["REVOKED", "STOP_REQUESTED"].includes(job.user_intent_state) ||
    states.some(s => typeof s === "string" && s.startsWith("DELEGATION_STOPPED")) || has("CANCELLED") || has("REVOKED");
  if (has("CANCEL_IN_PROGRESS") || has("CANCEL_RESULT_UNKNOWN")) return "CANCEL_RESULT_UNKNOWN";
  if (has("RESULT_UNKNOWN") || has("DISPATCH_INTENT") || has("DELEGATION_STOPPED_RESULT_UNKNOWN")) {
    return stopped ? "DELEGATION_STOPPED_RESULT_UNKNOWN" : "RESULT_UNKNOWN";
  }
  // 学校预约成功的历史凭据不能代替退座终态。四处状态及原单号必须共同指向同一笔任务。
  if (has("SCHOOL_CANCELLED")) {
    const released = job.state === "SCHOOL_CANCELLED" && job.school_cancellation_state === "SCHOOL_CANCELLED" &&
      (!job.display_status || job.display_status === "SCHOOL_CANCELLED") &&
      (!job.external_execution_state || job.external_execution_state === "SCHOOL_CONFIRMED") &&
      matchesBooking(job, receipt) && receipt.official_status === "SCHOOL_CANCELLED" &&
      receipt.school_cancellation_state === "SCHOOL_CANCELLED";
    return released ? "SCHOOL_CANCELLED" : "CANCEL_RESULT_UNKNOWN";
  }
  if (has("NEEDS_RECONFIRMATION") || job.user_intent_state === "NEEDS_RECONFIRMATION") return "NEEDS_RECONFIRMATION";
  const claimsBooking = has("SCHOOL_CONFIRMED") || has("CONFIRMED") || has("DELEGATION_STOPPED_SCHOOL_CONFIRMED");
  if (claimsBooking) {
    const confirmed = job.external_execution_state === "SCHOOL_CONFIRMED" ||
      ["CONFIRMED", "SCHOOL_CONFIRMED", "DELEGATION_STOPPED_SCHOOL_CONFIRMED"].includes(job.state);
    if (!confirmed || has("SCHOOL_REJECTED") || has("FAILED") || !confirmedBooking(job, receipt)) {
      return stopped ? "DELEGATION_STOPPED_RESULT_UNKNOWN" : "RESULT_UNKNOWN";
    }
    return stopped ? "DELEGATION_STOPPED_SCHOOL_CONFIRMED" : "SCHOOL_CONFIRMED";
  }
  if (stopped) return "DELEGATION_STOPPED";
  // 存储层会把普通 FAILED 也映射为 SCHOOL_REJECTED，派生展示字段不能证明学校拒绝。
  if (job.external_execution_state === "SCHOOL_REJECTED" ||
      (job.state === "SCHOOL_REJECTED" && job.external_execution_state == null)) return "SCHOOL_REJECTED";
  if (has("FAILED")) return job.external_execution_state === "NOT_DISPATCHED" ? "NOT_DISPATCHED" : "FAILED";
  if (has("MISSED_WINDOW") || has("EXPIRED")) return "EXPIRED";
  if (has("SKIPPED_FINANCE")) return "SKIPPED_FINANCE";
  if (has("SKIPPED_AUTH")) return "SKIPPED_AUTH";
  const state = job.display_status || job.state;
  return waitingStates.has(state) ? state : "RESULT_UNKNOWN";
}

function jobCategory(state) {
  if (needsReview(state)) return "REVIEW";
  if (waitingStates.has(state)) return "ACTIVE";
  if (state === "SCHOOL_CONFIRMED") return "CONFIRMED";
  if (["SCHOOL_REJECTED", "NOT_DISPATCHED", "FAILED"].includes(state)) return "FAILED";
  if (state.startsWith("DELEGATION_STOPPED")) return "CANCELLED";
  if (state.startsWith("SKIPPED_")) return "SKIPPED";
  return state;
}

function schoolResult(state) {
  if (needsReview(state)) return "结果待核实";
  switch (state) {
    case "SCHOOL_CANCELLED": return "学校已退座";
    case "SCHOOL_CONFIRMED":
    case "DELEGATION_STOPPED_SCHOOL_CONFIRMED": return "学校已确认预约";
    case "NOT_DISPATCHED": return "未派发到学校";
    case "FAILED": return "执行失败，暂无匹配回执";
    case "SCHOOL_REJECTED": return "学校已拒绝";
    default: return "暂无匹配回执";
  }
}

export function activeBindingCount(store, nowMs, school = "") {
  const people = new Set();
  for (const binding of store.schoolBindings.values()) {
    const user = store.users.get(binding.cloud_user_id);
    if (!user || user.status !== "ACTIVE" || user.deleted_at || !binding.school_id ||
        (school && binding.school_id !== school) || binding.status !== "DELEGATED_ACTIVE" || binding.revoked_at ||
        binding.credential_needs_reconfirmation || Number(binding.auth_version ?? 1) !== Number(user.auth_version ?? 1)) continue;
    if ([binding.credential_expires_at, binding.expires_at].some(end => end != null && !(Date.parse(end) > nowMs))) continue;
    if (binding.consent_id) {
      const consent = store.consents.get(binding.consent_id);
      if (!consent || consent.withdrawn_at || consent.cloud_user_id !== user.id || consent.school_id !== binding.school_id ||
          (consent.school_binding_id && consent.school_binding_id !== binding.id) ||
          Number(consent.auth_version ?? 1) !== Number(user.auth_version ?? 1) ||
          (consent.expires_at && !(Date.parse(consent.expires_at) > nowMs))) continue;
    }
    people.add(binding.cloud_user_id);
  }
  return people.size;
}

// 预约日期是业务日期，缺失时才从执行时刻按学校时区推导。每次请求重新读取计划和学校设置。
function schoolClock(zone) {
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  });
  return value => {
    const ms = typeof value === "number" ? value : Date.parse(value);
    return Number.isFinite(ms) ? formatter.format(ms) : "";
  };
}

function operationWindow(store, params) {
  const school = (params.get("school") || params.get("school_id") || "").trim();
  const date = (params.get("date") || "").trim();
  const unresolved = params.get("scope") === "unresolved";
  const clocks = new Map();
  const entries = [];
  for (const job of store.reservationJobs.values()) {
    if (school && job.school_id !== school) continue;
    const parent = store.reservationPlans.get(job.plan_id);
    const plan = matchesPlan(job, parent) ? parent : null;
    const integration = store.schoolIntegrations.get(job.school_id);
    const zone = plan?.timezone_id || job.timezone_id || job.time_zone ||
      integration?.time_zone || integration?.timezone_id || "Asia/Shanghai";
    if (!clocks.has(zone)) clocks.set(zone, schoolClock(zone));
    const time = clocks.get(zone);
    const day = job.booking_local_date || time(job.fire_at || job.due_at).slice(0, 10);
    if (date && day !== date) continue;
    const state = operationalState(job, parent, store.schoolReservations.get(job.id));
    if (unresolved && !needsReview(state)) continue;
    entries.push({ job, plan, state, day, time, zone });
  }
  return { entries, school, date, unresolved };
}

export function operationSummary(store, params, nowMs) {
  const { entries, school, date } = operationWindow(store, params);
  return {
    school, date, active_bindings_count: activeBindingCount(store, nowMs, school),
    jobs_count: entries.length, review_count: entries.filter(entry => needsReview(entry.state)).length
  };
}

function belongsToJob(row, job) {
  return row.job_id === job.id && (row.plan_id == null || row.plan_id === job.plan_id) &&
    (row.school_id == null || row.school_id === job.school_id) &&
    (row.cloud_user_id == null || row.cloud_user_id === job.cloud_user_id);
}

export function jobReport(store, params) {
  const { entries, school, date, unresolved } = operationWindow(store, params);
  const jobs = [];
  const events = [];
  const byJob = new Map();
  for (const event of store.scheduleEvents.values()) {
    if (!byJob.has(event.job_id)) byJob.set(event.job_id, []);
    byJob.get(event.job_id).push(event);
  }
  const byPlan = new Map();
  for (const job of store.reservationJobs.values()) {
    if (!job.plan_id) continue;
    if (!byPlan.has(job.plan_id)) byPlan.set(job.plan_id, []);
    byPlan.get(job.plan_id).push(job);
  }
  for (const { job: row, plan, state, day, time, zone } of entries) {
    const user = store.users.get(row.cloud_user_id);
    const zoneLabel = zone === "Asia/Shanghai" ? "北京时间" : zone;
    const records = (byJob.get(row.id) || []).filter(e => belongsToJob(e, row))
      .sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at));
    const stages = records.map(e => ({
      job_id: row.id, kind: e.kind, status: e.status, generation: e.generation, diagnostic_code: e.diagnostic_code,
      due: time(e.due_at), actual: time(e.actual_at), zoneLabel
    }));
    events.push(...stages);
    const sourceAttempts = store.attemptsForJob(row.id).filter(a =>
      a.plan_id === row.plan_id && a.cloud_user_id === row.cloud_user_id && a.school_id === row.school_id
    );
    const attempts = sourceAttempts.map(a => ({
      seat: a.candidate_seat_name || a.candidate_seat_id, area: a.candidate_region_name,
      at: time(a.dispatch_intent_at), finished: time(a.completed_at), result: a.external_execution_state, verified: a.readback_verified
    }));
    // 未来的计划时间不能当作已发生的更新。先比较真实时刻，再按学校时区展示。
    const latest = [row.updated_at, row.result_verified_at, row.attempt_started_at, row.created_at,
      ...records.map(e => e.actual_at), ...sourceAttempts.flatMap(a => [a.dispatch_intent_at, a.completed_at])]
      .map(value => Date.parse(value)).filter(Number.isFinite).reduce((last, ms) => Math.max(last, ms), -Infinity);
    jobs.push({
      id: row.id, plan_id: row.plan_id, cloud_user_id: row.cloud_user_id, school_id: row.school_id,
      username: user?.username || user?.display_name, plan_label: plan?.area_name || plan?.area_code,
      repeat_days: row.repeat_days, booking_local_date: day, target_local_time: row.target_local_time || time(row.fire_at).slice(11),
      generation: row.generation, created: time(row.created_at), updated: time(latest),
      zoneLabel, last_error_code: row.last_error_code, state, category: jobCategory(state),
      attempts, stages, mock: row.capability === "MOCK_ONLY",
      receipt: schoolResult(state),
      siblings: (byPlan.get(row.plan_id) || [])
        .filter(s => s.id !== row.id && s.cloud_user_id === row.cloud_user_id && s.school_id === row.school_id)
        .map(s => ({
          date: s.booking_local_date, id: s.id,
          state: operationalState(s, store.reservationPlans.get(s.plan_id), store.schoolReservations.get(s.id))
        }))
    });
  }
  return { allJobs: jobs, allEvents: events, unresolved, school, date };
}
