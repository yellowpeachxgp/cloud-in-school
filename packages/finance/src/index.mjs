import crypto from "node:crypto";
import { ContractError } from "../../contracts/src/index.mjs";

/**
 * Direct XPEACH SSO 🍑 Wallet Synchronization & Post-Confirmation Deduction Engine.
 * - Uses 🍑 directly as the unified currency from XPEACH SSO (`GET /api/v1/users/:uuid/peach` & `POST /api/v1/users/:uuid/peach/adjust`).
 * - Deterministic idempotency keys:
 *   - Debit:  `dis:reservation:<orderUUID>:debit:v1`
 *   - Refund: `dis:reservation:<orderUUID>:refund:v1`
 */
export const MICROPEACH_PER_PEACH = 10_000;
export const FINANCE_WRITE_ROLES = Object.freeze(["PLATFORM_OWNER", "FINANCE_OPERATOR"]);

export function buildDebitEventKey(orderId) {
  return `dis:reservation:${orderId}:debit:v1`;
}

export function buildRefundEventKey(orderId) {
  return `dis:reservation:${orderId}:refund:v1`;
}

/**
 * Tamper-evident hash of the immutable payload bound to an idempotency key.
 * The same event_key must ALWAYS carry the same payload — a mismatch means a
 * caller tried to reuse a key for different money and must be rejected.
 */
export function buildFinancePayloadHash({ kind, orderId, eventKey, amountMicropeach }) {
  return crypto
    .createHash("sha256")
    .update(`${kind}|${orderId}|${eventKey}|${Number(amountMicropeach)}`)
    .digest("hex");
}

// 到期时刻不属于有效期。拒绝缺失、无时区或被日期解析器自动进位的非法日期。
function refundWindowOpen(req, nowMs) {
  const value = req.expires_at;
  if (typeof value !== "string" || !Number.isFinite(nowMs)) return false;
  const day = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.exec(value)?.[1];
  if (!day) return false;
  const expiresMs = Date.parse(value);
  return Number.isFinite(expiresMs) && expiresMs > nowMs && new Date(day).toISOString().slice(0, 10) === day;
}

// 老快照可能缺少摘要，仍须按原事件、订单和金额核对。有摘要时还须逐字匹配。
function refundPayload(orderId, amountMicropeach) {
  const eventKey = buildRefundEventKey(orderId);
  const payloadHash = buildFinancePayloadHash({ kind: "REFUND", orderId, eventKey, amountMicropeach });
  const matches = op => op.kind === "REFUND" && op.event_key === eventKey &&
    op.order_id === orderId && op.amount_micropeach === amountMicropeach &&
    (op.payload_hash == null || op.payload_hash === payloadHash);
  return { eventKey, payloadHash, matches };
}

function computeRetryBackoffMs(attemptCount) {
  const exp = Math.min(Math.max(Number(attemptCount) || 1, 1), 8);
  const base = Math.min(30_000 * 2 ** (exp - 1), 15 * 60_000);
  const jitter = crypto.randomInt(0, 5_000);
  return base + jitter;
}

