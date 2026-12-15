import { escapeHtml as esc, xpeachBadge } from "./ui-sdk.mjs";

const fields = {
  kill_switch: "预约保护", enabled: "启用", pinned: "置顶", auto_disabled: "自动停用",
  state: "任务状态", status: "处理状态", payment_state: "支付状态", capability_status: "服务能力",
  school_cancellation_state: "学校退座", security_state: "安全状态", version: "版本",
  clubs_count: "社团数", channels_count: "频道数", disabled_installations: "停用安装数"
};
const reasons = new Map([
  ["MANUAL_CHANGE", "管理员手动调整"], ["MAINTENANCE", "学校维护"], ["SERVICE_INCIDENT", "服务异常"],
  ["SERVICE_RESTORED", "服务恢复"], ["ISOLATED_CHECK", "隔离演练"]
]);

export function renderSchoolReason() {
  return `<label>本次开关调整原因
    <select class="input" id="school-change-reason">${Array.from(reasons, ([key, label]) =>
      `<option value="${key}">${label}</option>`).join("")}</select>
  </label>`;
}

function beijing(iso) {
  if (!iso) return "未记录";
  return new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 23).replace("T", " ");
}

function link(params) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== "" && value !== false) query.set(key, String(value));
  }
  return "/console/audit" + (query.size ? "?" + esc(query.toString()) : "");
}

const operationUrl = link({ view: "operations" });

export function auditTrail(kind, id) {
  if (!id) return "";
  return `<a class="xp-pill xp-pill--compact" id="audit-source-${esc(kind)}-${esc(id)}"
    href="${link({ view: "operations", object: kind + ":" + id, exact: 1 })}">查看此对象的操作日志</a>`;
}

function valueOf(key, value) {
  if (value == null) return "未记录";
  if (key === "kill_switch") return value ? "暂停预约" : "开放预约";
  if (typeof value === "boolean") return value ? "是" : "否";
  return esc(value);
}

function info(data) {
  return Object.entries(fields).filter(([key]) => Object.hasOwn(data ?? {}, key))
    .map(([key, name]) => name + " " + valueOf(key, data[key])).join(" · ");
}

function diff(detail) {
  const before = detail?.before ?? {};
  const after = detail?.after ?? {};
  const lines = Object.entries(fields).filter(([k]) => Object.hasOwn(before, k) || Object.hasOwn(after, k));
  if (!lines.length) return "<p>未记录前后值，无法还原差异。</p>";
  return lines.map(([key, title]) =>
    `<p>${title} · 变更前 ${valueOf(key, before[key])} → 变更后 ${valueOf(key, after[key])}${before[key] === after[key] ? "（未变化）" : ""}</p>`
  ).join("");
}

function original(event, source) {
  if (!source) return "<p>此类对象暂无可用的业务详情。</p>";
  if (source.failed) return '<p role="alert">关联业务读取失败，审计记录仍可查看。</p>';
  if (source.missing) return "<p>未找到对应的业务记录，不能据此推断操作结果。</p>";
  if (source.pending) return "<p>业务正在核实持久化结果，请稍后再次查询。</p>";
  const kind = event.resource_kind === "job" ? "reservation_job" : event.resource_kind;
  return `<p>当前业务状态 · ${info(source.record) || "未记录"}</p>
    <p>业务最近更新（北京时间） ${beijing(source.at)}</p>
    <a href="/console/${esc(source.page)}#audit-source-${esc(kind)}-${esc(event.resource_ref)}">返回原业务记录</a>`;
}

function details(selection, close, operations) {
  const { event: row, business } = selection;
  const d = row.detail;
  const reason = !d?.reason ? "未记录" : reasons.get(d.reason) ?? "原文已隐藏";
  return `<section class="xp-card" id="audit-detail" style="overflow-wrap:anywhere">
    <h2>脱敏详情</h2>
    <p>事件编号 <code>${esc(row.id)}</code> · ${esc(row.action)} · ${esc(row.outcome)}</p>
    <p>操作者 ${esc(row.actor_kind)} · ${esc(row.actor_ref)}</p>
    <p>对象 ${esc(row.resource_kind)}:${esc(row.resource_ref)}</p>
    <p>记录时间（北京时间） ${beijing(row.created_at)}</p>
    <p>业务变更时间（北京时间） ${beijing(d?.business_at)}</p>
    <p>原因 · ${esc(reason)}</p>${info(d) ? `<p>${info(d)}</p>` : ""}
    <h3>操作前后</h3>${diff(d)}
    <h3>关联业务</h3>${original(row, business)}
    ${row.operation ? `<a class="xp-pill" href="${link({ view: operations ? "" : "operations", event: row.id })}#audit-detail">${operations ? "查看同一审计事件" : "查看同一操作日志"}</a>` : ""}
    <a href="${close}">返回筛选结果</a>
  </section>`;
}

