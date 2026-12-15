import { escapeHtml as esc } from "./ui-sdk.mjs";

export function renderAccountSupport(data) {
  const { rows, search, page, pages, count, selected, detail } = data;
  function link(number, id = "") {
    const query = new URLSearchParams({ q: search, page: String(number) });
    if (id) query.set("account", id);
    return "/console/users?" + esc(query.toString());
  }
  const status = row => ({ ACTIVE: "正常", DISABLED: "已停用", SUSPENDED: "已暂停" })[row.status] || "状态待核实";
  const sync = detail?.withdrawn ? "已撤回同步授权。如需恢复，请本人重新授权。"
    : !detail?.devices ? "没有启用的同步设备。请本人检查设备登记和同步开关。"
    : detail.behind ? detail.behind + " 台设备尚未确认最新变更。请联网刷新并核对最后同步时间。"
    : "已启用设备均已确认当前进度。如仍缺少内容，请本人核对同步范围。";
  return `
    <section class="xp-card">
      <form action="/console/users" method="get" role="search">
        <label>查找云账号 <input type="search" name="q" maxlength="80" placeholder="昵称、用户名或云账号编号" value="${esc(search)}"></label>
        <button type="submit">查询</button> <a href="/console/users">清空条件</a>
      </form>
      <p>找到 ${count} 个账号</p>
      ${selected && !detail ? "<p role=\"status\">当前页找不到该账号，请重新查询。</p>" : ""}
      ${detail ? `<section class="xp-row-card-main"><div>
        <h2>账号支持 · ${esc(detail.account.name)}</h2>
        <p>云账号${status(detail.account)} · 编号 ${esc(detail.account.id)}</p>
        <h3>学校身份</h3>
        ${detail.bindings.map((b, i) => `<p>档案 ${i + 1} · ${esc(b.school)} · ${b.revoked ? "已解绑" :
          b.reconfirm ? "需本人重新确认授权" : b.status === "DELEGATED_ACTIVE" ? "委托已启用" : "请本人核对绑定状态"}</p>`).join("") || "<p>未记录学校身份</p>"}
        <h3>多端同步</h3><p>${sync}</p>
        <h3>旧帖管理</h3><p>归属本账号 ${detail.posts} 条，已结束 ${detail.closed} 条。无主帖需核验原始凭证，不能凭联系方式认领。</p>
        ${detail.assignments.map(time => `<p>人工核验归属记录 · ${esc(time)}</p>`).join("") || "<p>近期审计中未找到人工指派记录</p>"}
        <a href="${link(page)}">收起详情</a>
      </div></section>` : ""}
      <div class="xp-row-list">${rows.map(row => `<article class="xp-row-card">
        <div><strong>${esc(row.name)}</strong> · ${status(row)} · 编号 ${esc(row.id.slice(0, 12))}
        <p>学校身份 ${row.total} 个，其中未解绑 ${row.active} 个</p></div>
        <a href="${link(page, row.id)}">查看账号支持</a></article>`).join("") || "<p>当前页没有匹配的账号</p>"}</div>
      <nav aria-label="接入用户翻页">
        ${page > 1 ? `<a href="${link(page - 1)}">上一页</a>` : ""}
        ${count ? `第 ${page} 页，共 ${pages} 页` : ""}
        ${page < pages ? `<a href="${link(page + 1)}">下一页</a>` : ""}
      </nav>
    </section>`;
}