export function isSafeSsoSubject(ssoSubject) {
  if (!ssoSubject || typeof ssoSubject !== "string") return false;
  const trimmed = ssoSubject.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") return false;
  if (/[\/\\?#\0\r\n\s]/.test(trimmed)) return false;
  return /^[a-zA-Z0-9._:-]{2,128}$/.test(trimmed);
}

export class IsolatedFinanceBridge {
  constructor(options = {}) {
    this.ssoBaseUrl = options.ssoBaseUrl || process.env.SSO_FINANCE_BASE_URL || "https://sso.xpeach.codes";
    this.internalServiceKey =
      options.internalServiceKey || process.env.SSO_INTERNAL_SERVICE_KEY || "";
    this.realDebitsEnabled =
      options.realDebitsEnabled !== undefined
        ? Boolean(options.realDebitsEnabled)
        : Boolean(this.internalServiceKey || process.env.FINANCE_ENABLE_REAL_DEBITS === "true");
    this.allowSandboxFallback =
      options.allowSandboxFallback !== undefined
        ? Boolean(options.allowSandboxFallback)
        : process.env.NODE_ENV !== "production" && !this.realDebitsEnabled;
    this.httpTimeoutMs = Number(options.httpTimeoutMs) || 8_000;
    // Only used when unit tests explicitly call setSandboxBalance() or use synthetic test subjects in non-production
    this.sandboxBalancesMicropeach = new Map();
    this.processedIdempotencyKeys = new Map();
    this.inFlightLocks = new Map();
  }

  setSandboxBalance(cloudUserId, micropeach) {
    this.sandboxBalancesMicropeach.set(cloudUserId, Number(micropeach));
  }

  getSandboxBalance(cloudUserId) {
    if (this.sandboxBalancesMicropeach.has(cloudUserId)) {
      return this.sandboxBalancesMicropeach.get(cloudUserId);
    }
    if (this.allowSandboxFallback) {
      this.sandboxBalancesMicropeach.set(cloudUserId, 50_000);
      return 50_000;
    }
    return 0;
  }

  _isSyntheticTestSubject(ssoSubject) {
    if (!this.allowSandboxFallback) return false;
    if (!ssoSubject || typeof ssoSubject !== "string") return true;
    return (
      ssoSubject.startsWith("xpeach_user_") ||
      ssoSubject.startsWith("sso_") ||
      ssoSubject.startsWith("sub_") ||
      ssoSubject.startsWith("test_")
    );
  }

  async readWallet(cloudUserId, ssoSubject, userObj = null) {
    // 1) Explicit unit test sandbox override
    if (this.sandboxBalancesMicropeach.has(cloudUserId)) {
      const micro = this.sandboxBalancesMicropeach.get(cloudUserId);
      const peach = micro / MICROPEACH_PER_PEACH;
      return {
        cloud_user_id: cloudUserId,
        sso_subject: ssoSubject || null,
        currency_symbol: "🍑",
        peach_balance: peach,
        peach_balance_formatted: peach.toFixed(2),
        peach_used: 0,
        peach_used_formatted: "0.00",
        micropeach_balance: micro,
        hold_supported: false,
        fetched_at: new Date().toISOString(),
        source: "xpeach-sso-sandbox"
      };
    }

    // 2) Live XPEACH SSO query for real SSO users
    const isRealUser = !this._isSyntheticTestSubject(ssoSubject);
    if (isRealUser && isSafeSsoSubject(ssoSubject) && (this.internalServiceKey || userObj?.sso_access_token)) {
      try {
        const headers = { Accept: "application/json" };
        if (this.internalServiceKey) {
          headers["X-Internal-Service-Key"] = this.internalServiceKey;
        } else if (userObj?.sso_access_token) {
          headers.Authorization = `Bearer ${userObj.sso_access_token}`;
        }
        const resp = await fetch(
          `${this.ssoBaseUrl.replace(/\/+$/, "")}/api/v1/users/${encodeURIComponent(ssoSubject)}/peach`,
          {
            method: "GET",
            headers,
            signal: AbortSignal.timeout(this.httpTimeoutMs)
          }
        );
        if (resp.ok) {
          const data = await resp.json();
          const peachBalance = Number(data.peachBalance ?? data.peach_balance ?? 0);
          const peachUsed = Number(data.peachUsed ?? data.peach_used ?? 0);
          const peachBalanceFormatted = String(
            data.peachBalanceFormatted ?? peachBalance.toFixed(2)
          );
          const peachUsedFormatted = String(
            data.peachUsedFormatted ?? peachUsed.toFixed(2)
          );
          const walletObj = {
            quota: Number(data.quota ?? 0),
            usedQuota: Number(data.usedQuota ?? 0),
            requestCount: Number(data.requestCount ?? 0),
            group: data.group || userObj?.group || "默认分组",
            affCode: data.affCode || userObj?.aff_code || "",
            peachBalance,
            peachUsed,
            peachBalanceFormatted,
            peachUsedFormatted
          };
          if (userObj) {
            userObj.peach_wallet = walletObj;
            if (walletObj.group) userObj.group = walletObj.group;
            if (walletObj.affCode) userObj.aff_code = walletObj.affCode;
          }
          return {
            cloud_user_id: cloudUserId,
            sso_subject: ssoSubject,
            username: data.username || userObj?.username || userObj?.display_name,
            currency_symbol: "🍑",
            peach_balance: peachBalance,
            peach_balance_formatted: peachBalanceFormatted,
            peach_used: peachUsed,
            peach_used_formatted: peachUsedFormatted,
            request_count: walletObj.requestCount,
            group: walletObj.group,
            aff_code: walletObj.affCode,
            micropeach_balance: Math.round(peachBalance * MICROPEACH_PER_PEACH),
            hold_supported: false,
            fetched_at: new Date().toISOString(),
            source: "xpeach-sso-live"
          };
        }
      } catch {
        // Fall through to cached peach_wallet on userObj if network call fails
      }
    }

    // 3) Cached SSO peach_wallet from OIDC login (never fake 5.0 🍑!)
    if (userObj?.peach_wallet && typeof userObj.peach_wallet === "object") {
      const pw = userObj.peach_wallet;
      const peachBalance = Number(pw.peachBalance ?? 0);
      const peachUsed = Number(pw.peachUsed ?? 0);
      return {
        cloud_user_id: cloudUserId,
        sso_subject: ssoSubject,
        username: userObj.username || userObj.display_name,
        currency_symbol: "🍑",
        peach_balance: peachBalance,
        peach_balance_formatted: String(pw.peachBalanceFormatted ?? peachBalance.toFixed(2)),
        peach_used: peachUsed,
        peach_used_formatted: String(pw.peachUsedFormatted ?? peachUsed.toFixed(2)),
        request_count: Number(pw.requestCount ?? 0),
        group: pw.group || userObj.group || "默认分组",
        aff_code: pw.affCode || userObj.aff_code || "",
        micropeach_balance: Math.round(peachBalance * MICROPEACH_PER_PEACH),
        hold_supported: false,
        fetched_at: new Date().toISOString(),
        source: "xpeach-sso-cached"
      };
    }

    // 4) If real user has no wallet yet (or sandbox fallback is disabled), return 0.00 🍑 (never fake 5.0 🍑)
    if (isRealUser || !this.allowSandboxFallback) {
      return {
        cloud_user_id: cloudUserId,
        sso_subject: ssoSubject,
        username: userObj?.username || userObj?.display_name,
        currency_symbol: "🍑",
        peach_balance: 0,
        peach_balance_formatted: "0.00",
        peach_used: 0,
        peach_used_formatted: "0.00",
        request_count: 0,
        group: userObj?.group || "默认分组",
        aff_code: userObj?.aff_code || "",
        micropeach_balance: 0,
        hold_supported: false,
        fetched_at: new Date().toISOString(),
        source: "xpeach-sso-uninitialized"
      };
    }

    // 5) Synthetic unit-test fallback (only when allowSandboxFallback is true)
    const micro = this.getSandboxBalance(cloudUserId);
    const peach = micro / MICROPEACH_PER_PEACH;
    return {
      cloud_user_id: cloudUserId,
      sso_subject: ssoSubject || null,
      currency_symbol: "🍑",
      peach_balance: peach,
      peach_balance_formatted: peach.toFixed(2),
      peach_used: 0,
      peach_used_formatted: "0.00",
      micropeach_balance: micro,
      hold_supported: false,
      fetched_at: new Date().toISOString(),
      source: "xpeach-sso-sandbox"
    };
  }

  /**
   * Read-only reconciliation probe for a deterministic idempotency key.
   * NEVER dispatches a write. Evidence-typed outcomes:
   *  - APPLIED: verified upstream record for THIS eventKey matching the local
   *    operation's amount + target account.
   *  - PROVEN_NOT_APPLIED: verified upstream business contract semantics that
   *    the operation was never received AND will not late-post. "The query
   *    returned nothing" is NEVER sufficient — a bare HTTP 404 proves only
   *    that some route/record lookup failed.
   *  - UNKNOWN: anything else — every ambiguous transport/parse/auth/timeout
   *    result fails CLOSED into manual review, never into a refund unlock.
   * Returned evidence is auditable: outcome, eventKey, provider, protocol
   * version, probed_at, and the matched amount/account linkage.
   */
  async queryOperationResult(eventKey, { expectedMicropeach = null, cloudUserId = null } = {}) {
    if (!eventKey || !/^dis:reservation:[0-9a-fA-F-]{36}:(debit|refund):v1$/.test(eventKey)) {
      throw new ContractError("BAD_REQUEST", "Invalid Finance Bridge idempotency event_key");
    }
    const evidence = (outcome, extra = {}) => ({
      outcome,
      event_key: eventKey,
      provider: "xpeach-sso-finance-bridge",
      protocol_version: "v1",
      probed_at: new Date().toISOString(),
      ...extra
    });
    // R4-F1: APPLIED is only reachable with COMPLETE linkage expectations —
    // a probe asked to verify an operation without its expected amount and
    // account can never produce "applied"; missing linkage fails closed.
    const linkageComplete =
      Number.isInteger(expectedMicropeach) && typeof cloudUserId === "string" && cloudUserId.length > 0;
    // Sandbox ledger: the full operation ledger lives in-process — presence IS
    // proof applied; verified absence IS proof not-received.
    const cached = this.processedIdempotencyKeys.get(eventKey);
    if (cached) {
      if (!linkageComplete) {
        return evidence("UNKNOWN", { reason: "expected_linkage_fields_missing" });
      }
      // Same-key + same-amount + same-account — every leg must hold.
      const recordedAmount = Number.isInteger(cached.delta_micropeach)
        ? Math.abs(cached.delta_micropeach)
        : null;
      if (recordedAmount !== Math.abs(expectedMicropeach)) {
        return evidence("UNKNOWN", { reason: "amount_mismatch_vs_recorded" });
      }
      if (cached.cloud_user_id && cached.cloud_user_id !== cloudUserId) {
        return evidence("UNKNOWN", { reason: "account_mismatch_vs_recorded" });
      }
      if (!cached.cloud_user_id) {
        return evidence("UNKNOWN", { reason: "recorded_account_missing" });
      }
      return evidence("APPLIED", { result: { ...cached } });
    }
    if (!this.realDebitsEnabled) {
      // Sandbox is authoritative — absence means never received.
      return evidence("PROVEN_NOT_APPLIED", { result: null });
    }
    // Real SSO path: the read-back contract is only trustworthy when the
    // deployment verifies it. An unverified endpoint can 404 for route,
    // retention or gateway reasons — none of which prove money never moved.
    if (process.env.FINANCE_SSO_READBACK_VERIFIED !== "true") {
      return evidence("UNKNOWN", { reason: "readback_contract_unverified" });
    }
    try {
      const resp = await fetch(
        `${this.ssoBaseUrl.replace(/\/+$/, "")}/api/v1/finance/operations/${encodeURIComponent(eventKey)}`,
        {
          method: "GET",
          headers: { "X-Internal-Service-Key": this.internalServiceKey || "" },
          signal: AbortSignal.timeout(this.httpTimeoutMs)
        }
      );
      const body = await resp.json().catch(() => null);
      if (resp.status === 404) {
        // A verified contract MAY expose an explicit never-received marker —
        // distinguish it from a generic route 404 by requiring the structured
        // business payload.
        if (
          body &&
          typeof body === "object" &&
          body.data &&
          body.data.event_key === eventKey &&
          body.data.status === "NOT_RECEIVED" &&
          Number.isInteger(body.data.protocol_version)
        ) {
          return evidence("PROVEN_NOT_APPLIED", { result: body.data });
        }
        return evidence("UNKNOWN", { reason: "probe_http_404_without_business_proof" });
      }
      if (!resp.ok || !body || typeof body !== "object" || !body.data) {
        return evidence("UNKNOWN", { reason: "probe_unparseable_or_http_" + resp.status });
      }
      const rec = body.data;
      // Only a same-key + same-amount + same-account record counts as applied.
      if (!linkageComplete) return evidence("UNKNOWN", { reason: "expected_linkage_fields_missing" });
      if (rec.event_key !== eventKey) return evidence("UNKNOWN", { reason: "key_mismatch" });
      if (!Number.isInteger(rec.amount_micropeach) || Math.abs(rec.amount_micropeach) !== Math.abs(expectedMicropeach)) {
        return evidence("UNKNOWN", { reason: "amount_mismatch" });
      }
      if (!rec.cloud_user_id || rec.cloud_user_id !== cloudUserId) {
        return evidence("UNKNOWN", { reason: "account_mismatch" });
      }
      if (rec.status === "applied" || rec.applied === true) {
        return evidence("APPLIED", { result: rec });
      }
      if (rec.status === "NOT_RECEIVED" && Number.isInteger(rec.protocol_version)) {
        return evidence("PROVEN_NOT_APPLIED", { result: rec });
      }
      return evidence("UNKNOWN", { reason: "unrecognized_status_" + String(rec.status) });
    } catch (err) {
      return evidence("UNKNOWN", { reason: "probe_error:" + (err?.code || err?.message || "error") });
    }
  }

    /**
   * Whether re-issuing a write under a previously-dispatched eventKey is
   * PROVEN safe (upstream persists keys durably + dedupes identical payloads).
   * Sandbox: provably true (in-process ledger). Real SSO: only after the
   * contract is verified — until then resume paths must stay read-only.
   */
  get supportsProvenKeyReuse() {
    if (!this.realDebitsEnabled) return true;
    return process.env.FINANCE_SSO_IDEMPOTENT_VERIFIED === "true";
  }

  async adjustBalanceIdempotent({
    cloudUserId,
    ssoSubject,
    deltaPeach,
    deltaMicropeach,
    eventKey,
    reason,
    userObj = null
  }) {
    const resolvedMicro =
      typeof deltaMicropeach === "number" && Number.isInteger(deltaMicropeach)
        ? deltaMicropeach
        : typeof deltaPeach === "number"
          ? Math.round(deltaPeach * MICROPEACH_PER_PEACH)
          : 0;
    const resolvedPeach =
      typeof deltaPeach === "number" ? deltaPeach : resolvedMicro / MICROPEACH_PER_PEACH;

    if (!Number.isInteger(resolvedMicro) || resolvedMicro === 0) {
      throw new ContractError("BAD_REQUEST", "🍑 adjustment amount must be non-zero");
    }
    if (!eventKey || !/^dis:reservation:[0-9a-fA-F-]{36}:(debit|refund):v1$/.test(eventKey)) {
      throw new ContractError("BAD_REQUEST", `Invalid Finance Bridge idempotency event_key: ${eventKey}`);
    }

    while (this.inFlightLocks.has(eventKey)) {
      await this.inFlightLocks.get(eventKey);
    }

    let releaseLock;
    const lockPromise = new Promise((resolve) => {
      releaseLock = resolve;
    });
    this.inFlightLocks.set(eventKey, lockPromise);

    try {
      if (this.processedIdempotencyKeys.has(eventKey)) {
        const cached = this.processedIdempotencyKeys.get(eventKey);
        return { ...cached, deduplicated: true };
      }
      if (this.processedIdempotencyKeys.size > 5000) {
        const oldest = this.processedIdempotencyKeys.keys().next().value;
        this.processedIdempotencyKeys.delete(oldest);
      }

      const hasExplicitSandbox = this.sandboxBalancesMicropeach.has(cloudUserId);
      const isRealUser = !hasExplicitSandbox && !this._isSyntheticTestSubject(ssoSubject);

      if (this.realDebitsEnabled && !hasExplicitSandbox) {
        if (!this.internalServiceKey || !isSafeSsoSubject(ssoSubject)) {
          throw new ContractError(
            "SSO_UNAVAILABLE",
            "Real SSO 🍑 debit requires valid SSO subject and internal service key"
          );
        }
        const resp = await fetch(
          `${this.ssoBaseUrl.replace(/\/+$/, "")}/api/v1/users/${encodeURIComponent(ssoSubject)}/peach/adjust`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Internal-Service-Key": this.internalServiceKey,
              "X-Idempotency-Key": eventKey
            },
            body: JSON.stringify({
              delta_peach: resolvedPeach,
              idempotency_key: eventKey,
              source_site: "dis",
              reason
            }),
            signal: AbortSignal.timeout(this.httpTimeoutMs)
          }
        );
        const body = await resp.json().catch(() => ({}));
        if (resp.status === 409 || body.error === "insufficient_peach_balance") {
          return {
            ok: false,
            error: "WALLET_INSUFFICIENT",
            deduplicated: false
          };
        }
        if (!resp.ok || !body.ok) {
          throw new ContractError("SSO_UNAVAILABLE", "SSO peach/adjust call failed");
        }
        const nextPeach = Number(body.wallet?.peachBalance ?? body.peachBalance ?? 0);
        if (userObj && body.wallet) {
          userObj.peach_wallet = body.wallet;
        }
        // Report cross-site financial ledger event to XPeach SSO (/api/v1/finance/events)
        try {
          await fetch(`${this.ssoBaseUrl.replace(/\/+$/, "")}/api/v1/finance/events`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
              "X-Internal-Service-Key": this.internalServiceKey,
              "X-Idempotency-Key": `${eventKey}:ledger`
            },
            body: JSON.stringify({
              site_short_code: "dis",
              site_name: "日在校园",
              user_id: ssoSubject,
              user_uuid: ssoSubject,
              username: userObj?.username || userObj?.display_name || ssoSubject,
              event_category: resolvedPeach < 0 ? "consumption" : "refund",
              event_type: resolvedPeach < 0 ? "library_seat_reservation_debit" : "library_seat_reservation_refund",
              direction: resolvedPeach < 0 ? "debit" : "credit",
              peach_amount: Math.abs(resolvedPeach),
              delta_peach: Math.abs(resolvedPeach),
              currency: "PEACH",
              order_ref: eventKey,
              order_no: eventKey,
              idempotency_key: `${eventKey}:ledger`,
              already_applied_on_source: true,
              apply_wallet_sync: false,
              description: reason,
              occurred_at: new Date().toISOString()
            }),
            signal: AbortSignal.timeout(this.httpTimeoutMs)
          });
        } catch {
          // Best-effort cross-site ledger reporting
        }
        const out = {
          ok: true,
          deduplicated: Boolean(body.deduplicated),
          ssoRequestId: body.request_id || `sso_req_${crypto.randomUUID().slice(0, 12)}`,
          cloud_user_id: cloudUserId,
          delta_micropeach: resolvedMicro,
          peachBalanceAfter: nextPeach,
          balanceAfterMicropeach: Math.round(nextPeach * MICROPEACH_PER_PEACH)
        };
        this.processedIdempotencyKeys.set(eventKey, out);
        return out;
      }

      if (!hasExplicitSandbox && !this.allowSandboxFallback && isRealUser) {
        throw new ContractError("SSO_UNAVAILABLE", "Sandbox balance fallback is disabled in production");
      }

      const currentMicro = this.getSandboxBalance(cloudUserId);
      if (resolvedMicro < 0 && currentMicro + resolvedMicro < 0) {
        return {
          ok: false,
          error: "WALLET_INSUFFICIENT",
          deduplicated: false,
          peachBalanceAfter: currentMicro / MICROPEACH_PER_PEACH,
          balanceAfterMicropeach: currentMicro
        };
      }
      const nextMicro = currentMicro + resolvedMicro;
      this.sandboxBalancesMicropeach.set(cloudUserId, nextMicro);
      const out = {
        ok: true,
        deduplicated: false,
        ssoRequestId: `sso_sim_${crypto.randomUUID().slice(0, 12)}`,
        cloud_user_id: cloudUserId,
        delta_micropeach: resolvedMicro,
        peachBalanceAfter: nextMicro / MICROPEACH_PER_PEACH,
        balanceAfterMicropeach: nextMicro
      };
      this.processedIdempotencyKeys.set(eventKey, out);
      return out;
    } finally {
      this.inFlightLocks.delete(eventKey);
      releaseLock();
    }
  }

  async getSiteFinanceMatrix() {
    if (!this.internalServiceKey) {
      return null;
    }
    try {
      const resp = await fetch(
        `${this.ssoBaseUrl.replace(/\/+$/, "")}/api/v1/finance/matrix?site=dis`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            "X-Internal-Service-Key": this.internalServiceKey
          },
          signal: AbortSignal.timeout(this.httpTimeoutMs)
        }
      );
      if (!resp.ok) return null;
      return await resp.json().catch(() => null);
    } catch {
      return null;
    }
  }
}

