import { escapeHtml as esc } from "./ui-sdk.mjs";

function syncHint(sync) {
  if (sync.withdrawn) return "已撤回同步授权。如需恢复，请重新授权。";
  if (!sync.authorized) return "未找到有效的同步授权，请在手机上核对同步设置。";
  if (!sync.devices) return "没有启用的同步设备。请检查手机上的设备登记和同步开关。";
  const count = "已启用 " + sync.devices + " 台设备。";
  if (sync.behind === null) return count + "同步进度待核实，请在手机端查看。";
  if (sync.behind) return count + sync.behind + " 台尚未确认最新变更，请联网刷新。";
  return count + "设备已确认当前进度，内容是否完整请在手机上核对。";
}

export function renderAccountSupport({ search, page, pages, matched, total, detail }) {
  function link(number, expand = true) {
    const query = new URLSearchParams({ q: search, page: String(number) });
    if (expand) query.set("account", "self");
    return "/console/users?" + esc(query.toString());
  }
  return `
    <section class="xp-card">
      <h2>本人账号支持</h2>
      <p>仅可查看当前登录账号。学校身份和同步进度按各自有效授权显示。</p>
      <form action="/console/users" method="get" role="search">
        <label>搜索本人账号或学校 <input type="search" name="q" maxlength="80" value="${esc(search)}"></label>
        <button type="submit">查询</button> <a href="/console/users">清空条件</a>
      </form>
      ${!matched ? '<p role="status">当前授权范围内没有匹配记录。</p>' : `
        <p>本人账号 · 授权范围内的学校身份 ${total} 个</p>
        ${!detail ? `<a href="${link(page)}">查看账号支持</a>` : `
          <h3>学校身份</h3>
          ${detail.bindings.map((b, i) => `<p>档案 ${i + 1} · ${esc(b.school)} · ${b.reconfirm
            ? "请重新确认授权" : b.status === "DELEGATED_ACTIVE" ? "委托已启用" : "请核对绑定状态"}</p>`).join("") ||
            "<p>暂无可查看的学校身份，请检查绑定和授权状态。</p>"}
          ${pages > 1 ? `<nav aria-label="学校身份翻页">
            ${page > 1 ? `<a href="${link(page - 1)}">上一页</a>` : ""}
            第 ${page} 页，共 ${pages} 页
            ${page < pages ? `<a href="${link(page + 1)}">下一页</a>` : ""}
          </nav>` : ""}
          <h3>多端同步</h3><p>${syncHint(detail.sync)}</p>
          <h3>旧帖管理</h3><p>归属本账号 ${detail.posts} 条，已结束 ${detail.closed} 条。无主帖需要核验原始凭证。</p>
          ${detail.assignments.map(time => `<p>人工核验归属记录 · ${esc(time)}</p>`).join("") ||
            "<p>近期审计中未找到人工指派记录</p>"}
          <a href="${link(page, false)}">收起详情</a>`}`}
    </section>`;
}
