import { schoolBookingAuthorizationDigest } from "../../packages/school-spi/src/booking-write-policy.mjs";

export function syntheticSchoolAuthorization(overrides = {}) {
  return {
    school_id: "haut",
    provider_id: "school.haut.library",
    enabled: true,
    kill_switch: false,
    capability_status: "AUTHORIZED_AUTOMATION",
    authorization_evidence_ref: "synthetic-written-authorization",
    approver_primary_ref: "synthetic-primary",
    approver_secondary_ref: "synthetic-secondary",
    authorization_expires_at: "2099-01-01T00:00:00Z",
    ...overrides
  };
}

export function seedSyntheticSchoolAuthorization(app) {
  const integration = app.store.schoolIntegrations.get("haut");
  Object.assign(integration, syntheticSchoolAuthorization());
}

export function syntheticProviderWriteContext(job, plan) {
  const schoolIntegration = syntheticSchoolAuthorization();
  job.capability = "AUTHORIZED_AUTOMATION";
  plan.school_authorization_digest = schoolBookingAuthorizationDigest(schoolIntegration, {
    schoolId: "haut",
    providerId: "school.haut.library",
    nowMs: Date.now()
  });
  return { job, plan, schoolIntegration, assertLiveWriteAuthorized() {} };
}
