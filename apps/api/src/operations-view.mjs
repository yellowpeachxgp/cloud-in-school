import {
  isWslibAlreadyBookedMessage, isWslibNotYetOpenMessage,
  isWslibSeatLockedMessage, isWslibSeatOccupiedByOthersMessage
} from "../../../packages/school-spi/src/index.mjs";

// 管理页面只投影排查所需字段，不透传学号、学校单号、原始响应、授权与凭据。
const reviewStates = new Set(["RESULT_UNKNOWN", "CANCEL_RESULT_UNKNOWN", "DELEGATION_STOPPED_RESULT_UNKNOWN",
  "NEEDS_RECONFIRMATION", "MANUAL_ACTION_REQUIRED"]);
const waitingStates = new Set(["ARMED", "QUEUED", "PRECHECK_OK", "FINAL_CHECK_OK", "READY_TO_FIRE", "EXECUTING"]);

export function needsReview(state) {
  return reviewStates.has(state);
}

function matchesStudent(job, record) {
  if (record.student_no == null) return true;
  const student = String(record.student_no).trim();
  return student.length > 0 && student === String(job.student_no ?? "").trim();
}

function matchesPlan(job, plan) {
  // 与执行时的归属检查一致，旧任务无学号时沿用原计划，不能拿当前绑定覆盖历史身份。
  return plan && (plan.id == null || plan.id === job.plan_id) &&
    (plan.cloud_user_id == null || plan.cloud_user_id === job.cloud_user_id) &&
    (plan.school_id == null || plan.school_id === job.school_id) &&
    (plan.school_binding_id == null || plan.school_binding_id === job.school_binding_id) &&
    (job.student_no == null || matchesStudent(job, plan));
}

function simulatedBooking(job, plan, receipt) {
  // 学校适配器的沙箱回读同样有确认状态和摘要，旧任务未必留有能力字段。
  return [job, plan, receipt, receipt?.confirmed_booking_evidence].some(record =>
    record?.capability === "MOCK_ONLY" || /^haut_mock_/i.test(String(record?.external_booking_id ?? "").trim())
  );
}

function matchesOwner(job, record) {
  return (record.cloud_user_id == null || record.cloud_user_id === job.cloud_user_id) &&
    (record.plan_id == null || record.plan_id === job.plan_id) &&
    (record.school_binding_id == null || record.school_binding_id === job.school_binding_id) &&
    (record.binding_id == null || record.binding_id === job.school_binding_id) && matchesStudent(job, record);
}

function matchesBooking(job, parent, receipt) {
  const id = job.external_booking_id;
  const evidence = receipt?.confirmed_booking_evidence;
  return typeof id === "string" && id.trim().length > 0 && id === id.trim() && !/^(null|undefined)$/i.test(id) &&
    Boolean(job.id && job.school_id) && receipt?.job_id === job.id && receipt.school_id === job.school_id &&
    matchesOwner(job, receipt) && receipt.external_booking_id === id &&
    (evidence == null || (evidence.external_booking_id === id && matchesOwner(job, evidence) &&
      (evidence.job_id == null || evidence.job_id === job.id) &&
      (evidence.school_id == null || evidence.school_id === job.school_id))) &&
    (receipt.confirmed_official_status == null || receipt.confirmed_official_status === "CONFIRMED") &&
    !simulatedBooking(job, parent, receipt);
}

function confirmedBooking(job, parent, receipt) {
  // 学校回执以任务号和学校归属定位。旧回执未必另存用户和计划，有这些字段时必须同时匹配。
  return matchesBooking(job, parent, receipt) && receipt.official_status === "CONFIRMED" &&
    (job.external_execution_state == null || job.external_execution_state === "SCHOOL_CONFIRMED") &&
    (job.school_cancellation_state == null || job.school_cancellation_state === "NOT_REQUESTED") &&
    (receipt.school_cancellation_state == null || receipt.school_cancellation_state === "NOT_REQUESTED");
}

function matchesAttempt(job, attempt) {
  return attempt.job_id === job.id && attempt.plan_id === job.plan_id &&
    attempt.cloud_user_id === job.cloud_user_id && attempt.school_id === job.school_id &&
    (!attempt.binding_id || attempt.binding_id === job.school_binding_id) &&
    (!attempt.student_no || String(attempt.student_no).trim() === String(job.student_no || "").trim()) &&
    (!attempt.target_local_date || attempt.target_local_date === job.booking_local_date);
}

// 旧快照会把普通失败补成拒绝，执行计数在进入适配器之前就已增加。只认同次写入留下的明确响应。
function explicitRejection(job, attempt) {
  if (!attempt || job.capability === "MOCK_ONLY" || attempt.candidate_seat_id === "mock_seat" ||
      attempt.external_execution_state !== "SCHOOL_REJECTED" || attempt.readback_verified ||
      !Number.isFinite(Date.parse(attempt.dispatch_intent_at)) || !Number.isFinite(Date.parse(attempt.completed_at))) return false;
  const code = String(attempt.raw_response_code ?? "").trim();
  if (code === "SCHOOL_REJECTED") return true;
  if (!/^\d+$/.test(code) || code === "200" || code === "401") return false;
  const message = attempt.raw_response_msg;
  return isWslibSeatLockedMessage(message, code) || isWslibSeatOccupiedByOthersMessage(message, code) ||
    isWslibNotYetOpenMessage(message) || isWslibAlreadyBookedMessage(message);
}