export class FinanceSagaService {
  constructor(store, financeBridge) {
    this.store = store;
    this.financeBridge = financeBridge;
    this.orderLocks = new Map();
  }

  async withOrderLock(lockKey, fn) {
    while (this.orderLocks.has(lockKey)) {
      await this.orderLocks.get(lockKey);
    }
    this.store.assertStorageWritable?.();
    let release;
    const p = new Promise((resolve) => {
      release = resolve;
    });
    this.orderLocks.set(lockKey, p);
    try {
      return await fn();
    } finally {
      this.orderLocks.delete(lockKey);
      release();
    }
  }

  async getWalletSnapshot(cloudUserId) {
    this.store.assertStorageWritable?.();
    const user = this.store.users.get(cloudUserId);
    const snapshot = await this.financeBridge.readWallet(cloudUserId, user?.subject, user);
    return snapshot;
  }

  async createAndSettleOrderForConfirmedJob({ job, plan, nowMs = Date.now() }) {
    this.store.assertStorageWritable?.();
    const existingOrderId = this.store._idxOrderByJob?.get(job.id);
    let order = existingOrderId ? this.store.reservationOrders.get(existingOrderId) : null;
    if (!order) {
      const orderId = crypto.randomUUID();
      // Price comes from the plan's immutable acceptance snapshot when present;
      // legacy plans without a snapshot fall back to the global price (marked
      // LEGACY_GLOBAL_PRICE for audit — never fabricate an acceptance record).
      const hasPlanSnapshot = Number.isInteger(plan?.accepted_price_micropeach);
      const orderPriceMicro = hasPlanSnapshot
        ? plan.accepted_price_micropeach
        : this.store.pricingMicropeach;
      const pricePeach = orderPriceMicro / MICROPEACH_PER_PEACH;
      order = {
        id: orderId,
        job_id: job.id,
        cloud_user_id: job.cloud_user_id,
        price_peach: pricePeach,
        price_micropeach: orderPriceMicro,
        price_version: plan?.price_version || "price-library-cloud-2026-11-v1",
        price_snapshot_source: hasPlanSnapshot ? "PLAN_ACCEPTANCE" : "LEGACY_GLOBAL_PRICE",
        accepted_at: plan?.accepted_at || plan?.created_at || new Date(nowMs).toISOString(),
        acceptance_scope: plan?.acceptance_scope || null,
        consent_id: plan?.consent_id || null,
        policy_version: plan?.policy_version || null,
        auth_version: plan?.auth_version ?? null,
        school_result: "CONFIRMED",
        payment_state: orderPriceMicro === 0 ? "NOT_REQUIRED" : "DEBIT_PENDING",
        paid_at: null,
        created_at: new Date(nowMs).toISOString()
      };
      this.store.reservationOrders.set(order.id, order);
      this.store.indexReservationOrder?.(order.id, order);
      this.store.indexUserScoped?.("reservationOrders", order.id, order.cloud_user_id);
      this.store.outboxEvents.push({
        id: crypto.randomUUID(),
        aggregate_type: "reservation_order",
        aggregate_id: order.id,
        event_type: "ORDER_CHARGE_REQUIRED",
        payload_json: {
          order_id: order.id,
          event_key: buildDebitEventKey(order.id),
          peach_amount: pricePeach,
          amount_micropeach: order.price_micropeach
        },
        created_at: new Date(nowMs).toISOString(),
        delivered_at: null
      });
    }

    if (order.price_micropeach === 0) {
      return order;
    }
    return this.executeDebitForOrder(order.id, nowMs);
  }

