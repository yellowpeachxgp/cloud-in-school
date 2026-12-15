import { ContractError, jsonNumberLiteralAt } from "../../contracts/src/index.mjs";

export const bad = message => { throw new ContractError("BAD_REQUEST", message); };
export const denied = () => { throw new ContractError("GROUP_PERMISSION_DENIED", "当前任期或班次权限不足"); };
export const conflict = message => { throw new ContractError("CONFLICT", message); };
export const missing = () => { throw new ContractError("NOT_FOUND", "没有对应的排班记录"); };
export const marks = ["PRESENT", "LATE", "LEAVE", "ABSENT", "EXEMPT", "PENDING"];
export const defaults = {
  days: [1, 3, 4, 5], start: "19:00", end: "21:00", location: "F01 W111",
  capacity: 1, waitlist_capacity: 1, weekly_limit: 1,
  credit_absence: false, credit_leave: false, credit_substitute: true, credit_exempt: true
};

const admin = {
  CONFIGURE: "expected_version reason rules?",
  TERM: "expected_version member_id role valid_from valid_until reason",
  END_TERM: "expected_version member_id reason"
};
const weekly = {
  PUBLISH: "expected_version reason leader_id? shifts?",
  ASSIGN: "expected_version shift_id leader_id reason",
  EDIT: "expected_version shift_id location capacity waitlist_capacity reason",
  CANCEL_WEEK: "expected_version reason",
  JOIN: "shift_id",
  WITHDRAW: "registration_id reason",
  LEAVE: "registration_id reason",
  SWAP: "registration_id partner_id target_shift_id reason",
  SUBSTITUTE: "registration_id partner_id reason",
  RESPOND: "request_id accept reason",
  WITHDRAW_REQUEST: "request_id reason",
  REVIEW: "expected_version request_id shift_id approve reason",
  REPORT: "registration_id claim reason",
  ATTENDANCE: "expected_version registration_id mark reason",
  VERIFY: "expected_version registration_id agree reason",
  CLOSE: "expected_version reason",
  CORRECT: "expected_version registration_id mark reason"
};

export function dateOnly(value, monday = false) {
  if (typeof value !== "string" || !/^20\d\d-\d\d-\d\d$/.test(value)) bad("日期须为本世纪的公历日期");
  const date = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value ||
      (monday && date.getUTCDay() !== 1)) bad("日期无效或周键不是周一");
  return value;
}

function integer(value, lower, upper, literal) {
  if (!Number.isSafeInteger(value) || value < lower || value > upper ||
      (literal != null && literal !== String(value))) bad("排班数量或版本须为范围内的整数");
}

function exact(row, spec) {
  if (!row || typeof row !== "object" || Array.isArray(row)) bad("需要排班对象");
  const keys = spec.split(" ");
  if (keys.some(k => !k.endsWith("?") && !Object.hasOwn(row, k))) bad("缺少排班字段");
  for (const [key, value] of Object.entries(row)) {
    if (!keys.includes(key) && !keys.includes(key + "?")) bad("排班字段不在允许列表");
    if (key.endsWith("_id") && (typeof value !== "string" ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value))) bad("请使用有效的资源编号");
    if (key === "reason" || key === "location") {
      if (typeof value !== "string" || !value.trim() || value.trim() !== value ||
          value.length > (key === "location" ? 80 : 200) || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) bad("地点或理由为空、超长或含无效字符");
    }
    if (["start", "end"].includes(key) && (typeof value !== "string" ||
        !/^(?:[01]\d|2[0-3]):[03]0$/.test(value))) bad("请使用北京时间整点或半点");
    if ((key.startsWith("credit_") || ["accept", "approve", "agree"].includes(key)) &&
        typeof value !== "boolean") bad("需明确选择是或否");
    const limits = { day: [1, 7], weekly_limit: [1, 7], capacity: [1, 100],
      waitlist_capacity: [0, 200], expected_version: [0, 2147483647] };
    if (Object.hasOwn(limits, key)) integer(value, ...limits[key], jsonNumberLiteralAt(row, "$." + key));
  }
  if (row.start && row.start >= row.end) bad("班次结束不能早于或等于开始");
}

// 旧请求和旧周表只补缺省的豁免字段，不能用组织的新规则覆盖历史周。
export function rulesWithExemption(rules) {
  return { credit_exempt: defaults.credit_exempt, ...rules };
}

export function validateRules(row) {
  exact(row, Object.keys(defaults).map(k => k === "credit_exempt" ? "credit_exempt?" : k).join(" "));
  if (!Array.isArray(row.days) || row.days.length < 1 || row.days.length > 7 ||
      new Set(row.days).size !== row.days.length) bad("请指定不重复的值班日");
  row.days.forEach((d, i) => integer(d, 1, 7, jsonNumberLiteralAt(row.days, "$[" + i + "]")));
}

export function validateSlot(row, allowVacancy = false) {
  exact(row, "day start end location capacity waitlist_capacity leader_id" + (allowVacancy ? "?" : ""));
}

export function validateCommand(body, week) {
  const fields = week ? weekly : admin;
  if (typeof body?.action !== "string" || !Object.hasOwn(fields, body.action)) bad("不支持该排班操作");
  exact(body, "action " + fields[body.action]);
  if (Object.hasOwn(body, "rules")) validateRules(body.rules);
  if (body.action === "TERM") {
    if (!["LEADER", "MEMBER"].includes(body.role) || dateOnly(body.valid_from) > dateOnly(body.valid_until)) {
      bad("任期或角色无效");
    }
  }
  if (body.action === "PUBLISH") {
    if (Object.hasOwn(body, "leader_id") === Object.hasOwn(body, "shifts")) bad("请选择默认班次或逐班设置");
    if (Object.hasOwn(body, "shifts")) {
      if (!Array.isArray(body.shifts) || !body.shifts.length || body.shifts.length > 21) bad("每周须有一至二十一个班次");
      body.shifts.forEach(slot => validateSlot(slot));
    }
  }
  if (Object.hasOwn(body, "mark") && !marks.includes(body.mark)) bad("考勤状态不支持");
  if (Object.hasOwn(body, "claim") && !["PRESENT", "LATE", "ABSENT"].includes(body.claim)) bad("本人申报状态不支持");
}
