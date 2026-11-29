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

export function seedSyntheticSchoolAuthorization(app, verifiedSubject = null) {
  const integration = app.store.schoolIntegrations.get("haut");
  Object.assign(integration, syntheticSchoolAuthorization());
  app.schoolProvider.clockNow = (eventTime) => eventTime ?? Date.now();
  if (verifiedSubject) {
    app.schoolProvider.validateWslibTokenOnline = async () => ({ userNo: verifiedSubject });
  }
}

export function syntheticProviderWriteContext(job, plan, provider, verifiedSubject) {
  if (provider) {
    provider.clockNow = (eventTime) => eventTime;
    provider.validateWslibTokenOnline = async () => ({ userNo: verifiedSubject });
  }
  const schoolIntegration = syntheticSchoolAuthorization();
  job.capability = "AUTHORIZED_AUTOMATION";
  plan.school_authorization_digest = schoolBookingAuthorizationDigest(schoolIntegration, {
    schoolId: "haut",
    providerId: "school.haut.library",
    nowMs: Date.now()
  });
  return { schoolIntegration, assertLiveWriteAuthorized() {} };
}

export function syntheticCancellationProvider(provider) {
  const cancel = provider.cancelLiveSeatBooking.bind(provider);
  provider.clockNow = () => Date.parse("2030-01-02T12:00:00+08:00");
  provider.cancelLiveSeatBooking = (args) => {
    provider.validateWslibTokenOnline = async () => ({ userNo: args.binding.student_no });
    return cancel({ ...args, assertLiveWriteAuthorized() {} });
  };
  return provider;
}

export function authorizeSyntheticHistoricalPlan(app, job, plan) {
  seedSyntheticSchoolAuthorization(app);
  syntheticProviderWriteContext(job, plan);
  plan.execution_mode = "CLOUD_HOSTED";
  plan.policy_version = app.schoolProvider.getRules().rule_version;
  return plan;
}
