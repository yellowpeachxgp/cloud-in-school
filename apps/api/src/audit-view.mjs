import { createHash } from "node:crypto";
import { ContractError } from "../../../packages/contracts/src/index.mjs";

const rolesForAudit = ["PLATFORM_OWNER", "OPERATIONS_ADMIN", "SECURITY_AUDITOR"];
export const canReadAudit = roles => rolesForAudit.some(role => roles.includes(role));
const financial = /REFUND|DEBIT|FINANC|PAYMENT|BILLING|WALLET|ORDER|LEDGER|RECONCIL|PRICE|QUOTE|MICROPEACH/i;
const code = value => typeof value === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(value);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const safeRef = value => typeof value === "string" && (uuid.test(value) ||
  (/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(value) && !/\d{6}|token|cookie|secret|passw|bearer|private|session/i.test(value)));
const hidden = "[REDACTED]";
const states = new Set([
  "ACTIVE", "DISABLED", "ENABLED", "PENDING", "UNINSTALLED", "QUARANTINED", "TRUSTED", "COMPROMISED",
  "MOCK_ONLY", "AUTHORIZED", "VERIFIED", "UNVERIFIED", "SCHOOL_VERIFIED", "REVOKED", "STOP_REQUESTED",
  "ARMED", "QUEUED", "PRECHECK_OK", "FINAL_CHECK_OK", "READY_TO_FIRE", "CONFIRMED", "SCHOOL_CONFIRMED",
  "CANCELLED", "SCHOOL_CANCELLED", "CANCEL_RESULT_UNKNOWN", "CANCEL_IN_PROGRESS", "MANUAL_ACTION_REQUIRED",
  "NOT_REQUESTED", "NEEDS_RECONFIRMATION", "DELEGATION_STOPPED_SCHOOL_CONFIRMED", "DELEGATION_STOPPED_RESULT_UNKNOWN",
  "PENDING_APPROVAL", "APPROVED", "EXECUTING", "PAID", "REFUNDED", "PAYMENT_DUE", "NOT_REQUIRED",
  "DEBIT_PENDING", "FAILED", "RESULT_UNKNOWN", "EXPIRED", "REJECTED", "SUCCESS", "COMPLETED"
]);
const pageSize = 20;

