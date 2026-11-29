import crypto from "node:crypto";
import { ContractError } from "../../contracts/src/index.mjs";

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
  return new ContractError(
    "SCHOOL_PERMISSION_REQUIRED",
    "当前计划缺少有效的校方书面许可和独立双审批，请通过学校官方渠道办理预约"
  );
}
