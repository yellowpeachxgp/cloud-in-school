import { randomUUID } from "node:crypto";
import { conflict, defaults, denied, missing } from "./input.mjs";

export function organization(group) {
  return { group_id: group.id, school_id: group.school_id, version: 0, rule_version: 0,
    rules: structuredClone(defaults), terms: [], weeks: [], receipts: [], history: [] };
}

export const localDate = now => new Date(now + 8 * 3600000).toISOString().slice(0, 10);
export const shiftDate = (week, slot) => new Date(Date.parse(week.week_start) + (slot.day - 1) * 86400000)
  .toISOString().slice(0, 10);
export const clock = (week, slot, key = "start") =>
  Date.parse(shiftDate(week, slot) + "T" + slot[key] + ":00+08:00");
export const overlaps = (a, b) => a.day === b.day && a.start < b.end && a.end > b.start;
export const active = row => ["ENROLLED", "WAITLISTED"].includes(row.status);
export const pending = row => ["PENDING", "OFFERED"].includes(row.status);
export const slotOf = (week, id) => week.shifts.find(s => s.shift_id === id) ?? missing();
export const recordOf = (week, id) => week.registrations.find(r => r.registration_id === id) ?? missing();
export const related = req => [req.shift_id, req.target_shift_id].filter(Boolean);
export const currentTerm = (org, id) => org.terms.find(t => t.member_id === id);

export const activeBinding = (binding, schoolId) =>
  binding.school_id === schoolId && binding.status === "DELEGATED_ACTIVE" && !binding.revoked_at;

export function context(store, org, member, now, reason) {
  const bound = new Set(Array.from(store.schoolBindings.values())
    .filter(b => activeBinding(b, org.school_id))
    .map(b => b.cloud_user_id));
  const members = new Set(Array.from(store.groupMembers.values())
    .filter(m => m.group_id === org.group_id && m.school_id === org.school_id &&
      m.status === "ACTIVE" && bound.has(m.cloud_user_id)).map(m => m.id));
  return { store, org, members, now, today: localDate(now), actor: member?.id,
    manager: ["OWNER", "ADMIN"].includes(member?.role), reason };
}

export function eligible(ctx, id, date = ctx.today, leader = false) {
  const term = currentTerm(ctx.org, id);
  return ctx.members.has(id) && term && !term.ended && term.valid_from <= date && date <= term.valid_until &&
    (!leader || term.role === "LEADER");
}

export function leads(ctx, week, slot) {
  return slot.leader_id === ctx.actor && eligible(ctx, ctx.actor, ctx.today, true) &&
    eligible(ctx, ctx.actor, shiftDate(week, slot), true);
}

// 理由归本次操作人所有。前后值只保存状态，不继承他人的考勤、请假、申报或核对说明。
export function stripCopiedReasons(value) {
  let changed = false;
  for (const field of ["reason", "report_reason", "verification_reason"]) {
    if (value && Object.hasOwn(value, field)) {
      delete value[field];
      changed = true;
    }
  }
  return changed;
}

function auditState(value) {
  const snapshot = structuredClone(value ?? {});
  stripCopiedReasons(snapshot);
  return snapshot;
}

export function audit(ctx, target, action, resource, before, after, reason = ctx.reason) {
  if (ctx.readOnly) return;
  target.history.push({ action, resource_id: resource, at: new Date(ctx.now).toISOString(),
    ...(ctx.actor ? { actor_id: ctx.actor } : {}), ...(reason ? { reason } : {}),
    before: auditState(before), after: auditState(after) });
}

export function change(ctx, week, row, patch, action, reason) {
  const before = structuredClone(row);
  Object.assign(row, patch);
  audit(ctx, week, action, row.registration_id ?? row.shift_id, before, row, reason);
}

export function updateRequest(ctx, week, req, patch, action, reason) {
  const before = structuredClone(req);
  Object.assign(req, patch);
  audit(ctx, week, action, req.request_id, before, req, reason);
}

export function invalidate(ctx, week, row) {
  for (const req of week.requests) {
    if (pending(req) && [req.registration_id, req.partner_registration_id].includes(row.registration_id)) {
      updateRequest(ctx, week, req, { status: "VOID" }, "VOID", "原班次报名状态已变化");
    }
  }
}

