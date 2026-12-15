import { randomUUID } from "node:crypto";
import { bad, conflict, defaults, denied, missing, rulesWithExemption } from "./input.mjs";
import {
  active, approvedLeave, audit, change, checkPlace, clock, currentTerm, eligible, invalidate, leads, overlaps,
  participants, pending, promote, reconcile, recordOf, register, related, resetApprovals,
  shiftDate, slotOf, stats, updateRequest
} from "./model.mjs";

const administration = new Set(["CONFIGURE", "TERM", "END_TERM", "PUBLISH", "ASSIGN", "EDIT", "CANCEL_WEEK", "CLOSE", "CORRECT"]);

// 重放前重新查权限。幂等键不能在交接、退群或任期结束后继续充当访问凭据。
export function authorize(ctx, week, body) {
  if (administration.has(body.action)) {
    if (!ctx.manager) denied();
    return;
  }
  if (!eligible(ctx, ctx.actor)) denied();
  if (!week) missing();
  if (["ATTENDANCE", "REVIEW"].includes(body.action)) {
    const shiftId = body.shift_id ?? recordOf(week, body.registration_id).shift_id;
    if (!leads(ctx, week, slotOf(week, shiftId))) denied();
  }
}

function checkLeader(ctx, week, slot, id) {
  if (!eligible(ctx, id, ctx.today, true) || !eligible(ctx, id, shiftDate(week, slot), true)) {
    conflict("指定部长没有可覆盖班次的有效任期");
  }
  if (week.shifts.some(other => other !== slot && other.leader_id === id && overlaps(slot, other))) {
    conflict("部长不能同时负责重叠班次");
  }
}

function publish(ctx, key, body) {
  const { org } = ctx;
  const rules = rulesWithExemption(org.rules);
  const slots = body.shifts ?? rules.days.map(day => ({
    day, start: rules.start, end: rules.end, location: rules.location, capacity: rules.capacity,
    waitlist_capacity: rules.waitlist_capacity, leader_id: body.leader_id
  }));
  const week = {
    week_start: key, version: 1, rule_version: org.rule_version, rules: structuredClone(rules),
    status: "OPEN", shifts: slots.map(s => ({ ...s, shift_id: randomUUID() })),
    registrations: [], requests: [], history: []
  };
  for (const slot of week.shifts) {
    if (clock(week, slot) <= ctx.now) conflict("不能发布已经开始的班次");
    checkLeader(ctx, week, slot, slot.leader_id);
  }
  audit(ctx, week, "PUBLISH", key, null, { status: week.status, shifts: week.shifts, rule_version: week.rule_version });
  org.weeks.push(week);
  return week;
}

function manage(ctx, body) {
  const { org } = ctx;
  if (body.action === "CONFIGURE") {
    const before = org.rule_version ? org.rules : null;
    org.rules = structuredClone(rulesWithExemption(body.rules ?? defaults));
    org.rule_version++;
    audit(ctx, org, body.action, org.group_id, before, org.rules);
    return [org.group_id, "CONFIGURED"];
  }
  const id = body.member_id;
  const old = currentTerm(org, id);
  let term;
  if (body.action === "TERM") {
    if (!ctx.members.has(id)) denied();
    if (body.valid_until < ctx.today) bad("成员任期已过期");
    term = { member_id: id, role: body.role, valid_from: body.valid_from, valid_until: body.valid_until, ended: false };
  } else {
    if (!old || old.ended) conflict("成员任期已结束或未设置");
    term = { ...old, ended: true };
  }
  org.terms = org.terms.filter(t => t.member_id !== id);
  org.terms.push(term);
  audit(ctx, org, body.action, id, old, term);
  for (const week of org.weeks) reconcile(ctx, week);
  return [id, term.ended ? "ENDED" : "REGISTERED"];
}

