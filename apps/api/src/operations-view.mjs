// 管理页面只投影排查所需字段，不透传学号、原始响应、授权与凭据。
export function operationalState(job, parent) {
  if (job._stopPersistencePending || parent?._stopPersistencePending ||
      ["DISPATCH_INTENT", "RESULT_UNKNOWN"].includes(job.external_execution_state) ||
      ["CANCEL_IN_PROGRESS", "CANCEL_RESULT_UNKNOWN"].includes(job.school_cancellation_state)) return "RESULT_UNKNOWN";
  return job.display_status || job.state || "RESULT_UNKNOWN";
}

export function jobReport(store, params) {
  const unresolved = params.get("scope") === "unresolved";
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
  for (const row of store.reservationJobs.values()) {
    const plan = store.reservationPlans.get(row.plan_id);
    const state = operationalState(row, plan);
    if (unresolved && !needsReview(state)) continue;
    const user = store.users.get(row.cloud_user_id);
    const stages = byJob.get(row.id) || [];
    events.push(...stages);
    const attempts = store.attemptsForJob(row.id).filter(a =>
      a.plan_id === row.plan_id && a.cloud_user_id === row.cloud_user_id && a.school_id === row.school_id
    ).map(a => ({
      seat: a.candidate_seat_name || a.candidate_seat_id, area: a.candidate_region_name,
      at: a.dispatch_intent_at, finished: a.completed_at, result: a.external_execution_state, verified: a.readback_verified
    }));
    const receipt = store.schoolReservations.get(row.id);
    const matched = receipt && receipt.job_id === row.id && receipt.school_id === row.school_id &&
      (!receipt.cloud_user_id || receipt.cloud_user_id === row.cloud_user_id) &&
      receipt.external_booking_id && receipt.external_booking_id === row.external_booking_id;
    const confirmed = matched && receipt.official_status === "CONFIRMED";
    const released = matched && receipt.official_status === "SCHOOL_CANCELLED" && row.school_cancellation_state === "SCHOOL_CANCELLED";
    jobs.push({
      id: row.id, plan_id: row.plan_id, cloud_user_id: row.cloud_user_id, school_id: row.school_id,
      username: user?.username || user?.display_name, plan_label: plan?.area_name || plan?.area_code,
      repeat_days: row.repeat_days, booking_local_date: row.booking_local_date, target_local_time: row.target_local_time,
      generation: row.generation, created_at: row.created_at, last_error_code: row.last_error_code,
      state, attempts, stages, mock: row.capability === "MOCK_ONLY",
      receipt: needsReview(state) ? "结果待核实" : released ? "学校已退座" : confirmed ? "学校已确认预约" : "暂无匹配回执",
      siblings: (byPlan.get(row.plan_id) || []).filter(s => s.id !== row.id && s.cloud_user_id === row.cloud_user_id)
        .map(s => ({ date: s.booking_local_date, id: s.id, state: operationalState(s, plan) }))
    });
  }
  return { allJobs: jobs, allEvents: events, unresolved };
}

export function needsReview(state) {
  return ["RESULT_UNKNOWN", "CANCEL_RESULT_UNKNOWN", "DELEGATION_STOPPED_RESULT_UNKNOWN",
    "NEEDS_RECONFIRMATION", "MANUAL_ACTION_REQUIRED"].includes(state);
}