// 请假获批后释放容量，但本班已有生效记录。换班、代班与直接报名共用此判断。
export const approvedLeave = (week, shiftId, member) => week.registrations.find(row =>
  row.shift_id === shiftId && row.member_id === member && row.status === "ON_LEAVE");

export function conflicts(week, slot, member, exclude) {
  const rows = week.registrations.filter(r => r.member_id === member && active(r) && r.registration_id !== exclude);
  const reasons = [];
  if (rows.length >= week.rules.weekly_limit) reasons.push("LIMIT");
  if (approvedLeave(week, slot.shift_id, member) ||
      rows.some(r => overlaps(slotOf(week, r.shift_id), slot))) reasons.push("OVERLAP");
  return reasons;
}

export function checkPlace(ctx, week, slot, id, exclude) {
  if (!eligible(ctx, id) || !eligible(ctx, id, shiftDate(week, slot))) denied();
  if (clock(week, slot) <= ctx.now || !slot.leader_id) conflict("班次已开始或尚未交接部长");
  if (conflicts(week, slot, id, exclude).length) conflict("本周名额已用完或与已有报名重叠");
}

export function register(ctx, week, slot, member, substitute = false, allowWaiting = false) {
  checkPlace(ctx, week, slot, member);
  const rows = week.registrations.filter(r => r.shift_id === slot.shift_id);
  const full = rows.filter(r => r.status === "ENROLLED").length >= slot.capacity;
  if (full && (!allowWaiting || rows.filter(r => r.status === "WAITLISTED").length >= slot.waitlist_capacity)) {
    conflict("班次及候补没有剩余名额");
  }
  const row = { registration_id: randomUUID(), shift_id: slot.shift_id, member_id: member,
    status: full ? "WAITLISTED" : "ENROLLED", substitute, mark: "PENDING" };
  week.registrations.push(row);
  audit(ctx, week, substitute ? "SUBSTITUTE" : "JOIN", row.registration_id, null, row);
  return row;
}

// 按登记次序补位，过期开班后不把未到场的候补变成应到成员。
export function promote(ctx, week, slot) {
  if (week.status !== "OPEN" || clock(week, slot) <= ctx.now) return;
  // 缺任时保留原候补顺序。交接成功后由同一提交补位。
  if (!slot.leader_id || !eligible(ctx, slot.leader_id, ctx.today, true) ||
      !eligible(ctx, slot.leader_id, shiftDate(week, slot), true)) return;
  const rows = week.registrations.filter(r => r.shift_id === slot.shift_id);
  let remaining = slot.capacity - rows.filter(r => r.status === "ENROLLED").length;
  for (const row of rows) {
    if (remaining <= 0) break;
    if (row.status !== "WAITLISTED" || !eligible(ctx, row.member_id) ||
        !eligible(ctx, row.member_id, shiftDate(week, slot))) continue;
    change(ctx, week, row, { status: "ENROLLED" }, "PROMOTE", "按候补顺序递补");
    remaining--;
  }
}

export function resetApprovals(ctx, week, slot) {
  for (const req of week.requests) {
    if (pending(req) && req.approved_shifts.includes(slot.shift_id)) {
      updateRequest(ctx, week, req, { approved_shifts: req.approved_shifts.filter(id => id !== slot.shift_id) },
        "RESET_REVIEW", "当班部长变更，原审核失效");
    }
  }
}

