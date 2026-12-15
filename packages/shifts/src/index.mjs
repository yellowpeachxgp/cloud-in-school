import { createHash } from "node:crypto";
import { ContractError } from "../../contracts/src/index.mjs";
import { bad, conflict, dateOnly, denied, missing, rulesWithExemption, validateCommand } from "./input.mjs";
import { clock, conflicts, context, eligible, leads, organization, participants, reconcile, related, shiftDate, stats } from "./model.mjs";
import { apply, authorize } from "./workflow.mjs";

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  }
  return value;
}

const digest = value => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
const success = (data, code = "SHIFT_OK") => ({ status: 200, code, data: structuredClone(data),
  headers: { "Cache-Control": "private, no-store" } });

function overview({ org, actor, manager }) {
  return { group_id: org.group_id, school_id: org.school_id, version: org.version,
    my_member_id: actor, manager, rules: rulesWithExemption(org.rules), rule_version: org.rule_version,
    terms: org.terms.filter(t => manager || t.member_id === actor),
    weeks: org.weeks.map(({ week_start, status, version }) => ({ week_start, status, version }))
      .sort((a, b) => b.week_start.localeCompare(a.week_start)) };
}

function slotView(ctx, week, slot, registrations) {
  const { actor, store, org } = ctx;
  const enrolled = registrations.filter(r => r.status === "ENROLLED");
  const reasons = conflicts(week, slot, actor);
  const day = shiftDate(week, slot);
  if (!eligible(ctx, actor, day)) reasons.push("OUTSIDE_TERM");
  const share = store.availabilityShares.get(actor);
  if (!share || share.group_id !== org.group_id || share.school_id !== org.school_id ||
      share.status !== "ACTIVE" || !(Date.parse(share.expires_at) > ctx.now) ||
      store.groupMembers.get(actor)?.sharing_level !== "BUSY_BLOCKS_30MIN") {
    reasons.push("NOT_SHARED");
  } else {
    for (const block of store.busyBlocks.values()) {
      if (block.member_id === actor && block.group_id === org.group_id && block.school_id === org.school_id &&
          Date.parse(block.start_at) < clock(week, slot, "end") && Date.parse(block.end_at) > clock(week, slot)) {
        reasons.push("BUSY");
        break;
      }
    }
  }
  return { ...slot, can_manage: Boolean(leads(ctx, week, slot)), conflicts: reasons, enrolled: enrolled.length,
    waiting: registrations.filter(r => r.status === "WAITLISTED").length,
    ...(ctx.today === day && week.status !== "CANCELLED" ?
      { today: enrolled.filter(r => ctx.members.has(r.member_id)).map(r => r.member_id) } : {}) };
}

function redact(row) {
  const { reason, report_reason, verification_reason, partner_registration_id, ...visible } = row;
  return visible;
}

function weekView(ctx, week, exporting) {
  const { manager, actor, org } = ctx;
  const { week_start, version, rule_version, status, rules } = week;
  if (exporting && !manager) denied();
  if (exporting && status !== "CLOSED") conflict("仅可导出已封账的周统计");
  const people = participants(ctx, week);
  const statistics = people.filter(id => manager || id === actor).map(id => stats(week, id));
  const base = { group_id: org.group_id, week_start, version, rule_version, statistics };
  if (exporting) return base;
  const managed = new Set(week.shifts.filter(s => leads(ctx, week, s)).map(s => s.shift_id));
  const shifts = week.shifts.map(slot => slotView(ctx, week, slot,
    week.registrations.filter(r => r.shift_id === slot.shift_id)));
  const registrations = [];
  for (const row of week.registrations) {
    const direct = row.member_id === actor || managed.has(row.shift_id);
    if (!direct && !manager) continue;
    const visible = direct ? { ...row } : redact(row);
    if (row.status === "WAITLISTED") {
      visible.position = week.registrations.filter(r => r.shift_id === row.shift_id &&
        r.status === "WAITLISTED").indexOf(row) + 1;
    }
    registrations.push(visible);
  }
  const readable = new Set(registrations.filter(r => r.member_id === actor ||
    managed.has(r.shift_id)).map(r => r.registration_id));
  const requests = [];
  for (const req of week.requests) {
    // 参与方不能兼任本次审核人。正文与审计沿用同一个决定，避免借部长身份取得对方理由。
    const partner = req.partner_id === actor;
    const direct = req.member_id === actor || (!partner && related(req).some(id => managed.has(id)));
    if (!direct && !manager && !partner) continue;
    const { partner_registration_id, ...visible } = req;
    requests.push(direct ? visible : redact(visible));
    if (direct) readable.add(req.request_id);
  }
  const history = [];
  for (const event of week.history) {
    if (readable.has(event.resource_id)) history.push(event);
    else if (manager) history.push({ ...redact(event), before: redact(event.before), after: redact(event.after) });
  }
  return { ...base, my_member_id: actor, manager, status, rules: rulesWithExemption(rules), shifts, registrations, requests, history };
}

