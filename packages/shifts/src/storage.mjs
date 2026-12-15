import { dateOnly, marks, validateRules, validateSlot } from "./input.mjs";
import { active, activeBinding, audit, context, currentTerm, overlaps, reconcile, slotOf, stripCopiedReasons } from "./model.mjs";

// 退群与群服务共用一次快照发布。新入群取得新的 member_id，不能继承原任命。
export function endShiftMembership(store, member, actor, now, undo) {
  finishTerm(store, member, now, "群成员任期结束", actor, undo);
}

// 同校仍有有效绑定时，群内值班资格不变。最后一条失效时只结束值班任期，不改动群身份。
// 由解绑级联统一落盘，自动递补的审计不向候补人披露原成员的解绑信息。
export function endUnboundShiftTerms(store, userId, schoolId, now) {
  if (!store.shiftOrganizations.size) return;
  for (const binding of store.schoolBindings.values()) {
    if (binding.cloud_user_id === userId && activeBinding(binding, schoolId)) return;
  }
  for (const member of store.groupMembers.values()) {
    if (member.cloud_user_id !== userId || member.school_id !== schoolId || member.status !== "ACTIVE") continue;
    if (store.shiftOrganizations.get(member.group_id)?.school_id !== schoolId) continue;
    finishTerm(store, member, now, "同校值班资格失效");
  }
}

function finishTerm(store, member, now, reason, actor, undo) {
  const old = store.shiftOrganizations?.get(member.group_id);
  if (!old) return;
  const org = structuredClone(old);
  const term = currentTerm(org, member.id);
  if (!term || term.ended) return;
  const ctx = context(store, org, actor, now, reason);
  audit(ctx, org, "END_TERM", member.id, term, { ...term, ended: true });
  term.ended = true;
  org.version++;
  for (const week of org.weeks) reconcile(ctx, week);
  undo?.push(() => store.shiftOrganizations.set(member.group_id, old));
  store.shiftOrganizations.set(member.group_id, org);
}

export function shiftMembershipIds(store, userId) {
  return new Set(Array.from(store.groupMembers.values()).filter(m => m.cloud_user_id === userId).map(m => m.id));
}

export function exportMyShifts(store, userId) {
  const mine = shiftMembershipIds(store, userId);
  const entries = [];
  for (const org of store.shiftOrganizations.values()) {
    for (const term of org.terms.filter(t => mine.has(t.member_id))) {
      const weeks = [];
      for (const week of org.weeks) {
        const registrations = week.registrations.filter(r => r.member_id === term.member_id)
          .map(({ reason, ...own }) => own);
        const requests = week.requests.filter(r => r.member_id === term.member_id)
          .map(({ partner_id, partner_registration_id, ...own }) => own);
        const shifts = week.shifts.filter(s => s.leader_id === term.member_id ||
          registrations.some(r => r.shift_id === s.shift_id)).map(({ leader_id, ...slot }) => slot);
        if (shifts.length) weeks.push({ week_start: week.week_start, status: week.status,
          rule_version: week.rule_version, shifts, registrations, requests });
      }
      entries.push({ group_id: org.group_id, term, weeks });
    }
  }
  return structuredClone(entries);
}

// 旧版在每次核对和补记时复制整行。即使旧操作人已擦除，也能按字段删除孤立副本。
export function cleanShiftHistory(organizations) {
  let changed = false;
  for (const org of organizations.values()) {
    for (const scope of [org, ...org.weeks]) {
      for (const event of scope.history) {
        if (stripCopiedReasons(event.before)) changed = true;
        if (stripCopiedReasons(event.after)) changed = true;
      }
    }
  }
  return changed;
}

function anonymizeAttendance(week, erased) {
  const writers = new Map();
  // 历史按追加顺序保存。同一时刻有多次补记时，以最后一条决定当前理由的归属。
  for (const event of week.history) {
    if (!["ATTENDANCE", "CORRECT"].includes(event.action)) continue;
    writers.set(event.resource_id, event.actor_id);
    if (erased.has(event.actor_id)) {
      delete event.actor_id;
      delete event.reason;
    }
  }
  for (const row of week.registrations) {
    if (erased.has(writers.get(row.registration_id))) delete row.reason;
  }
}