function reference(value, sensitive) {
  if (!sensitive && safeRef(value)) return value;
  if (typeof value !== "string" || !value.trim()) return hidden;
  // 只为同一对象的历史检索提供稳定代号。明文不进入搜索属性和链接。
  return "ref-" + createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function time(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// 仅投影明确允许公开的状态。作者备注、核验材料、自由文本和未识别的嵌套字段一律不透传。
function fields(record) {
  const result = {};
  if (!record || typeof record !== "object") return result;
  for (const k of ["kill_switch", "enabled", "pinned", "auto_disabled"]) {
    if (typeof record[k] === "boolean") result[k] = record[k];
  }
  for (const k of ["state", "status", "capability_status", "security_state", "school_cancellation_state"]) {
    if (states.has(record[k])) result[k] = record[k];
  }
  for (const k of ["version", "clubs_count", "channels_count", "disabled_installations"]) {
    if (Number.isSafeInteger(record[k]) && record[k] >= 0) result[k] = record[k];
  }
  return result;
}

const reasons = new Set(["MANUAL_CHANGE", "MAINTENANCE", "SERVICE_INCIDENT", "SERVICE_RESTORED", "ISOLATED_CHECK"]);
function auditReason(value) {
  return reasons.has(value) ? value : value == null || value === "" ? null : hidden;
}

function project(event) {
  const { id, actor_kind, action, outcome, resource_kind, detail } = event;
  const created_at = time(event.created_at);
  if (typeof id !== "string" || !uuid.test(id) || !code(action) || !code(actor_kind) || !code(outcome) ||
      !created_at || typeof resource_kind !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(resource_kind)) return null;
  const summary = detail != null && {
    ...fields(detail), before: fields(detail.before), after: fields(detail.after),
    reason: auditReason(detail.reason_code ?? detail.reason), business_at: time(detail.business_at)
  };
  return {
    id, created_at, action, actor_kind, outcome, resource_kind,
    actor_ref: reference(event.actor_ref, !["ADMIN", "SYSTEM"].includes(actor_kind)),
    resource_ref: reference(event.resource_ref, /credential|user|session|binding|device|contact|parcel/.test(resource_kind)),
    operation: actor_kind === "ADMIN" || actor_kind === "FINANCE_OPERATOR" || Object.keys(summary?.before ?? {}).length > 0 || Object.keys(summary?.after ?? {}).length > 0,
    detail: summary || null
  };
}

// 控制台和现有管理接口共用同一个权限及字段边界。读取时重新取角色，禁止跨请求复用。
function readVisibleEvents(store, auth, recent = false) {
  const roles = store.getUserRoles(auth.cloudUserId);
  store.requireRole({ cloudUserId: auth.cloudUserId, roles }, rolesForAudit);
  const finance = roles.includes("PLATFORM_OWNER") || roles.includes("FINANCE_OPERATOR");
  const events = [];
  let incomplete = false;
  let total = 0;
  const rows = store.auditEvents;
  if (!Array.isArray(rows)) throw new ContractError("READINESS_UNAVAILABLE", "审计记录暂不可用");
  // 最近十条按原始追加顺序划窗，权限过滤后不拿更早的事件补位。
  const start = recent ? Math.max(0, rows.length - 10) : 0;
  for (let i = 0; i < rows.length; i++) {
    try {
      const row = rows[i];
      if (!finance && (financial.test(row?.actor_kind) || financial.test(row?.resource_kind) || financial.test(row?.action) || financial.test(row?.outcome))) continue;
      const safe = project(row);
      if (!safe) {
        incomplete = true;
        continue;
      }
      total++;
      if (i >= start) events.push(safe);
    } catch {
      incomplete = true;
    }
  }
  return { events, incomplete, total: incomplete ? null : total };
}

export function listAdminAuditEvents(store, auth) {
  const { events, incomplete } = readVisibleEvents(store, auth);
  return { status: 200, code: "ADMIN_AUDIT_EVENTS_LISTED", data: { events },
    meta: { incomplete }, headers: { "cache-control": "private, no-store" } };
}

const sources = {
  school_integration: ["schoolIntegrations", "schools", "school_id"],
  reservation_job: ["reservationJobs", "jobs", "id"],
  job: ["reservationJobs", "jobs", "id"],
  reservation_order: ["reservationOrders", "orders", "id"],
  refund_request: ["refundRequests", "orders", "id"]
};

function business(store, event) {
  const source = Object.hasOwn(sources, event.resource_kind) && sources[event.resource_kind];
  if (!source || !safeRef(event.resource_ref) || event.resource_ref.startsWith("ref-")) return null;
  const [table, page, key] = source;
  try {
    const row = store[table].get(event.resource_ref);
    if (!row || row[key] !== event.resource_ref) return { missing: true };
    const record = fields(row);
    if (page === "orders" && states.has(row.payment_state)) record.payment_state = row.payment_state;
    if (page === "jobs" && (row._stopPersistencePending || store.reservationPlans.get(row.plan_id)?._stopPersistencePending)) {
      return { pending: true };
    }
    return { page, record, at: time(row.updated_at) };
  } catch {
    return { failed: true };
  }
}

function dateStart(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return NaN;
  const midnight = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) return NaN;
  return midnight - 8 * 3600000;
}

export function auditReport(store, auth, query, recent = false) {
  const operations = !recent && query.get("view") === "operations";
  const failure = error => ({ operations, error, rows: [] });
  let result;
  try {
    result = readVisibleEvents(store, auth, recent);
  } catch (err) {
    if (err?.code === "FORBIDDEN") throw err;
    return failure("审计记录读取失败，请稍后重试。");
  }
  const { events, incomplete } = result;
  const newest = events.at(-1)?.id;
  const oldest = events[0]?.id;
  const sort = list => list.reverse().sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (recent) {
    return { rows: sort(events), total: result.total, incomplete };
  }
  const input = key => query.get(key)?.trim() || "";
  const filters = Object.fromEntries(["from", "to", "object", "action", "actor", "outcome", "q"].map(k => [k, input(k)]));
  const from = filters.from ? dateStart(filters.from) : -Infinity;
  const end = filters.to ? dateStart(filters.to) + 86400000 : Infinity;
  if (!(from < end)) return failure("日期无效或开始日期晚于结束日期，请重新筛选。");
  if (Object.values(filters).some(value => value.length > 128 || /[\p{Cc}\p{Cf}<>@]|\bBearer\s|\d{10,}/iu.test(value.split(":").map(part => part.replace(uuid, "")).join(":")))) {
    return failure("请使用事件代码、对象编号或页面代号筛选，不要填写个人资料。");
  }
  // 按追加顺序冻结两端，再按业务要求排序。新事件不挤动后续页，已轮换的范围不可冒充完整结果。
  const anchor = input("anchor") || newest;
  const first = input("first") || oldest;
  const index = events.findIndex(row => row.id === anchor);
  if (first !== oldest || (anchor && index < 0)) return failure("可见记录范围已变化，请重新读取。");
  const includes = (text, term) => text.toLowerCase().includes(term.toLowerCase());
  const exact = input("exact") === "1";
  const matches = events.slice(0, index + 1).filter(row => {
    const object = row.resource_kind + ":" + row.resource_ref;
    const sameJob = row.resource_kind === "job" && "reservation_job:" + row.resource_ref === filters.object;
    const at = Date.parse(row.created_at);
    return (!operations || row.operation) && at >= from && at < end &&
      (exact ? object === filters.object || sameJob : includes(object, filters.object)) &&
      includes(row.action, filters.action) && includes(row.actor_kind + " " + row.actor_ref, filters.actor) &&
      includes(row.outcome, filters.outcome) &&
      includes([row.actor_kind, row.actor_ref, row.action, object, row.outcome].join(" "), filters.q);
  });
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const selected = input("event");
  sort(matches);
  const position = selected ? matches.findIndex(row => row.id === selected) : -1;
  const page = position >= 0 ? Math.floor(position / pageSize) + 1 :
    Math.max(1, Math.min(pages, Number.parseInt(input("page"), 10) || 1));
  const rows = matches.slice((page - 1) * pageSize, page * pageSize);
  const event = matches[position];
  return { operations, filters, exact, anchor, first, fresh: anchor !== newest,
    page, pages, rows, incomplete, total: incomplete ? null : matches.length, unavailable: Boolean(selected && !event),
    selected: event ? { event, business: business(store, event) } : null };
}

// 在首次异步失效通知之前完成业务与审计的同次发布，避免并发操作改写前一条记录的结果。
export function commitSchoolChange(store, auth, school, patch, action, outcome, reason) {
  store.assertStorageWritable();
  const previous = { ...school };
  const history = store.auditEvents.slice();
  const keys = Object.keys(patch);
  const select = row => fields(Object.fromEntries(keys.map(key => [key, row[key]])));
  const business_at = new Date().toISOString();
  try {
    Object.assign(school, patch, { updated_at: business_at });
    store.recordAudit({
      actor_kind: "ADMIN", actor_ref: auth.cloudUserId, action, resource_kind: "school_integration",
      resource_ref: school.school_id, outcome,
      detail: { before: select(previous), after: select(school), reason_code: auditReason(reason), business_at }
    });
    store.flushSnapshotStrictSync();
    return { ...school };
  } catch (err) {
    if (!err.commitPublished && err.code !== "STORAGE_COMMIT_UNKNOWN") {
      for (const key of [...keys, "updated_at"]) if (!Object.hasOwn(previous, key)) delete school[key];
      Object.assign(school, previous);
      store.auditEvents.splice(0, store.auditEvents.length, ...history);
    }
    throw err;
  }
}