export class ShiftService {
  constructor(store, community) {
    this.store = store;
    this.community = community;
  }

  handle({ auth, params, method, query, body, headers, nowMs }, exporting = false) {
    // 共享鉴权也支持网页会话。排班只接受已验证的 Bearer，重放和导出同样检查。
    if (auth?.auth_kind !== "DEVICE_BEARER") {
      throw new ContractError("CLOUD_AUTH_REQUIRED", "排班需要有效的 Bearer 身份凭证");
    }
    this.store.assertStorageWritable();
    if (query.size) bad("排班接口不接受查询参数");
    const group = this.community._requireActiveGroup(params.groupId);
    const member = this.community._requireVisibleMember(group, auth);
    if (group.type !== "club" || member.school_id !== group.school_id) denied();
    const key = params.weekStart === undefined ? null : dateOnly(params.weekStart, true);
    const previous = this.store.shiftOrganizations.get(group.id);
    const org = previous ? structuredClone(previous) : organization(group);
    const ctx = context(this.store, org, member, nowMs, body?.reason);
    if (!ctx.manager && !eligible(ctx, member.id)) denied();
    const week = org.weeks.find(w => w.week_start === key);
    if (method === "GET") {
      if (body != null) bad("读取排班不需要请求体");
      // 只投影当前可操作状态，不生成审计，也不把未提交的版本返回给客户端。
      if (week) reconcile({ ...ctx, readOnly: true }, week);
      return success(key ? weekView(ctx, week ?? missing(), exporting) : overview(ctx));
    }
    validateCommand(body, key);
    const values = Object.entries(headers).filter(([k]) => k.toLowerCase() === "idempotency-key");
    const token = values[0]?.[1];
    if (values.length !== 1 || typeof token !== "string" || !/^[a-zA-Z0-9_.:-]{8,128}$/.test(token)) {
      bad("请提供唯一、有效的幂等键");
    }
    authorize(ctx, week, body);
    const hash = digest([member.id, token]);
    const signature = digest([key, body]);
    const old = org.receipts.find(r => r.key === hash);
    if (old) {
      if (old.signature !== signature) conflict("同一幂等键不能用于不同的请求");
      return success(old.data, "REQUEST_DUPLICATE");
    }
    const data = { group_id: group.id, action: body.action, ...(key ? { week_start: key } : {}),
      ...apply(ctx, week, key, body) };
    org.receipts.push({ member_id: member.id, key: hash, signature, data });
    // 无异步间隙。整组草稿和幂等回执一次发布，复用群服务的发布前回滚及发布后隔离。
    return this.community._commitWithReceipt(undo => {
      undo.push(() => previous ? this.store.shiftOrganizations.set(group.id, previous) :
        this.store.shiftOrganizations.delete(group.id));
      this.store.shiftOrganizations.set(group.id, org);
      return success(data, "SHIFT_APPLIED");
    }, null, nowMs);
  }
}