  // 自动结算和后台任务没有人工操作人。人工对账在取得订单锁后再次核对当前权限。
  async executeDebitForOrder(orderId, nowMs = Date.now(), actorRef = undefined) {
    return this.withOrderLock(orderId, async () => {
      if (actorRef !== undefined) this._requireFinanceOperator(actorRef);
      const order = this.store.reservationOrders.get(orderId);
      if (!order) throw new ContractError("NOT_FOUND", "Reservation order not found");
      if (order.school_result !== "CONFIRMED") {
        throw new ContractError("CONFLICT", "Cannot debit an unconfirmed school reservation");
      }
      if (order.payment_state === "REFUNDED") {
        throw new ContractError("CONFLICT", "Cannot debit an order that has already been refunded");
      }
      if (order.payment_state === "PAID" || order.payment_state === "NOT_REQUIRED") {
        return order;
      }

      const eventKey = buildDebitEventKey(order.id);
      let op = this.store.financeOperations.get(eventKey);
      const pricePeach = order.price_peach ?? order.price_micropeach / MICROPEACH_PER_PEACH;
      const payloadHash = buildFinancePayloadHash({
        kind: "DEBIT",
        orderId: order.id,
        eventKey,
        amountMicropeach: order.price_micropeach
      });
      if (!op) {
        op = {
          id: crypto.randomUUID(),
          order_id: order.id,
          kind: "DEBIT",
          event_key: eventKey,
          peach_amount: pricePeach,
          amount_micropeach: order.price_micropeach,
          payload_hash: payloadHash,
          status: "IN_FLIGHT",
          sso_request_id: null,
          last_error_code: null,
          attempt_count: 0,
          next_attempt_at: null,
          created_at: new Date(nowMs).toISOString(),
          updated_at: new Date(nowMs).toISOString()
        };
        this.store.financeOperations.set(eventKey, op);
      } else {
        // Same event_key must carry the same payload — a mismatch means the key
        // is being reused for different money and must be rejected, never sent.
        if (op.payload_hash && op.payload_hash !== payloadHash) {
          throw new ContractError(
            "CONFLICT",
            "Idempotency key payload mismatch for debit operation; refusing external call"
          );
        }
        if (!op.payload_hash) op.payload_hash = payloadHash;
      }

      if (this.financeBridge.realDebitsEnabled && Number(op.attempt_count || 0) > 0 &&
          ["IN_FLIGHT", "FAILED_RETRYABLE", "RESULT_UNKNOWN", "SUCCEEDED"].includes(op.status)) {
        // 崩溃/存储未知之后只做原键只读核验，任何不确定结果都不能触发真实重扣。
        const probe = op.status === "SUCCEEDED" ? { outcome: "APPLIED", ssoRequestId: op.sso_request_id }
          : await this.financeBridge.queryOperationResult?.(eventKey, {
            expectedMicropeach: op.amount_micropeach, cloudUserId: order.cloud_user_id
          }) || { outcome: "UNKNOWN" };
        if (actorRef !== undefined) this._requireFinanceOperator(actorRef);
        op.last_reconcile_evidence = probe;
        if (probe.outcome === "APPLIED") {
          op.status = "SUCCEEDED";
          op.sso_request_id = probe.ssoRequestId || op.sso_request_id;
          order.payment_state = "PAID";
          order.paid_at = order.paid_at || new Date(nowMs).toISOString();
          this.store.flushSnapshotStrictSync?.();
          return order;
        }
        op.status = "RESULT_UNKNOWN";
        op.last_error_code = "PAYMENT_RECONCILING";
        op.next_attempt_at = new Date(nowMs + computeRetryBackoffMs(op.attempt_count)).toISOString();
        this.store.flushSnapshotStrictSync?.();
        throw new ContractError("PAYMENT_RECONCILING", "扣款结果待核验，已保留原事件键，仅回查账本，不自动重发资金请求");
      }

      op.attempt_count += 1;
      op.updated_at = new Date(nowMs).toISOString();
      // STRICT durable commit of the immutable order+operation+eventKey+payload
      // BEFORE the external SSO call. If the snapshot cannot be fsynced we must
      // not dispatch money — an unrecorded debit is unrecoverable. If the
      // process dies after this point, restart recovery sees IN_FLIGHT +
      // event_key and retries the SAME key (idempotent readback), never a new
      // charge.
      if (typeof this.store.flushSnapshotStrictSync === "function") {
        this.store.flushSnapshotStrictSync();
      } else if (typeof this.store.saveSnapshot === "function") {
        this.store.saveSnapshot();
      }
      const user = this.store.users.get(order.cloud_user_id);

      let bridgeRes;
      try {
        bridgeRes = await this.financeBridge.adjustBalanceIdempotent({
          cloudUserId: order.cloud_user_id,
          ssoSubject: user?.subject,
          deltaPeach: -pricePeach,
          deltaMicropeach: -order.price_micropeach,
          eventKey,
          reason: `日在校园图书馆占座预约扣费 (${order.id})`,
          userObj: user
        });
      } catch (err) {
        op.status = "FAILED_RETRYABLE";
        op.last_error_code = err?.code || "SSO_UNAVAILABLE";
        op.next_attempt_at = new Date(
          nowMs + computeRetryBackoffMs(op.attempt_count)
        ).toISOString();
        if (typeof this.store.flushSnapshotStrictSync === "function") {
          try {
            this.store.flushSnapshotStrictSync();
          } catch {
            /* failure state stays in-memory recoverable via next_attempt_at */
          }
        } else if (typeof this.store.saveSnapshot === "function") {
          this.store.saveSnapshot();
        }
        throw err;
      }

      if (!bridgeRes.ok && bridgeRes.error === "WALLET_INSUFFICIENT") {
        op.status = "FAILED_INSUFFICIENT";
        op.last_error_code = "WALLET_INSUFFICIENT";
        const becameDue = order.payment_state !== "PAYMENT_DUE";
        order.payment_state = "PAYMENT_DUE";
        // Whenever a debit becomes PAYMENT_DUE (initial settle OR any async
        // retry path), pause the plan's not-yet-dispatched multi-day renewals
        // — the confirmation path is not the only place this can arise.
        // Already-dispatched work is never deleted; only plan-level renewal
        // stops until the user settles.
        if (becameDue) {
          const job = this.store.reservationJobs?.get?.(order.job_id);
          const plan = job ? this.store.reservationPlans?.get?.(job.plan_id) : null;
          if (plan && plan.enabled !== false) {
            plan.enabled = false;
            plan.remaining_days = 0;
            plan.updated_at = new Date(nowMs).toISOString();
          }
        }
        if (typeof this.store.saveSnapshot === "function") this.store.saveSnapshot();
        return order;
      }

      op.status = "SUCCEEDED";
      op.sso_request_id = bridgeRes.ssoRequestId;
      order.payment_state = "PAID";
      order.paid_at = order.paid_at || new Date(nowMs).toISOString();
      if (typeof this.store.flushSnapshotStrictSync === "function") {
        try {
          this.store.flushSnapshotStrictSync();
        } catch {
          if (typeof this.store.saveSnapshot === "function") this.store.saveSnapshot();
        }
      } else if (typeof this.store.saveSnapshot === "function") {
        this.store.saveSnapshot();
      }
      return order;
    });
  }