// 仅在数据删除隔离副本中运行。先取成员编号，等群组级联结束后再处理残存周表。
export function purgeShifts(store, ids, now) {
  cleanShiftHistory(store.shiftOrganizations);
  let removed = 0;
  for (const [key, org] of store.shiftOrganizations) {
    if (!store.groups.has(key)) {
      store.shiftOrganizations.delete(key);
      removed++;
      continue;
    }
    const erased = new Set([...ids].filter(id => currentTerm(org, id) ||
      org.receipts.some(r => r.member_id === id) || org.history.some(event => event.actor_id === id) ||
      org.weeks.some(w => w.history.some(event => event.actor_id === id))));
    if (!erased.size) continue;
    const ctx = context(store, org, null, now);
    const keepEvent = event => ![...erased].some(id => JSON.stringify(event).includes(id));
    org.terms = org.terms.filter(t => !erased.has(t.member_id));
    org.receipts = org.receipts.filter(r => !erased.has(r.member_id));
    for (const r of org.receipts) {
      if (erased.has(r.data.resource_id)) r.data.resource_id = "erased";
    }
    // 保留其他成员的任期依据，去除已擦除管理人的标识与说明。
    for (const event of org.history) {
      if (["TERM", "END_TERM"].includes(event.action) && erased.has(event.actor_id)) {
        delete event.actor_id;
        delete event.reason;
      }
    }
    org.history = org.history.filter(keepEvent);
    org.version++;
    removed += erased.size;
    for (const week of org.weeks) {
      const touched = week.history.some(event => !keepEvent(event)) ||
        week.roster?.some(id => erased.has(id)) || week.registrations.some(r => erased.has(r.member_id)) ||
        week.shifts.some(s => erased.has(s.leader_id)) ||
        week.requests.some(r => erased.has(r.member_id) || erased.has(r.partner_id));
      if (!touched) continue;
      anonymizeAttendance(week, erased);
      week.history = week.history.filter(keepEvent);
      week.registrations = week.registrations.filter(r => !erased.has(r.member_id));
      week.requests = week.requests.filter(r => !erased.has(r.member_id) && !erased.has(r.partner_id));
      if (week.roster) week.roster = week.roster.filter(id => !erased.has(id));
      // 先清理未封账周的旧审批并递补，再清除历史表中的离任部长标识。
      reconcile(ctx, week);
      for (const slot of week.shifts) if (erased.has(slot.leader_id)) delete slot.leader_id;
      week.history = week.history.filter(keepEvent);
      week.version++;
    }
  }
  return { removed };
}

function invariant(ok) {
  if (!ok) throw new Error("服务社排班快照不完整或归属不一致");
}

function unique(rows, field) {
  invariant(Array.isArray(rows));
  const ids = new Set(rows.map(row => row[field]));
  invariant(!ids.has(undefined) && ids.size === rows.length);
  return ids;
}

export function validateShiftSnapshot(raw, groups, members) {
  if (raw === undefined) return; // 兼容尚未建立服务社的旧快照。
  invariant(Array.isArray(raw) && new Map(raw).size === raw.length);
  for (const [key, org] of raw) {
    const group = groups.get(key);
    invariant(group?.type === "club" && org.group_id === key && group.school_id === org.school_id);
    invariant(Number.isSafeInteger(org.version) && org.version >= org.rule_version && org.rule_version > 0);
    validateRules(org.rules);
    const ids = unique(org.terms, "member_id");
    for (const t of org.terms) {
      const member = members.get(t.member_id);
      invariant(member?.group_id === key && member.school_id === org.school_id);
      invariant(["MEMBER", "LEADER"].includes(t.role) && typeof t.ended === "boolean" &&
        dateOnly(t.valid_from) <= dateOnly(t.valid_until));
    }
    unique(org.receipts, "key");
    for (const receipt of org.receipts) {
      invariant(ids.has(receipt.member_id) || members.get(receipt.member_id)?.group_id === key);
      invariant(receipt.data.group_id === key && /^[a-f0-9]{64}$/.test(receipt.key) &&
        /^[a-f0-9]{64}$/.test(receipt.signature));
    }
    unique(org.weeks, "week_start");
    for (const week of org.weeks) {
      dateOnly(week.week_start, true);
      validateRules(week.rules);
      invariant(Number.isSafeInteger(week.version) && week.version > 0 && week.rule_version <= org.rule_version &&
        ["OPEN", "CANCELLED", "CLOSED"].includes(week.status) && Array.isArray(week.history));
      const slots = unique(week.shifts, "shift_id");
      invariant(slots.size > 0 && slots.size <= 21);
      const records = unique(week.registrations, "registration_id");
      unique(week.requests, "request_id");
      for (const slot of week.shifts) {
        const { shift_id, ...definition } = slot;
        if (slot.leader_id !== undefined) invariant(ids.has(slot.leader_id));
        validateSlot(definition, true);
        const rows = week.registrations.filter(r => r.shift_id === slot.shift_id);
        invariant(rows.filter(r => r.status === "ENROLLED").length <= slot.capacity &&
          rows.filter(r => r.status === "WAITLISTED").length <= slot.waitlist_capacity);
      }
      const assigned = new Map();
      for (const row of week.registrations) {
        invariant(ids.has(row.member_id) && slots.has(row.shift_id) && marks.includes(row.mark) &&
          ["ENROLLED", "WAITLISTED", "ON_LEAVE", "WITHDRAWN", "CANCELLED", "REPLACED", "DEPARTED"].includes(row.status));
        if (!active(row)) continue;
        const slot = slotOf(week, row.shift_id);
        const prior = assigned.get(row.member_id) ?? [];
        invariant(prior.length < week.rules.weekly_limit && !prior.some(s => overlaps(s, slot)));
        prior.push(slot);
        assigned.set(row.member_id, prior);
      }
      for (const req of week.requests) {
        invariant(ids.has(req.member_id) && slots.has(req.shift_id) && records.has(req.registration_id) &&
          (!req.partner_id || ids.has(req.partner_id)) && (!req.target_shift_id || slots.has(req.target_shift_id)) &&
          (!req.partner_registration_id || records.has(req.partner_registration_id)) &&
          req.approved_shifts.every(id => id === req.shift_id || id === req.target_shift_id));
      }
      invariant(week.status === "OPEN" || week.roster.every(id => ids.has(id)));
    }
  }
}