function openRequest(ctx, week, row, body) {
  if (row.member_id !== ctx.actor) denied();
  const slot = slotOf(week, row.shift_id);
  if (row.status !== "ENROLLED" || clock(week, slot) <= ctx.now) conflict("仅可申请未开始的正选班次");
  const req = {
    request_id: randomUUID(), kind: body.action, member_id: ctx.actor, registration_id: row.registration_id,
    shift_id: row.shift_id, reason: body.reason, status: body.partner_id ? "OFFERED" : "PENDING", approved_shifts: []
  };
  if (body.partner_id) {
    if (body.partner_id === ctx.actor) bad("不能与本人互换或代班");
    req.partner_id = body.partner_id;
    if (body.action === "SWAP") {
      const other = slotOf(week, body.target_shift_id);
      if (slot === other) bad("换班须选不同班次");
      const partner = week.registrations.find(r => r.shift_id === other.shift_id &&
        r.member_id === body.partner_id && r.status === "ENROLLED");
      if (!partner) conflict("没有可互换的报名");
      req.partner_registration_id = partner.registration_id;
      req.target_shift_id = other.shift_id;
      checkPlace(ctx, week, other, ctx.actor, row.registration_id);
    }
    checkPlace(ctx, week, slot, req.partner_id, req.partner_registration_id);
  }
  const involved = [req.registration_id, req.partner_registration_id].filter(Boolean);
  if (week.requests.some(r => pending(r) &&
      (involved.includes(r.registration_id) || involved.includes(r.partner_registration_id)))) {
    conflict("该报名已有待处理申请");
  }
  week.requests.push(req);
  audit(ctx, week, body.action, req.request_id, null, req);
  return [req.request_id, req.status];
}

function decide(ctx, week, body) {
  const req = week.requests.find(r => r.request_id === body.request_id) ?? missing();
  if (body.action === "RESPOND") {
    if (req.partner_id !== ctx.actor) denied();
    if (req.status !== "OFFERED") conflict("申请已处理或已失效");
    updateRequest(ctx, week, req, { status: body.accept ? "PENDING" : "REJECTED" }, body.action);
  } else if (body.action === "WITHDRAW_REQUEST") {
    if (req.member_id !== ctx.actor) denied();
    if (!pending(req)) conflict("申请已处理或已失效");
    updateRequest(ctx, week, req, { status: "WITHDRAWN" }, body.action);
  } else {
    if (!related(req).includes(body.shift_id) || [req.member_id, req.partner_id].includes(ctx.actor)) denied();
    if (req.status !== "PENDING" || req.approved_shifts.includes(body.shift_id)) conflict("尚未接受、已审核或已失效");
    const approvals = [...req.approved_shifts, body.shift_id];
    const final = body.approve && related(req).every(id => approvals.includes(id));
    updateRequest(ctx, week, req, {
      approved_shifts: body.approve ? approvals : req.approved_shifts,
      status: !body.approve ? "REJECTED" : final ? "APPROVED" : "PENDING"
    }, body.action);
    if (final) completeRequest(ctx, week, req);
  }
  return [req.request_id, req.status];
}

function completeRequest(ctx, week, req) {
  const row = recordOf(week, req.registration_id);
  const slot = slotOf(week, row.shift_id);
  if (row.status !== "ENROLLED" || !eligible(ctx, row.member_id)) conflict("原报名已变化");
  if (req.kind === "LEAVE") {
    change(ctx, week, row, { status: "ON_LEAVE", mark: "LEAVE" }, "LEAVE");
    promote(ctx, week, slot);
    return;
  }
  // 以实际报名编号为准。全部校验和两侧替换在同一草稿内完成，失败时不发布任何一侧。
  change(ctx, week, row, { status: "REPLACED" }, req.kind);
  if (req.kind === "SWAP") {
    const other = recordOf(week, req.partner_registration_id);
    if (other.status !== "ENROLLED" || other.member_id !== req.partner_id) conflict("互换报名已变化");
    change(ctx, week, other, { status: "REPLACED" }, "SWAP");
    register(ctx, week, slotOf(week, other.shift_id), row.member_id, row.substitute);
    register(ctx, week, slot, other.member_id, other.substitute);
  } else {
    register(ctx, week, slot, req.partner_id, true);
  }
}

function attendance(ctx, week, row, body) {
  const slot = slotOf(week, row.shift_id);
  if (clock(week, slot) > ctx.now || !["ENROLLED", "ON_LEAVE"].includes(row.status)) {
    conflict("须在班次开始后按实际名单记录");
  }
  const leave = approvedLeave(week, row.shift_id, row.member_id);
  if (leave && row !== leave) conflict("同班已有生效记录，请核对原登记");
  if (body.action === "REPORT") {
    if (row.member_id !== ctx.actor) denied();
    if (row.status !== "ENROLLED") conflict("已请假，不能自行改写考勤");
    change(ctx, week, row, { report: body.claim, report_reason: body.reason }, body.action);
  } else if (body.action === "VERIFY") {
    if (row.member_id !== ctx.actor) denied();
    if (row.mark === "PENDING") conflict("尚无部长考勤可供核对");
    change(ctx, week, row, { verification: body.agree ? "AGREED" : "DISPUTED",
      verification_reason: body.reason }, body.action);
  } else {
    if (row.member_id === ctx.actor) denied();
    if (row.status === "ON_LEAVE" && body.action !== "CORRECT") conflict("已批准的请假只能在封账后更正");
    const before = structuredClone(row);
    delete row.verification;
    delete row.verification_reason;
    row.mark = body.mark;
    row.reason = body.reason;
    audit(ctx, week, body.action, row.registration_id, before, row);
  }
  return [row.registration_id, row.mark];
}