  _hasFinanceApproverRole(cloudUserId) {
    this.store.assertStorageWritable?.();
    const user = this.store.users.get(cloudUserId);
    if (!user || user.status !== "ACTIVE") return false;
    // 与后台账单使用相同的有效角色集合。旧账号标签和普通管理权限不能替代财务授权。
    const roles = this.store.getUserRoles(cloudUserId);
    return FINANCE_WRITE_ROLES.some(role => roles.includes(role));
  }

  _requireFinanceOperator(actorRef) {
    if (!this._hasFinanceApproverRole(actorRef)) {
      throw new ContractError("FORBIDDEN", "当前账号没有财务操作权限");
    }
  }

  // 仅在审批和首次发出退款前调用。已发出的流水必须保留给其他在权人员核对。
  _requireRefundParties(req, approverRef) {
    if (req.created_by === approverRef || !this._hasFinanceApproverRole(req.created_by) ||
        !this._hasFinanceApproverRole(approverRef)) {
      this._updateRefundRequest(req, { status: "FAILED", result_error: "APPROVER_ROLE_LOST" });
      throw new ContractError("FORBIDDEN", "退款申请人和复核人必须是两名仍有财务权限的人员，请重新申请");
    }
  }

  // 此处只执行同步修改和严格落盘，不能在其间等待网络。发布前失败恢复同一批对象，
  // 避免另一个请求把内存里的成功当作持久回执。发布后不回滚，由存储层隔离并核验。
  _commitRefund({ order, req, op, eventKey, newRequest, expiring = [] }, change) {
    this.store.assertStorageWritable?.();
    if (typeof this.store.flushSnapshotStrictSync !== "function") {
      throw new ContractError("STORAGE_PERSISTENCE_FAILED", "退款记录暂时无法可靠保存，请稍后核实");
    }
    const previous = [order, req, op, ...expiring].filter(Boolean).map(row => [row, { ...row }]);
    const audit = this.store.auditEvents?.slice();
    // 只撤销本次插入的索引项，保留同一用户已有的集合及引用。
    const byUser = newRequest && this.store._idxIdsByUser?.get("refundRequests");
    const hadIndex = byUser?.has(newRequest.cloud_user_id);
    try {
      const result = change();
      this.store.flushSnapshotStrictSync();
      return result;
    } catch (error) {
      const published = error.commitPublished === true || error.code === "STORAGE_COMMIT_UNKNOWN";
      if (!published) {
        for (const [row, snapshot] of previous) {
          for (const key of Object.keys(row)) if (!Object.hasOwn(snapshot, key)) delete row[key];
          Object.assign(row, snapshot);
        }
        if (newRequest) {
          this.store.refundRequests.delete(newRequest.id);
          const ids = byUser?.get(newRequest.cloud_user_id);
          ids?.delete(newRequest.id);
          if (!hadIndex && ids?.size === 0) byUser.delete(newRequest.cloud_user_id);
        }
        if (eventKey && !op) this.store.financeOperations.delete(eventKey);
        if (audit) this.store.auditEvents.splice(0, this.store.auditEvents.length, ...audit);
      }
      const failure = new ContractError(
        published ? "STORAGE_COMMIT_UNKNOWN" : "STORAGE_PERSISTENCE_FAILED",
        "退款记录保存结果待核实，请按原申请核对，勿重复退款",
        { retry_same_key: true }
      );
      failure.commitPublished = published;
      throw failure;
    }
  }

  // 以路由传入的请求时间为基准，取得订单锁后计入排队耗时，负差值按零处理。
  _withRefundOrderLock(orderId, requestMs, decide) {
    const queuedAt = Date.now();
    return this.withOrderLock(orderId, () => decide(requestMs + Math.max(0, Date.now() - queuedAt)));
  }

  _requireOpenRefundWindow(req, nowMs) {
    if (refundWindowOpen(req, nowMs)) return;
    this._updateRefundRequest(req, { status: "EXPIRED" });
    throw new ContractError("CONFLICT", "退款申请已过期或截止时间无效，请重新申请");
  }

  _updateRefundRequest(req, fields) {
    return this._commitRefund({ req }, () => Object.assign(req, fields));
  }

  _settleRefund({ order, req, op, eventKey, nowMs, probe, bridgeRes }) {
    this._commitRefund({ order, req, op, eventKey }, () => {
      const alreadyRecorded = op.status === "SUCCEEDED";
      op.status = "SUCCEEDED";
      op.updated_at = new Date(nowMs).toISOString();
      op.last_error_code = null;
      op.next_attempt_at = null;
      if (bridgeRes?.ssoRequestId) op.sso_request_id = bridgeRes.ssoRequestId;
      if (probe) {
        op.last_reconcile_evidence = probe;
        op.reconcile_evidence = probe;
      }
      order.payment_state = "REFUNDED";
      order.refunded_at ||= new Date(nowMs).toISOString();
      req.status = "REFUNDED";
      req.result_error = null;
      if (!alreadyRecorded) this.store.recordAudit({
        actor_kind: "FINANCE_OPERATOR",
        actor_ref: `${req.created_by}+${req.approved_by}`,
        action: "REFUND_ORDER",
        resource_kind: "reservation_order",
        resource_ref: order.id,
        outcome: "REFUNDED",
        detail: { refund_request_id: req.id, amount_micropeach: req.amount_micropeach }
      });
    });
    return { request: req, order };
  }

  _computeRefundRequestHash({ orderId, amountMicropeach, reason, order }) {
    return crypto
      .createHash("sha256")
      .update(
        [
          "refund-request",
          orderId,
          String(amountMicropeach),
          String(reason || ""),
          String(order?.price_micropeach ?? ""),
          String(order?.payment_state ?? ""),
          String(order?.paid_at ?? "")
        ].join("|")
      )
      .digest("hex");
  }