// 退群、交接和任期结束使用相同的释放规则。只调整未封账周，不删除历史考勤。
export function reconcile(ctx, week, { advanceVersion = true } = {}) {
  if (week.status !== "OPEN") return;
  const start = week.history.length;
  for (const slot of week.shifts) {
    const day = shiftDate(week, slot);
    const id = slot.leader_id;
    if (id && (!eligible(ctx, id, day, true) || !eligible(ctx, id, ctx.today, true))) {
      const before = structuredClone(slot);
      delete slot.leader_id;
      audit(ctx, week, "VACATE", slot.shift_id, before, slot, "部长已离任");
      resetApprovals(ctx, week, slot);
    }
    if (clock(week, slot) > ctx.now) {
      // 旧版可能在获批后另建同班正选或候补。只在未开班时释放重复名额，不改写历史考勤。
      const onLeave = new Set(week.registrations.filter(r => r.shift_id === slot.shift_id &&
        r.status === "ON_LEAVE").map(r => r.member_id));
      for (const row of week.registrations) {
        if (row.shift_id !== slot.shift_id || !active(row)) continue;
        if (onLeave.has(row.member_id)) {
          change(ctx, week, row, { status: "CANCELLED" }, "VOID", "同班已有生效记录");
          invalidate(ctx, week, row);
        } else if (!eligible(ctx, row.member_id) || !eligible(ctx, row.member_id, day)) {
          change(ctx, week, row, { status: "DEPARTED" }, "DEPART", "成员已离任");
          invalidate(ctx, week, row);
        }
      }
      promote(ctx, week, slot);
    }
  }
  for (const req of week.requests) {
    if (pending(req) && (related(req).some(id => clock(week, slotOf(week, id)) <= ctx.now) ||
        (req.partner_id && !eligible(ctx, req.partner_id)))) {
      updateRequest(ctx, week, req, { status: "VOID" }, "VOID", "申请涉及的班次已开始或成员已离任");
    }
  }
  if (advanceVersion && start !== week.history.length) week.version++;
}

// 已开班的应到义务按开班时有效的任期计算，不能用结账时的任期覆盖。
// 从现有任期变更记录倒推，旧版尚未封账的周也能核对。已擦除成员不得重新进入名单。
export function participants(ctx, week) {
  if (week.roster) return week.roster;
  const people = new Set();
  const terms = new Map(ctx.org.terms.map(t => [t.member_id, t]));
  const changes = ctx.org.history.filter(e => ["TERM", "END_TERM"].includes(e.action) && terms.has(e.resource_id));
  for (const slot of week.shifts) {
    const day = shiftDate(week, slot);
    const start = clock(week, slot);
    if (start > ctx.now) {
      for (const [id, term] of terms) {
        if (ctx.members.has(id) && !term.ended && term.valid_from <= day && day <= term.valid_until) people.add(id);
      }
      continue;
    }
    const atStart = new Map(terms);
    for (let i = changes.length - 1; i >= 0; i--) {
      const event = changes[i];
      if (Date.parse(event.at) <= start) continue;
      if (event.before.member_id === event.resource_id) atStart.set(event.resource_id, event.before);
      else atStart.delete(event.resource_id);
    }
    for (const [id, term] of atStart) {
      if (!term.ended && term.valid_from <= day && day <= term.valid_until) people.add(id);
    }
  }
  for (const row of week.registrations) {
    if (["ENROLLED", "ON_LEAVE"].includes(row.status)) people.add(row.member_id);
  }
  return [...people].sort();
}

export function stats(week, id) {
  const result = { member_id: id, expected: week.status === "CANCELLED" ? 0 : week.rules.weekly_limit,
    present: 0, late: 0, leave: 0, absent: 0, pending: 0, exempt: 0, credited: 0, records: [] };
  if (week.status === "CANCELLED") return result;
  // 旧快照仍保留全部原件。每班只统计一条，以先获批的请假记录（含其封账更正）为准。
  const byShift = new Map();
  for (const row of week.registrations) {
    if (row.member_id !== id || !["ENROLLED", "ON_LEAVE"].includes(row.status)) continue;
    const previous = byShift.get(row.shift_id);
    if (!previous || (row.status === "ON_LEAVE" && previous.status !== "ON_LEAVE")) byShift.set(row.shift_id, row);
  }
  for (const r of byShift.values()) {
    result.records.push(r.registration_id);
    const mark = r.verification === "DISPUTED" ? "PENDING" : r.mark;
    if (mark === "LATE") result.present++;
    result[mark.toLowerCase()]++;
    const credit = ["PRESENT", "LATE"].includes(mark) ||
      (mark === "EXEMPT" && (week.rules.credit_exempt ?? defaults.credit_exempt)) ||
      (mark === "LEAVE" && week.rules.credit_leave) || (mark === "ABSENT" && week.rules.credit_absence);
    if (credit && (!r.substitute || week.rules.credit_substitute)) result.credited++;
  }
  result.credited = Math.min(result.expected, result.credited);
  result.pending += Math.max(0, result.expected - byShift.size);
  return result;
}
