import crypto from "node:crypto";
import { ContractError } from "../../contracts/src/index.mjs";

// 区分本地写入断言与学校返回的会话过期，避免将本地拒绝当成可重试的学校请求。
export class SchoolWriteAuthorizationError extends ContractError {}

export function isSchoolWriteBlocked(error) {
  return error instanceof SchoolWriteAuthorizationError || [
    "CONSENT_WITHDRAWN", "SCHOOL_KILL_SWITCH_ACTIVE",
    "STORAGE_PERSISTENCE_FAILED", "STORAGE_COMMIT_UNKNOWN"
  ].includes(error?.code);
}

export function requireVerifiedSchoolSubject(userInfo, expectedSubject = "") {
  const value = userInfo?.userNo;
  const subject = typeof value === "string" || Number.isSafeInteger(value) ? String(value).trim() : "";
  if (
    !/^[\p{L}\p{N}_.@-]{1,128}$/u.test(subject) ||
    /^(null|undefined|none|nil)$/i.test(subject) ||
    (expectedSubject && subject !== expectedSubject)
  ) {
    throw new SchoolWriteAuthorizationError("SCHOOL_AUTH_EXPIRED", "学校只读校验缺少与当前绑定一致的账号主体");
  }
  return subject;
}

export function getShanghaiLocalParts(nowMs) {
  const shifted = new Date(Number(nowMs) + 8 * 3600 * 1000).toISOString();
  return { localDate: shifted.slice(0, 10), localTime: shifted.slice(11, 19) };
}

export function assertSchoolWriteWindowOpen(rules, nowMs, targetDate = null) {
  const { localDate, localTime } = Number.isFinite(nowMs) ? getShanghaiLocalParts(nowMs) : {};
  if (
    !localTime ||
    !rules?.window_start ||
    !rules?.window_end_exclusive ||
    localTime < rules.window_start ||
    localTime >= rules.window_end_exclusive ||
    (targetDate !== null && targetDate !== localDate)
  ) {
    throw new SchoolWriteAuthorizationError("BOOKING_WINDOW_CLOSED", "当前已超出学校预约写入窗口");
  }
}

function cleanReference(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function schoolBookingAuthorizationDigest(integration, { schoolId, providerId, nowMs }) {
  if (
    !schoolId ||
    !providerId ||
    integration?.school_id !== schoolId ||
    integration?.provider_id !== providerId ||
    integration.enabled !== true ||
    integration.kill_switch !== false ||
    integration.capability_status !== "AUTHORIZED_AUTOMATION"
  ) return null;

  const evidence = cleanReference(integration.authorization_evidence_ref);
  const primary = cleanReference(integration.approver_primary_ref);
  const secondary = cleanReference(integration.approver_secondary_ref);
  const expiresAt = integration.authorization_expires_at;
  const hasExplicitTimeZone = typeof expiresAt === "string" &&
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/.test(expiresAt);
  if (!(expiresAt instanceof Date) && !hasExplicitTimeZone) return null;
  const expiresMs = new Date(expiresAt).getTime();
  if (
    !evidence ||
    !primary ||
    !secondary ||
    primary.toLowerCase() === secondary.toLowerCase() ||
    !Number.isFinite(nowMs) ||
    !(expiresMs > nowMs)
  ) return null;

  return crypto.createHash("sha256")
    .update(JSON.stringify([schoolId, providerId, evidence, primary, secondary, expiresMs]))
    .digest("hex");
}

export function schoolBookingPermissionRequired() {
  return new SchoolWriteAuthorizationError(
    "SCHOOL_PERMISSION_REQUIRED",
    "当前计划缺少有效的校方书面许可和独立双审批，请通过学校官方渠道办理预约"
  );
}