  /**
   * Create an immutable dual-approval refund request. The request records the
   * amount, reason, order snapshot hash, the initiating admin and an expiry —
   * it CANNOT be executed by its creator.
   */
  async createRefundRequest({ orderId, amountMicropeach, reason, actorRef }, requestMs = Date.now()) {
    this._requireFinanceOperator(actorRef);
    return this._withRefundOrderLock(orderId, requestMs, async nowMs => {
      this._requireFinanceOperator(actorRef);
      const order = this.store.reservationOrders.get(orderId);
      if (!order) throw new ContractError("NOT_FOUND", "Order not found");
      if (order.payment_state !== "PAID") {
        throw new ContractError("CONFLICT", "Only PAID orders are eligible for refund");
      }
      // 先收集待过期申请。只有新申请校验通过，才与新增记录、索引和审计一起提交。
      const expiring = [];
      for (const prior of this.store.refundRequests.values()) {
        if (prior.order_id !== orderId) continue;
        if (["PENDING_APPROVAL", "APPROVED"].includes(prior.status) && !refundWindowOpen(prior, nowMs)) {
          expiring.push(prior);
        } else if (["PENDING_APPROVAL", "APPROVED", "EXECUTING", "RESULT_UNKNOWN"].includes(prior.status)) {
          throw new ContractError("CONFLICT", "已有未结束的退款申请，请先核对原申请");
        }
      }
      const existingOp = this.store.financeOperations.get(buildRefundEventKey(orderId));
      if (existingOp && ["SUCCEEDED", "IN_FLIGHT", "FAILED_RETRYABLE"].includes(existingOp.status)) {
        throw new ContractError(
          "CONFLICT",
          "Refund for this order is settled or unresolved — reconcile the existing operation first"
        );
      }
      const resolvedMicro =
        typeof amountMicropeach === "number" && Number.isInteger(amountMicropeach)
          ? amountMicropeach
          : 0;
      if (!Number.isInteger(order.price_micropeach) || order.price_micropeach <= 0) {
        throw new ContractError("CONFLICT", "Order has no valid paid price; refund requires manual review");
      }
      if (!Number.isInteger(resolvedMicro) || resolvedMicro <= 0 || resolvedMicro > order.price_micropeach) {
        throw new ContractError("BAD_REQUEST", "Refund amount must be between 0.01 and the paid amount");
      }
      const cleanReason = typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 200) : "Admin approved refund";
      const requestHash = this._computeRefundRequestHash({
        orderId,
        amountMicropeach: resolvedMicro,
        reason: cleanReason,
        order
      });
      const req = {
        id: crypto.randomUUID(),
        order_id: orderId,
        cloud_user_id: order.cloud_user_id,
        amount_micropeach: resolvedMicro,
        reason: cleanReason,
        request_hash: requestHash,
        status: "PENDING_APPROVAL",
        created_by: actorRef,
        created_at: new Date(nowMs).toISOString(),
        expires_at: new Date(nowMs + 24 * 3600 * 1000).toISOString(),
        approved_by: null,
        approved_at: null,
        executed_at: null,
        result_error: null
      };
      return this._commitRefund({ newRequest: req, expiring }, () => {
        for (const prior of expiring) {
          prior.status = "EXPIRED";
          prior.result_error = "执行前已过期";
        }
        this.store.refundRequests.set(req.id, req);
        this.store.indexUserScoped?.("refundRequests", req.id, req.cloud_user_id);
        this.store.recordAudit({
          actor_kind: "FINANCE_OPERATOR",
          actor_ref: actorRef,
          action: "REFUND_REQUEST_CREATED",
          resource_kind: "refund_request",
          resource_ref: req.id,
          outcome: "PENDING_APPROVAL",
          detail: { order_id: orderId, amount_micropeach: resolvedMicro, reason: cleanReason }
        });
        return req;
      });
    });
  }

  /**
   * Second-person approval. The approver identity is taken from the
   * authenticated session (approverRef), never from a request body field —
   * filling in another admin's name grants nothing.
   */
  async approveRefundRequest({ requestId, approverRef }, requestMs = Date.now()) {
    if (!this._hasFinanceApproverRole(approverRef)) {
      throw new ContractError("FORBIDDEN", "Approver does not hold a finance approval role");
    }
    const req = this.store.refundRequests.get(requestId);
    if (!req) throw new ContractError("NOT_FOUND", "Refund request not found");
    // Serialize approvals on the per-order lock: two racing admins cannot
    // both pass the PENDING_APPROVAL check.
    return this._withRefundOrderLock(req.order_id, requestMs, async nowMs => {
      this._requireFinanceOperator(approverRef);
      if (this.store.refundRequests.get(requestId) !== req) {
        throw new ContractError("CONFLICT", "退款申请已变化，请刷新核对");
      }
      if (req.status !== "PENDING_APPROVAL") {
        throw new ContractError("CONFLICT", `Refund request is ${req.status}, cannot approve`);
      }
      this._requireOpenRefundWindow(req, nowMs);
      if (!approverRef || approverRef === req.created_by) {
        throw new ContractError("FORBIDDEN", "Refund approval requires a DISTINCT second approver; self-approval is rejected");
      }
      this._requireRefundParties(req, approverRef);
      return this._commitRefund({ req }, () => {
        req.status = "APPROVED";
        req.approved_by = approverRef;
        req.approved_at = new Date(nowMs).toISOString();
        this.store.recordAudit({
          actor_kind: "FINANCE_OPERATOR",
          actor_ref: approverRef,
          action: "REFUND_REQUEST_APPROVED",
          resource_kind: "refund_request",
          resource_ref: req.id,
          outcome: "APPROVED",
          detail: { order_id: req.order_id, created_by: req.created_by }
        });
        return req;
      });
    });
  }

  /**
   * Execute an approved request. CAS APPROVED -> EXECUTING -> terminal. At
   * execution time we re-verify the immutable request hash against the live
   * order AND that both parties still hold approval roles. Any changed
   * amount/reason/order invalidates the request — a new request is required.
   * The SSO call keeps the deterministic refund event_key, so a timeout marks
   * RESULT_UNKNOWN and re-execution dedupes instead of double-refunding.
   */
  async executeRefundRequest({ requestId, actorRef }, requestMs = Date.now()) {
    this._requireFinanceOperator(actorRef);
    const req = this.store.refundRequests.get(requestId);
    if (!req) throw new ContractError("NOT_FOUND", "Refund request not found");
    return this._withRefundOrderLock(req.order_id, requestMs, async nowMs => {
      // 等锁期间可能撤权，也可能由前一个请求完成退款或将申请置为失败。
      this._requireFinanceOperator(actorRef);
      if (this.store.refundRequests.get(requestId) !== req) {
        throw new ContractError("CONFLICT", "退款申请已变化，请刷新核对");
      }
      if (!["APPROVED", "EXECUTING", "RESULT_UNKNOWN", "REFUNDED"].includes(req.status)) {
        throw new ContractError("CONFLICT", "当前退款申请状态不允许执行");
      }
      const order = this.store.reservationOrders.get(req.order_id);
      if (!order) throw new ContractError("NOT_FOUND", "Order not found");

      // 已退还的订单可能来自另一份申请。只按本次申请的资金流水确认结果。
      if (order.id !== req.order_id || order.cloud_user_id !== req.cloud_user_id) {
        throw new ContractError("CONFLICT", "退款申请与账单归属不一致，请先核对");
      }
      const orderId = order.id;
      const cloudUserId = order.cloud_user_id;
      const resolvedMicro = req.amount_micropeach;
      const resolvedPeach = resolvedMicro / MICROPEACH_PER_PEACH;
      const { eventKey, payloadHash, matches } = refundPayload(orderId, resolvedMicro);
      const op = this.store.financeOperations.get(eventKey);
      // 过期或失权处理也会修改申请，必须先排除原事件载荷冲突。
      if (req.id !== requestId || (op && !matches(op))) {
        throw new ContractError("CONFLICT", "退款流水与原申请不一致，请先核对");
      }
      const matchesRequest = operation =>
        this.store.refundRequests.get(requestId) === req && this.store.reservationOrders.get(orderId) === order &&
        this.store.financeOperations.get(eventKey) === operation && matches(operation) &&
        operation.refund_request_id === requestId && req.id === requestId && req.amount_micropeach === resolvedMicro &&
        order.id === orderId && req.order_id === orderId && req.cloud_user_id === cloudUserId && order.cloud_user_id === cloudUserId;
      let retryEvidence;
      const isFirstDispatch = req.status === "APPROVED";
      if (isFirstDispatch) {
        this._requireOpenRefundWindow(req, nowMs);
        // First dispatch: re-verify the immutable hash AND that both approval
        // parties still hold roles — an un-dispatched request must die
        // honestly rather than move money nobody can vouch for anymore.
        const expectedHash = this._computeRefundRequestHash({
          orderId: req.order_id,
          amountMicropeach: req.amount_micropeach,
          reason: req.reason,
          order
        });
        if (expectedHash !== req.request_hash) {
          this._updateRefundRequest(req, { status: "FAILED", result_error: "REQUEST_STALE" });
          throw new ContractError(
            "CONFLICT",
            "Order state changed since approval; the refund request is stale and a new request is required"
          );
        }
        this._requireRefundParties(req, req.approved_by);
        if (order.payment_state !== "PAID") {
          this._updateRefundRequest(req, { status: "FAILED", result_error: "ORDER_NOT_PAID" });
          throw new ContractError("CONFLICT", "Order is no longer in a refundable state");
        }
      } else {
        // 资金可能已经发出，原审批人撤权不妨碍当前财务人员按原事件键核对。
        if (!op) {
          this._updateRefundRequest(req, { result_error: "MANUAL_REVIEW: 缺少派发记录，请核对原事件，禁止换键重发" });
          throw new ContractError(
            "CONFLICT",
            "Refund marked dispatched but no operation record exists — route to manual reconciliation instead of re-dispatching"
          );
        }
        if (!matchesRequest(op)) {
          throw new ContractError("CONFLICT", "退款流水与申请不一致，请人工核对");
        }
        if (op.status === "SUCCEEDED") {
          if (req.status === "REFUNDED" && order.payment_state === "REFUNDED") return { request: req, order };
          return this._settleRefund({ order, req, op, eventKey, nowMs });
        }
        if (req.status === "REFUNDED" || order.payment_state === "REFUNDED") {
          throw new ContractError("CONFLICT", "退款状态与原流水不一致，请人工核对");
        }
        const probe =
          typeof this.financeBridge.queryOperationResult === "function"
            ? await this.financeBridge.queryOperationResult(eventKey, { expectedMicropeach: resolvedMicro, cloudUserId })
            : { outcome: "UNKNOWN", reason: "no_readback_probe" };
        // 只读查询尚未改变资金。等待回执期间操作人失权就保留原状态，交由在权人员接手。
        this._requireFinanceOperator(actorRef);
        if (!matchesRequest(op)) {
          throw new ContractError("CONFLICT", "核对期间退款记录已变化，请重新查询");
        }
        if (probe.outcome === "APPLIED") {
          return this._settleRefund({ order, req, op, eventKey, nowMs, probe });
        }
        // 真实资金只回查。仅隔离账本明确证明未收到且支持原键复用时可继续模拟执行。
        const sandboxRetry = req.status === "RESULT_UNKNOWN" && this.financeBridge.realDebitsEnabled === false &&
          this.financeBridge.supportsProvenKeyReuse === true && probe.outcome === "PROVEN_NOT_APPLIED";
        if (!sandboxRetry) {
          this._commitRefund({ req, op }, () => {
            op.last_reconcile_evidence = probe;
            req.result_error = "MANUAL_REVIEW: 退款未确认到账，请按原事件核对";
          });
          throw new ContractError(
            "CONFLICT",
            "退款未确认到账，请按原记录核对，不重复发起退款"
          );
        }
        retryEvidence = probe;
      }

      if (op && isFirstDispatch && (
        op.status !== "FAILED" || op.reconcile_evidence?.outcome !== "PROVEN_NOT_APPLIED"
      )) {
        throw new ContractError("CONFLICT", "原退款流水尚未核清，不能发起新的退款");
      }
      const dispatch = op ?? {
        id: crypto.randomUUID(),
        order_id: order.id,
        kind: "REFUND",
        event_key: eventKey,
        peach_amount: resolvedPeach,
        amount_micropeach: resolvedMicro,
        sso_request_id: null,
        attempt_count: 0,
        created_at: new Date(nowMs).toISOString()
      };
      this._commitRefund({ order, req, op, eventKey }, () => {
        if (!op) this.store.financeOperations.set(eventKey, dispatch);
        if (retryEvidence) dispatch.last_reconcile_evidence = retryEvidence;
        dispatch.payload_hash = payloadHash;
        dispatch.refund_request_id = req.id;
        dispatch.status = "IN_FLIGHT";
        dispatch.last_error_code = null;
        dispatch.next_attempt_at = null;
        dispatch.legacy_reconcile_required = false;
        dispatch.attempt_count = (dispatch.attempt_count ?? 0) + 1;
        dispatch.updated_at = new Date(nowMs).toISOString();
        req.status = "EXECUTING";
        req.executed_at ??= dispatch.updated_at;
      });
      const user = this.store.users.get(order.cloud_user_id);
      // 资金发出后不再依赖操作人权限，但回执只能写回仍然匹配的原申请。
      const assertDispatch = () => {
        if (!matchesRequest(dispatch) || dispatch.payload_hash !== payloadHash ||
            req.status !== "EXECUTING" || dispatch.status !== "IN_FLIGHT") {
          throw new ContractError("CONFLICT", "资金请求发出后原流水已变化，请按原事件核对");
        }
      };
      let bridgeRes;
      try {
        bridgeRes = await this.financeBridge.adjustBalanceIdempotent({
          cloudUserId: order.cloud_user_id,
          ssoSubject: user?.subject,
          deltaPeach: resolvedPeach,
          deltaMicropeach: resolvedMicro,
          eventKey,
          reason: `日在校园预约订单退还 (${order.id}): ${req.reason}`,
          userObj: user
        });
        if (!bridgeRes.ok) {
          throw new ContractError("PAYMENT_RECONCILING", "上游未确认退款成功，已保留原订单及原事件键，等待核对");
        }
      } catch (err) {
        // 请求可能已到达上游，后续仅按原申请和原事件键核实。
        assertDispatch();
        this._commitRefund({ order, req, op: dispatch, eventKey }, () => {
          dispatch.status = "FAILED_RETRYABLE";
          dispatch.last_error_code = err?.code || "SSO_UNAVAILABLE";
          dispatch.next_attempt_at = new Date(nowMs + computeRetryBackoffMs(dispatch.attempt_count)).toISOString();
          req.status = "RESULT_UNKNOWN";
          req.result_error = dispatch.last_error_code;
        });
        throw err;
      }

      // 上游已成功，严格保存失败必须向调用方报告，不能转成延迟保存后返回成功。
      assertDispatch();
      return this._settleRefund({ order, req, op: dispatch, eventKey, nowMs, bridgeRes });
    });
  }

  /**
   * Back-compat executor kept for internal callers: refunds now REQUIRE an
   * approved refund request — no direct unilateral refund remains possible.
   */
  async issueRefundForOrder(orderId, { refundRequestId, actorRef }, nowMs = Date.now()) {
    const req = this.store.refundRequests.get(refundRequestId);
    if (!req || req.order_id !== orderId) {
      throw new ContractError(
        "FORBIDDEN",
        "Refunds require an approved dual-person refund request (refundRequestId)"
      );
    }
    return this.executeRefundRequest({ requestId: req.id, actorRef }, nowMs);
  }

  /**
   * Read-only reconciliation for a LEGACY refund operation that predates the
   * dual-approval request model (in-flight at upgrade, no request record).
   * Uses the ORIGINAL event key — never fabricates a request, never mints a
   * new key, never marks a result the upstream cannot confirm.
   */
  async reconcileLegacyRefundOperation(orderId, { actorRef }, nowMs = Date.now()) {
    this._requireFinanceOperator(actorRef);
    if (typeof this.financeBridge.queryOperationResult !== "function") {
      throw new ContractError(
        "CONFLICT",
        "Finance bridge exposes no read-back probe — manual reconciliation required, no re-dispatch"
      );
    }
    // Phase 1 (read-only, outside the lock): query the upstream by the ORIGINAL
    // event key with the expected amount/account as evidence requirements.
    const preOrder = this.store.reservationOrders.get(orderId);
    if (!preOrder) throw new ContractError("NOT_FOUND", "Order not found");
    const eventKey = buildRefundEventKey(orderId);
    const preOp = this.store.financeOperations.get(eventKey);
    if (!preOp) throw new ContractError("NOT_FOUND", "No refund operation exists for this order");
    const expectedMicropeach = preOp.amount_micropeach;
    const { matches } = refundPayload(orderId, expectedMicropeach);
    const originalRequestId = preOp.refund_request_id;
    const originalHash = preOp.payload_hash;
    if (preOrder.id !== orderId || !matches(preOp) || !Number.isSafeInteger(expectedMicropeach) || expectedMicropeach <= 0 ||
        (originalRequestId && this.store.refundRequests.has(originalRequestId))) {
      throw new ContractError("CONFLICT", "请核对原退款流水，双人审批的退款须从原申请核对");
    }
    const cloudUserId = preOrder.cloud_user_id;
    const probe = await this.financeBridge.queryOperationResult(eventKey, { expectedMicropeach, cloudUserId });

    // 核对回执和等待订单锁期间都可能发生撤权，写入前重新检查操作人。
    return this.withOrderLock(orderId, async () => {
      this._requireFinanceOperator(actorRef);
      const order = this.store.reservationOrders.get(orderId);
      const op = this.store.financeOperations.get(eventKey);
      if (!order || !op) throw new ContractError("NOT_FOUND", "Order or operation vanished");
      if (op !== preOp || order !== preOrder || !matches(op) || op.payload_hash !== originalHash ||
          op.refund_request_id !== originalRequestId || order.id !== orderId || order.cloud_user_id !== cloudUserId) {
        throw new ContractError("CONFLICT", "核对期间原账单或流水已变化，请重新查询");
      }
      if (op.refund_request_id && this.store.refundRequests.get(op.refund_request_id)) {
        throw new ContractError(
          "CONFLICT",
          "This refund is governed by a dual-person request — use the request execute path"
        );
      }
      if (!["IN_FLIGHT", "FAILED_RETRYABLE"].includes(op.status)) {
        // Already reconciled/settled by a racing reconcile — report idempotently.
        if (op.status === "SUCCEEDED" && order.payment_state === "REFUNDED") {
          return { reconciled: "SUCCEEDED", op, order, idempotent_replay: true };
        }
        throw new ContractError("CONFLICT", `Refund operation is ${op.status}; nothing to reconcile`);
      }

      return this._commitRefund({ order, op, eventKey }, () => {
        op.updated_at = new Date(nowMs).toISOString();
        if (probe.outcome !== "APPLIED" && probe.outcome !== "PROVEN_NOT_APPLIED") {
          op.legacy_reconcile_required = true;
          op.last_error_code = probe.reason || "UPSTREAM_PROBE_UNRESOLVED";
          op.last_reconcile_evidence = probe;
          return { reconciled: "UNKNOWN", reason: probe.reason || null, op, evidence: probe };
        }
        const applied = probe.outcome === "APPLIED";
        op.status = applied ? "SUCCEEDED" : "FAILED";
        op.legacy_reconcile_required = false;
        op.reconcile_evidence = probe;
        if (applied) {
          order.payment_state = "REFUNDED";
          order.refunded_at ||= new Date(nowMs).toISOString();
        } else {
          op.last_error_code = "LEGACY_NEVER_RECEIVED";
        }
        this.store.recordAudit({
          actor_kind: "FINANCE_OPERATOR",
          actor_ref: actorRef,
          action: "LEGACY_REFUND_RECONCILED",
          resource_kind: "reservation_order",
          resource_ref: orderId,
          outcome: applied ? "REFUNDED" : "NEVER_RECEIVED",
          detail: { event_key: eventKey, evidence: probe }
        });
        return { reconciled: applied ? "SUCCEEDED" : "NEVER_RECEIVED", op, order, evidence: probe };
      });
    });
  }

  /**
   * Independent finance retry worker — MUST be driven by its own timer, never
   * inside the reservation scanner's critical section. Bounded batch + bounded
   * concurrency + per-order exponential backoff (next_attempt_at). Orders
   * whose op exceeds the attempt ceiling are parked in MANUAL_REVIEW instead
   * of being silently skipped forever.
   */
  async retryPendingDebits(nowMs = Date.now(), { batchSize = 10, concurrency = 3 } = {}) {
    this.store.assertStorageWritable?.();
    if (this._retryWorkerRunning) {
      return { skipped: "worker_already_running", retried: [] };
    }
    this._retryWorkerRunning = true;
    try {
      const candidates = [];
      for (const order of this.store.reservationOrders.values()) {
        if (!order || order.school_result !== "CONFIRMED" || order.payment_state !== "DEBIT_PENDING") {
          continue;
        }
        const eventKey = buildDebitEventKey(order.id);
        const op = this.store.financeOperations.get(eventKey);
        if (op) {
          if (op.status === "IN_FLIGHT") {
            // Crash-safe recovery: an op stuck IN_FLIGHT beyond the staleness
            // window is retried with the SAME event_key (idempotent dedupe at
            // SSO side) rather than abandoned or blindly re-charged.
            const staleMs = nowMs - new Date(op.updated_at || 0).getTime();
            if (staleMs > 120_000) {
              op.status = "FAILED_RETRYABLE";
              op.next_attempt_at =
                op.next_attempt_at || new Date(nowMs + 1_000).toISOString();
            } else {
              continue;
            }
          }
          if (op.status === "MANUAL_REVIEW") continue;
          if (!["FAILED_RETRYABLE", "RESULT_UNKNOWN"].includes(op.status)) continue;
          if (Number(op.attempt_count || 0) >= 20) {
            op.status = "MANUAL_REVIEW";
            this.store.recordAudit({
              actor_kind: "FINANCE_WORKER",
              actor_ref: "retryPendingDebits",
              action: "DEBIT_MANUAL_REVIEW",
              resource_kind: "reservation_order",
              resource_ref: order.id,
              outcome: "RETRY_BUDGET_EXHAUSTED",
              detail: { event_key: eventKey, attempt_count: op.attempt_count }
            });
            continue;
          }
          const nextAt = op.next_attempt_at ? new Date(op.next_attempt_at).getTime() : 0;
          if (nextAt && nowMs < nextAt) continue;
        }
        candidates.push(order);
      }
      candidates.sort(
        (a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()
      );
      const batch = candidates.slice(0, Math.max(1, batchSize));

      const results = [];
      let cursor = 0;
      const worker = async () => {
        while (cursor < batch.length) {
          const order = batch[cursor];
          cursor += 1;
          try {
            const settled = await this.executeDebitForOrder(order.id, nowMs);
            const job = this.store.reservationJobs?.get?.(order.job_id);
            if (job && settled?.payment_state) {
              job.billing_state = settled.payment_state;
            }
            for (const outEv of this.store.outboxEvents || []) {
              if (
                outEv.aggregate_id === order.id &&
                !outEv.delivered_at &&
                settled?.payment_state === "PAID"
              ) {
                outEv.delivered_at = new Date(nowMs).toISOString();
              }
            }
            results.push({
              order_id: order.id,
              payment_state: settled?.payment_state || order.payment_state
            });
          } catch (err) {
            results.push({
              order_id: order.id,
              payment_state: "DEBIT_PENDING",
              error: err?.code || "RETRY_FAILED"
            });
          }
        }
      };
      const lanes = Math.min(Math.max(1, concurrency), Math.max(1, batch.length));
      await Promise.all(Array.from({ length: lanes }, () => worker()));
      this.lastRetryRun = {
        ran_at: new Date(nowMs).toISOString(),
        scanned_orders: this.store.reservationOrders.size,
        eligible: candidates.length,
        processed: batch.length,
        results
      };
      return { retried: results, eligible: candidates.length, processed: batch.length };
    } finally {
      this._retryWorkerRunning = false;
    }
  }

  /**
   * Operator-facing metrics for the finance worker: backlog age, retry counts,
   * manual-review queue. Cheap to compute; safe to expose read-only.
   */
  getFinanceWorkerMetrics(nowMs = Date.now()) {
    const pending = [];
    let manualReview = 0;
    let oldestPendingMs = null;
    for (const order of this.store.reservationOrders.values()) {
      if (!order || order.payment_state !== "DEBIT_PENDING") continue;
      pending.push(order.id);
      const createdMs = new Date(order.created_at || 0).getTime();
      if (oldestPendingMs === null || createdMs < oldestPendingMs) oldestPendingMs = createdMs;
      const op = this.store.financeOperations.get(buildDebitEventKey(order.id));
      if (op?.status === "MANUAL_REVIEW") manualReview += 1;
    }
    return {
      pending_debit_orders: pending.length,
      pending_order_ids: pending.slice(0, 50),
      manual_review_orders: manualReview,
      oldest_pending_age_ms: oldestPendingMs === null ? 0 : Math.max(0, nowMs - oldestPendingMs),
      worker_running: Boolean(this._retryWorkerRunning),
      last_run: this.lastRetryRun || null
    };
  }
}
