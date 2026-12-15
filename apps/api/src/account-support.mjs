const pageSize = 20;

// 页面只接收支持所需的字段，不能透传账号、凭据、动态正文和同步密文。
export function accountSupport(store, query) {
  const search = (query.get("q") || "").trim().slice(0, 80);
  const key = search.toLowerCase();
  const selected = query.get("account");
  const page = Math.max(1, Math.min(1000000, Number.parseInt(query.get("page"), 10) || 1));
  const rows = [];
  let count = 0;
  for (const user of store.users.values()) {
    if (key && ![user.id, user.username, user.display_name].some(v => String(v || "").toLowerCase().includes(key))) continue;
    count++;
    if (count <= (page - 1) * pageSize || rows.length === pageSize) continue;
    const bindings = store.recordsForUser("schoolBindings", user.id);
    rows.push({
      id: user.id, name: user.display_name || user.username || "未命名用户",
      status: user.status, total: bindings.length, active: bindings.filter(b => !b.revoked_at && b.status !== "REVOKED").length
    });
  }
  const result = { rows, count, search, page, pages: Math.ceil(count / pageSize), selected };
  if (!selected || !rows.some(row => row.id === selected)) return result;
  const sync = store.syncUserStates.get(selected);
  const devices = store.recordsForUser("syncDevices", selected).filter(d => d.status === "ACTIVE" && !d.revoked_at);
  const posts = store.momentsState.posts.filter(post => post?.owner_cloud_user_id === selected);
  result.detail = {
    account: rows.find(row => row.id === selected),
    bindings: store.recordsForUser("schoolBindings", selected).map(b => ({
      school: b.school_id, revoked: Boolean(b.revoked_at) || b.status === "REVOKED",
      reconfirm: Boolean(b.credential_needs_reconfirmation), status: b.status
    })),
    withdrawn: Boolean(sync?.consent_withdrawn_at), devices: devices.length,
    behind: devices.filter(d => d.acknowledged_cursor_position < sync?.latest_change_sequence).length,
    posts: posts.length, closed: posts.filter(p => ["CLOSED", "RESOLVED"].includes(p.status)).length,
    assignments: store.auditEvents.filter(event => event.action === "ADMIN_ASSIGN_LEGACY_MOMENTS_POST" &&
      event.detail?.assigned_owner_cloud_user_id === selected && event.outcome === "CLAIMED")
      .slice(-10).reverse().map(event => event.created_at)
  };
  return result;
}