function updateWeek(ctx, week, body) {
  const action = body.action;
  if (week.status === "CANCELLED" || (week.status === "CLOSED") !== (action === "CORRECT")) {
    conflict("周状态不支持该操作");
  }
  if (action === "CANCEL_WEEK" || action === "CLOSE") {
    const cancel = action === "CANCEL_WEEK";
    if (week.shifts.some(s => cancel ? clock(week, s) <= ctx.now : clock(week, s, "end") > ctx.now)) {
      conflict("停排须在首班前，周结须在末班结束后");
    }
    week.status = cancel ? "CANCELLED" : "CLOSED";
    for (const row of week.registrations) {
      if ((cancel && (active(row) || row.status === "ON_LEAVE")) || row.status === "WAITLISTED") {
        change(ctx, week, row, { status: "CANCELLED", mark: "PENDING" }, action);
        invalidate(ctx, week, row);
      }
    }
    week.roster = participants(ctx, week);
    audit(ctx, week, action, week.week_start, { status: "OPEN" }, { status: week.status });
    return [week.week_start, week.status];
  }
  if (action === "ASSIGN" || action === "EDIT" || action === "JOIN") {
    const slot = slotOf(week, body.shift_id);
    if (action === "JOIN") {
      const row = register(ctx, week, slot, ctx.actor, false, true);
      return [row.registration_id, row.status];
    }
    if (action === "ASSIGN") {
      checkLeader(ctx, week, slot, body.leader_id);
      resetApprovals(ctx, week, slot);
      change(ctx, week, slot, { leader_id: body.leader_id }, action);
    } else {
      if (clock(week, slot) <= ctx.now) conflict("班次已经开始");
      const rows = week.registrations.filter(row => row.shift_id === body.shift_id);
      if (rows.filter(r => r.status === "ENROLLED").length > body.capacity ||
          rows.filter(r => r.status === "WAITLISTED").length > body.waitlist_capacity) conflict("不能移除已有名额");
      change(ctx, week, slot, { location: body.location, capacity: body.capacity,
        waitlist_capacity: body.waitlist_capacity }, action);
    }
    promote(ctx, week, slot);
    return [slot.shift_id, "UPDATED"];
  }
  if (body.request_id) return decide(ctx, week, body);
  const row = recordOf(week, body.registration_id);
  if (action === "WITHDRAW") {
    if (row.member_id !== ctx.actor) denied();
    const slot = slotOf(week, row.shift_id);
    if (!active(row) || clock(week, slot) <= ctx.now) conflict("不能退出该报名");
    change(ctx, week, row, { status: "WITHDRAWN" }, action);
    invalidate(ctx, week, row);
    promote(ctx, week, slot);
    return [row.registration_id, row.status];
  }
  if (["SWAP", "LEAVE", "SUBSTITUTE"].includes(action)) return openRequest(ctx, week, row, body);
  return attendance(ctx, week, row, body);
}

export function apply(ctx, week, key, body) {
  const { org } = ctx;
  const publishing = body.action === "PUBLISH";
  if (body.action !== "CONFIGURE" && !org.rule_version) conflict("请先配置服务社");
  const target = key && !publishing ? week ?? missing() : org;
  if (body.expected_version !== undefined && body.expected_version !== target.version) conflict("版本已变化，请刷新核实");
  if (publishing) {
    if (week) conflict("本周已发布，不能覆盖");
    week = publish(ctx, key, body);
    org.version++;
    return { resource_id: key, status: week.status, version: week.version };
  }
  // 用已提交的版本比较。过期处理与本次业务操作成批发布，只推进一次周版本。
  if (week) reconcile({ ...ctx, actor: undefined, reason: undefined }, week, { advanceVersion: false });
  const [resource_id, status] = key ? updateWeek(ctx, week, body) : manage(ctx, body);
  target.version++;
  return { resource_id, status, version: target.version };
}