function eventRow(row, href, operations) {
  const object = row.resource_kind + ":" + row.resource_ref;
  const search = [row.actor_kind, row.actor_ref, row.action, object, row.outcome].join(" ").toLowerCase();
  const trail = link({ view: operations ? "" : "operations", object, exact: 1 });
  const tone = /DENY|FAILED|ERROR/.test(row.outcome) ? "danger" : "neutral";
  return `<article class="xp-row-card" data-audit-row data-audit-search="${esc(search)}" style="overflow-wrap:anywhere">
    <div class="xp-row-card-main"><div class="xp-entity-title-col">
      <div class="xp-badge-flow"><strong>${esc(row.action)}</strong>${xpeachBadge(row.outcome, tone)}</div>
      <div class="xp-row-card-meta"><span>操作者 ${esc(row.actor_kind)} · ${esc(row.actor_ref)}</span>
      <span>对象 ${esc(object)}</span><time datetime="${esc(row.created_at)}">${beijing(row.created_at)}</time></div>
      ${operations ? diff(row.detail) : ""}
      ${row.detail ? '<span class="text-xs text-muted">详情已按允许字段脱敏 [REDACTED]</span>' : ""}
      <div class="xp-badge-flow"><a class="xp-pill" href="${href}#audit-detail">查看脱敏详情</a>
        <a class="xp-pill" href="${trail}">${operations ? "同一对象的审计事件" : "同一对象的操作日志"}</a></div>
    </div></div>
  </article>`;
}

function notices(report) {
  if (!report || report.error) return `<p role="alert">${esc(report?.error || "审计记录读取失败")} <a href="/console/audit">重新读取</a></p>`;
  return report.incomplete ? '<p role="alert">部分记录无法解析，以下仅列可核实的记录。</p>' : "";
}

export function renderAuditSummary(report) {
  // 先看完整可见范围，再区分近期窗口为空。读取失败或部分缺失时不能推断没有记录。
  const empty = !report || report.error || report.incomplete || report.rows.length
    ? "" : report.total === 0 ? "暂无操作记录" : "最近十条内暂无可见记录";
  return `<section class="xp-card" style="margin-bottom:18px">
    <h2 class="xp-entity-title">最近审计事件</h2>
    <div class="xp-badge-flow"><a class="xp-pill" href="/console/audit">查看全部 →</a>
    <a class="xp-pill" href="${operationUrl}">操作日志</a></div>
    ${notices(report)}
    ${report?.rows.map(row => eventRow(row, link({ event: row.id }), false)).join("") || ""}
    ${empty ? `<p role="status">${empty}</p>` : ""}
  </section>`;
}

export function renderAuditView(report) {
  const { operations, rows, page, pages, filters, anchor, first } = report;
  const view = operations ? "operations" : "";
  const base = { ...filters, view, exact: report.exact ? 1 : "", anchor, first };
  const top = `<nav class="xp-badge-flow" aria-label="审计视角">
      <a class="xp-pill" href="/console/audit"${operations ? "" : ' aria-current="page"'}>审计事件</a>
      <a class="xp-pill" href="${operationUrl}"${operations ? ' aria-current="page"' : ""}>操作日志</a>
    </nav><p>审计事件列出权限范围内的全部留存记录。操作日志列出管理员、财务操作员的动作及有前后值的变更，使用同一事件编号关联。</p>`;
  if (report.error) return `<section class="xp-card">${top}${notices(report)}</section>`;
  const input = (name, title, type = "search") =>
    `<label>${title}<input class="input" type="${type}" name="${name}" value="${esc(filters[name])}" maxlength="128"${name === "q" ? ' id="audit-search"' : ""}></label>`;
  const empty = report.incomplete ? "当前未取得匹配的完整记录" :
    Object.values(filters).some(Boolean) ? "没有匹配记录" : operations ? "暂无操作日志" : "暂无审计事件";
  return `<section class="xp-card" id="section-audit">
    ${top}
    <h2>${operations ? "操作日志" : "审计事件"} · ${report.incomplete ? "总数待核实" : `${report.total} 条`}</h2>
    <p>日期和时间均为北京时间。输入关键词可在本页预览，提交后检索全部留存记录。</p>
    <form role="search" action="/console/audit" method="get">
      ${operations ? '<input type="hidden" name="view" value="operations">' : ""}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr));gap:12px">
        ${input("from", "起始日期", "date")}${input("to", "截止日期（含）", "date")}
        ${input("object", "对象类型或编号")}${input("action", "事件动作")}
        ${input("actor", "操作者编号或代号")}${input("outcome", "结果")}${input("q", "关键词")}
      </div>
      <button type="submit" class="xp-pill">筛选全部记录</button>
      <a class="xp-pill" href="${link({ view })}">清空条件</a>
    </form>
    ${notices(report)}
    ${report.fresh ? `<p role="status">已有新记录。<a href="${link({ ...filters, view, exact: base.exact })}">查看最新记录</a></p>` : ""}
    ${report.unavailable ? '<p role="alert">此详情已不可用，请重新筛选。</p>' : ""}
    ${report.selected ? details(report.selected, link({ ...base, page }), operations) : ""}
    <div class="xp-row-list" id="audit-admin-list">
      ${rows.map(row => eventRow(row, link({ ...base, page, event: row.id }), operations)).join("") ||
        `<p role="status">${empty}</p>`}
    </div>
    <nav class="xp-badge-flow" aria-label="审计翻页">
      ${page > 1 ? `<a class="xp-pill" href="${link({ ...base, page: page - 1 })}">上一页</a>` : ""}
      第 ${page} 页${report.incomplete ? "（仅含可核实记录）" : `，共 ${pages} 页`}
      ${page < pages ? `<a class="xp-pill" href="${link({ ...base, page: page + 1 })}">下一页</a>` : ""}
    </nav>
  </section>`;
}
