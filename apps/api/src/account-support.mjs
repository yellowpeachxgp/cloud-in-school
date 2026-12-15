// 支持职责与普通管理、财务职责分开。角色只决定入口，不能代替另一位用户的授权。
export function supportViewer(store, identity, cookieAuth, nowMs) {
  if (!cookieAuth || !["WEB_PORTAL", "WEB_CONSOLE"].includes(cookieAuth.sessionFlow)) return null;
  const id = cookieAuth.cloudUserId;
  const roles = store.getUserRoles(id);
  if (!roles.some(role => role === "SUPPORT_OPERATOR" || role === "SUPPORT")) return null;

  // 网页会话可以续签访问凭证。这里还要确认原设备会话仍属于本人，未撤销或过期。
  let verified;
  try {
    verified = identity.verifyAccessToken(cookieAuth.accessToken, nowMs);
  } catch {
    return null;
  }
  const session = store.deviceSessions.get(verified.sessionId);
  if (verified.cloudUserId !== id || !session || session.cloud_user_id !== id ||
      session.family_id !== verified.familyId || session.flow !== cookieAuth.sessionFlow ||
      session.revoked_at !== null || !(Date.parse(session.expires_at) > nowMs)) return null;
  return store.users.get(id);
}

const schoolScopes = new Set(["LIBRARY_SEAT_RESERVATION", "CREDENTIAL_ESCROW", "SCHOOL_CREDENTIAL_ESCROW", "CLOUD_AUTO_BOOKING"]);

function authorizedBinding(store, viewer, binding, nowMs) {
  if (binding.cloud_user_id !== viewer.id || binding.revoked_at || binding.status === "REVOKED") return false;
  const grant = store.consents.get(binding.consent_id);
  const version = Number(viewer.auth_version ?? 1);
  if (!grant || grant.id !== binding.consent_id || grant.cloud_user_id !== viewer.id ||
      !binding.school_id || grant.school_id !== binding.school_id ||
      (grant.school_binding_id && grant.school_binding_id !== binding.id) ||
      grant.withdrawn_at || (grant.expires_at && !(Date.parse(grant.expires_at) > nowMs)) ||
      Number(binding.auth_version ?? 1) !== version || Number(grant.auth_version ?? 1) !== version) return false;
  return grant.purpose ? schoolScopes.has(grant.purpose) :
    Array.isArray(grant.scope_list) && grant.scope_list.some(scope => schoolScopes.has(scope));
}

// 当前没有能证明跨账号委托的支持工单。只按已认证的本人取数，查询参数不能提供身份或扩大范围。
export function accountSupport(store, syncE2ee, viewer, query, nowMs) {
  if (!viewer || query.getAll("account").some(value => value !== "self" && value !== viewer.id)) return null;
  const search = (query.get("q") || "").trim().slice(0, 80);
  const key = search.toLowerCase();
  const bindings = store.recordsForUser("schoolBindings", viewer.id)
    .filter(binding => authorizedBinding(store, viewer, binding, nowMs));
  const accountMatch = [viewer.id, viewer.username, viewer.display_name]
    .some(value => String(value || "").toLowerCase().includes(key));
  const matching = accountMatch ? bindings : bindings.filter(b => b.school_id.toLowerCase().includes(key));
  const pageSize = 20;
  const pages = Math.ceil(matching.length / pageSize);
  const page = Math.max(1, Math.min(pages, Number.parseInt(query.get("page"), 10) || 1));
  const result = { search, page, pages, matched: accountMatch || matching.length > 0 };
  if (!result.matched) return result;
  result.total = matching.length;
  if (!query.has("account")) return result;

  const posts = store.momentsState.posts.filter(post => post?.owner_cloud_user_id === viewer.id);
  const owned = new Set(posts.map(post => post.id).filter(Boolean));
  result.detail = {
    bindings: matching.slice((page - 1) * pageSize, page * pageSize).map(b => ({
      school: b.school_id, status: b.status,
      reconfirm: Boolean(b.credential_needs_reconfirmation) ||
        Boolean(b.credential_expires_at && !(Date.parse(b.credential_expires_at) > nowMs))
    })),
    sync: syncE2ee.deviceProgressForOwner(viewer.id, nowMs),
    posts: posts.length,
    closed: posts.filter(p => ["CLOSED", "RESOLVED"].includes(p.status)).length,
    assignments: store.auditEvents.filter(event => event.action === "ADMIN_ASSIGN_LEGACY_MOMENTS_POST" &&
      event.resource_kind === "moments_post" && owned.has(event.resource_ref) &&
      event.detail?.assigned_owner_cloud_user_id === viewer.id && event.outcome === "CLAIMED")
      .slice(-10).reverse().map(event => event.created_at)
  };
  return result;
}