function failureState(job, attempts) {
  if (job.external_execution_state === "NOT_DISPATCHED") return "NOT_DISPATCHED";
  if (job.last_error_code === "SCHOOL_CREDENTIAL_REQUIRED") {
    return attempts.every(a => a.external_execution_state === "NOT_DISPATCHED") ? "NOT_DISPATCHED" : "FAILED";
  }
  const last = job.latest_attempt_id
    ? attempts.find(a => a.id === job.latest_attempt_id)
    : attempts.at(-1);
  return last && matchesAttempt(job, last) && explicitRejection(job, last) ? "SCHOOL_REJECTED" : "FAILED";
}

export function operationalState(job, parent, receipt, attempts = []) {
  if (parent && !matchesPlan(job, parent)) return "RESULT_UNKNOWN";
  const states = [job.state, job.display_status, job.external_execution_state, job.school_cancellation_state,
    receipt?.official_status, receipt?.school_cancellation_state];
  const has = state => states.includes(state);
  if (has("MANUAL_ACTION_REQUIRED")) return "MANUAL_ACTION_REQUIRED";
  if ([job, parent, receipt, receipt?.confirmed_booking_evidence].some(record => record?._stopPersistencePending)) {
    return "RESULT_UNKNOWN";
  }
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
      matchesBooking(job, parent, receipt) && receipt.official_status === "SCHOOL_CANCELLED" &&
      receipt.school_cancellation_state === "SCHOOL_CANCELLED";
    return released ? "SCHOOL_CANCELLED" : "CANCEL_RESULT_UNKNOWN";
  }
  if (has("NEEDS_RECONFIRMATION") || job.user_intent_state === "NEEDS_RECONFIRMATION") return "NEEDS_RECONFIRMATION";
  const claimsBooking = has("SCHOOL_CONFIRMED") || has("CONFIRMED") || has("DELEGATION_STOPPED_SCHOOL_CONFIRMED");
  if (claimsBooking) {
    const confirmed = job.external_execution_state === "SCHOOL_CONFIRMED" ||
      ["CONFIRMED", "SCHOOL_CONFIRMED", "DELEGATION_STOPPED_SCHOOL_CONFIRMED"].includes(job.state);
    if (!confirmed || has("SCHOOL_REJECTED") || has("FAILED") || !confirmedBooking(job, parent, receipt)) {
      return stopped ? "DELEGATION_STOPPED_RESULT_UNKNOWN" : "RESULT_UNKNOWN";
    }
    return stopped ? "DELEGATION_STOPPED_SCHOOL_CONFIRMED" : "SCHOOL_CONFIRMED";
  }
  if (stopped) return "DELEGATION_STOPPED";
  if (has("FAILED") || job.external_execution_state === "SCHOOL_REJECTED" || job.state === "SCHOOL_REJECTED") {
    return failureState(job, attempts);
  }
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
  // 仅在这次请求内复用。下钻时同计划的其他日期也读取各自的回执与派发记录。
  const byJob = new Map();
  function project(job) {
    if (!byJob.has(job)) {
      const parent = store.reservationPlans.get(job.plan_id);
      const attempts = store.attemptsForJob(job.id).filter(a => matchesAttempt(job, a));
      const receipt = store.schoolReservations.get(job.id);
      const state = operationalState(job, parent, receipt, attempts);
      byJob.set(job, { state, attempts, mock: simulatedBooking(job, parent, receipt) });
    }
    return byJob.get(job);
  }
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
    const { state } = project(job);
    if (unresolved && !needsReview(state)) continue;
    entries.push({ job, plan, state, day, time, zone });
  }
  return { entries, school, date, unresolved, project };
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
  const { entries, school, date, unresolved, project } = operationWindow(store, params);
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
    const { attempts: sourceAttempts, mock } = project(row);
    const attempts = sourceAttempts.map(a => {
      let result = a.external_execution_state;
      if (result === "SCHOOL_REJECTED" && !explicitRejection(row, a)) result = "FAILED";
      if (result === "SCHOOL_CONFIRMED" && (mock || needsReview(state))) result = "RESULT_UNKNOWN";
      return {
        seat: a.candidate_seat_name || a.candidate_seat_id, area: a.candidate_region_name,
        at: time(a.dispatch_intent_at), finished: time(a.completed_at), result,
        verified: a.readback_verified && !mock && !needsReview(state)
      };
    });
    // 未来的计划时间不能当作已发生的更新。先比较真实时刻，再按学校时区展示。
    const latest = [row.updated_at, row.result_verified_at, row.attempt_started_at, row.created_at,
      ...records.map(e => e.actual_at), ...sourceAttempts.flatMap(a => [a.dispatch_intent_at, a.completed_at])]
      .map(value => Date.parse(value)).filter(Number.isFinite).reduce((last, ms) => Math.max(last, ms), -Infinity);
    jobs.push({
      id: row.id, plan_id: row.plan_id, cloud_user_id: row.cloud_user_id, school_id: row.school_id,
      username: user?.username || user?.display_name, plan_label: plan?.area_name || plan?.area_code,
      repeat_days: row.repeat_days, booking_local_date: day, target_local_time: row.target_local_time || time(row.fire_at).slice(11),
      generation: row.generation, created: time(row.created_at), updated: time(latest),
      zoneLabel, state, category: jobCategory(state),
      last_error_code: row.last_error_code === "SCHOOL_REJECTED" && state !== "SCHOOL_REJECTED" ? null : row.last_error_code,
      attempts, stages, mock,
      receipt: schoolResult(state),
      siblings: (byPlan.get(row.plan_id) || [])
        .filter(s => s.id !== row.id && s.cloud_user_id === row.cloud_user_id && s.school_id === row.school_id)
        .map(s => ({
          date: s.booking_local_date, id: s.id,
          state: project(s).state
        }))
    });
  }
  return { allJobs: jobs, allEvents: events, unresolved, school, date };
}
