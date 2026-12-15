import { renderAccountSupport } from "./account-support.mjs";
import http from "node:http";
import crypto from "node:crypto";
import {
  MICROPEACH_PER_PEACH
} from "../../../packages/contracts/src/index.mjs";
import {
  cleanDisplayText,
  escapeHtml,
  xpeachBadge,
  xpeachStatusDot,
  xpeachBentoTile,
  xpeachEmptyState,
  xpeachClubCard,
  xpeachChannelCard,
  xpeachCompetitionCard,
  reservationAmount,
  orderPriceMicropeach,
  refundLabel,
  xpeachOrderRowCard,
  xpeachSchoolControlCard,
  xpeachAuditRowCard
} from "./ui-sdk.mjs";

export const CONSOLE_VIEWS = [
  { id: "overview", title: "运维总览", role: "ADMIN" },
  { id: "jobs", title: "预约任务管理", role: "OPERATOR" },
  { id: "orders", title: "账单与退还", role: "FINANCE" },
  { id: "audit", title: "审计事件检索", role: "ADMIN" },
  { id: "schools", title: "学校服务管理", role: "OPERATOR" },
  { id: "content", title: "校园内容云控", role: "OPERATOR" },
  { id: "users", title: "接入用户管理", role: "SUPPORT" },
  { id: "finance-reconcile", title: "🍑 财务对账", role: "FINANCE" },
  { id: "refund-approvals", title: "账单退还审批", role: "FINANCE" },
  { id: "plugin-registry", title: "功能扩展中心", role: "OPERATOR" },
  { id: "audit-log", title: "操作审计日志", role: "ADMIN" },
  { id: "user-support", title: "账号支持", role: "SUPPORT" }
];

export const CONSOLE_UI_VERSION = "20261117a";

function renderHead(title = "日在校园 · 运维管理控制台") {
  return `<!doctype html>
<html lang="zh-CN" data-ui-style="liquid-glass">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" content="#f4f7fb" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#0b1120" media="(prefers-color-scheme: dark)" />
    <title>${escapeHtml(title)}</title>
    <link rel="icon" type="image/png" href="/static/xpeach-logo.png" />
    <link rel="apple-touch-icon" href="/static/xpeach-logo.png" />
    <script>
      (function () {
        try {
          var savedTheme = localStorage.getItem("xpeach-theme");
          var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
          var theme = savedTheme === "dark" || savedTheme === "light" ? savedTheme : (prefersDark ? "dark" : "light");
          document.documentElement.setAttribute("data-theme", theme);
          var savedStyle = localStorage.getItem("xpeach-ui-style");
          var uiStyle = savedStyle === "flutter-m3" || savedStyle === "liquid-glass" ? savedStyle : "liquid-glass";
          document.documentElement.setAttribute("data-ui-style", uiStyle);
        } catch (e) {}
      })();
    </script>
    <link rel="stylesheet" href="/static/app.css?v=${CONSOLE_UI_VERSION}" />
    <link rel="stylesheet" href="/static/xpeach-sdk.css?v=${CONSOLE_UI_VERSION}" />
  </head>`;
}

export function renderLoginRecoveryHtml() {
  return `${renderHead("登录链接已失效 · 日在校园")}
    <body class="auth-body"><main class="auth-card xp-card">
      <h1>登录链接已过期或已使用</h1>
      <p>请回到云端主页继续。已登录的账号会直接进入工作台；尚未登录时可重新发起登录。</p>
      <a class="btn btn-primary" href="/reservations" rel="noreferrer">回到云端主页</a>
    </main></body></html>`;
}

export function renderMobileCallbackHtml({ ticket, txn }) {
  const safeTicket = escapeHtml(ticket || "");
  const safeTxn = escapeHtml(txn || "");
  const customSchemeUrl = `dayinschool://auth/callback?ticket=${encodeURIComponent(
    ticket || ""
  )}&txn=${encodeURIComponent(txn || "")}`;

  return `${renderHead("登录成功 · 正在返回日在校园 App")}
  <body class="auth-body">
    <div class="auth-shell">
      <header class="auth-brand">
        <a class="brand" href="/">
          <img src="/static/xpeach-logo.png" alt="XPeach" class="brand-logo brand-logo--lg" width="44" height="44" />
          <div class="brand-text">
            <span class="brand-name">XPeach</span>
            <span class="brand-sub">🍑 账户中心 · 日在校园</span>
          </div>
        </a>
      </header>
      <main class="card auth-window xp-card">
        <div class="auth-header">
          <div class="auth-eyebrow">🍑 XPeach 统一认证</div>
          <h1 class="auth-title">认证成功</h1>
          <p class="auth-subtitle">正在为您返回「日在校园」App 并同步您的账号与 🍑 余额…</p>
        </div>
        <div class="stack gap-3">
          <a class="btn btn-primary btn-block btn-lg" id="open-app-btn" href="${customSchemeUrl}">立即返回日在校园 App</a>
          <a class="btn btn-secondary btn-block" href="/reservations">进入网页版云端抢座</a>
        </div>
        <input type="hidden" id="cb-ticket" value="${safeTicket}" />
        <input type="hidden" id="cb-txn" value="${safeTxn}" />
      </main>
      <footer class="auth-footer">
        <span>🍑 XPeach Account Center · 日在校园</span>
      </footer>
    </div>
    <script src="/static/app.js?v=${CONSOLE_UI_VERSION}" defer></script>
    <script>
      (function () {
        var target = ${JSON.stringify(customSchemeUrl).replace(/</g, "\\u003c")};
        setTimeout(function () {
          window.location.href = target;
        }, 180);
      })();
    </script>
  </body>
</html>`;
}

function renderUnauthenticatedLandingHtml({ mode = "portal", nonAdminBlocked = false, financeDenied = false } = {}) {
  const isConsoleGate = mode === "console";
  const pageTitle = isConsoleGate ? "日在校园 · 运维管理控制台" : "日在校园 · 云端抢座";
  return `${renderHead(pageTitle)}
  <body class="auth-body">
    <header class="auth-toolbar" aria-label="偏好设置">
      <div class="auth-toolbar-inner" style="display:flex;gap:8px;align-items:center;">
        <button type="button" class="xp-pill xp-pill--compact" data-ui-style-toggle title="切换 Flutter M3 / 液态毛玻璃设计风格">
          <span data-ui-style-label>✨ 液态毛玻璃</span>
        </button>
        <button type="button" class="icon-btn theme-toggle" data-theme-toggle aria-label="切换明暗主题" title="切换明暗主题">
          <svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="4"></circle>
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"></path>
          </svg>
          <svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
          </svg>
          <span class="theme-toggle-label" data-theme-label>主题</span>
        </button>
      </div>
    </header>
    <div class="auth-shell">
      <header class="auth-brand">
        <a class="brand" href="/">
          <img src="/static/xpeach-logo.png" alt="XPeach" class="brand-logo brand-logo--lg" width="44" height="44" />
          <div class="brand-text">
            <span class="brand-name">XPeach</span>
            <span class="brand-sub">日在校园</span>
          </div>
        </a>
      </header>
      <main class="card auth-window xp-card">
        ${
          isConsoleGate
            ? `<div class="auth-header">
                <div class="auth-eyebrow">🍑 XPeach 管理员认证</div>
                <h1 class="auth-title">日在校园 · 运维管理控制台</h1>
                <p class="auth-subtitle" id="landing-subtitle">${
                  financeDenied ? "当前账号没有账单查看权限" : nonAdminBlocked
                    ? "当前登录账号无管理员权限（仅限 owner/admin 访问运维后台）。您可以直接前往云端抢座工作台。"
                    : "仅限 owner/admin 管理员登录。登录后可执行预约任务监控、账单对账退还、学校服务熔断与校园内容云控。"
                }</p>
              </div>
              <div class="stack gap-3">
                ${
                  financeDenied
                    ? `<a class="btn btn-primary btn-block btn-lg" href="/console">返回运维总览</a>`
                    : nonAdminBlocked
                    ? `<a class="btn btn-primary btn-block btn-lg" href="/reservations">返回我的云端抢座工作台</a>
                       <a class="btn btn-secondary btn-block btn-lg" href="/api/v1/auth/web/logout">切换管理员账号登录</a>`
                    : `<a class="btn btn-primary btn-block btn-lg" id="sso-login-btn" href="/api/v1/auth/web/start?flow=console&return_to=/console">使用 XPeach 管理员账号登录</a>
                       <a class="btn btn-secondary btn-block btn-lg" href="/reservations">前往学生云端抢座入口</a>`
                }
              </div>`
            : `<div class="auth-header">
                <div class="auth-eyebrow">🍑 XPeach 云端通行证</div>
                <h1 class="auth-title">日在校园 · 图书馆云端抢座</h1>
                <p class="auth-subtitle" id="landing-subtitle">登录并绑定校园学号，在学校开放窗口内自选预约时刻和备选座位。实际结果以学校回查为准。</p>
              </div>
              <div class="stack gap-3">
                <a class="btn btn-primary btn-block btn-lg" id="sso-login-btn" href="/api/v1/auth/web/start?flow=portal&return_to=/reservations">
                  使用 XPeach 账号登录开启云端抢座
                </a>
                <a class="btn btn-secondary btn-block btn-lg" href="https://sso.xpeach.codes/portal">
                  查看 XPeach 账户与 🍑 余额
                </a>
              </div>
              <div class="auth-divider"><span>云端抢座核心能力</span></div>
              <div class="xp-card-grid" style="grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); gap: 10px;">
                <div class="xp-well">
                  <div class="xp-entity-title" style="font-size: 14px;">按学校规则自选时刻</div>
                  <p class="xp-entity-summary" style="font-size: 12px; margin-top: 4px;">计划时刻前 30 分钟初检、前 5 分钟复检。实际发起时间可能受网络和学校服务影响。</p>
                </div>
                <div class="xp-well">
                  <div class="xp-entity-title" style="font-size: 14px;">实时空位加载与多备选</div>
                  <p class="xp-entity-summary" style="font-size: 12px; margin-top: 4px;">直连河工大图书馆座位系统，支持首选 + 2 个备选座位及连续 3/7/14/30 天自动连抢。</p>
                </div>
                <div class="xp-well">
                  <div class="xp-entity-title" style="font-size: 14px;">学校结果与账单分开查看</div>
                  <p class="xp-entity-summary" style="font-size: 12px; margin-top: 4px;">学校确认成功后按建单报价结算。手机联网拉取后才会更新，请在 App 查看最近更新时间。</p>
                </div>
              </div>`
        }
      </main>
      <footer class="auth-footer">
        <span>XPeach · 日在校园</span>
        <span>·</span>
        <a href="/console">运维控制台</a>
        <span>·</span>
        <a href="https://sso.xpeach.codes/portal">XPeach 主站</a>
        <span>·</span>
        <a href="https://github.com/yellowpeachxgp/day-in-school/releases/latest" target="_blank" rel="noopener">Android 客户端下载</a>
      </footer>
    </div>
    <script src="/static/app.js?v=${CONSOLE_UI_VERSION}" defer></script>
    <script>
      (function () {
        var styleBtn = document.querySelector("[data-ui-style-toggle]");
        var styleLabel = document.querySelector("[data-ui-style-label]");
        function syncStyleLabel() {
          if (!styleLabel) return;
          var cur = document.documentElement.getAttribute("data-ui-style") || "liquid-glass";
          styleLabel.textContent = cur === "liquid-glass" ? "毛玻璃" : "经典 M3";
        }
        syncStyleLabel();
        if (styleBtn) {
          styleBtn.addEventListener("click", function () {
            var cur = document.documentElement.getAttribute("data-ui-style") || "liquid-glass";
            var next = cur === "liquid-glass" ? "flutter-m3" : "liquid-glass";
            document.documentElement.setAttribute("data-ui-style", next);
            try { localStorage.setItem("xpeach-ui-style", next); } catch (e) {}
            syncStyleLabel();
          });
        }

        var params = new URLSearchParams(window.location.search);
        var webTicket = params.get("web_ticket");
        var txn = params.get("txn");
        if (webTicket && txn) {
          var sub = document.getElementById("landing-subtitle");
          if (sub) sub.textContent = "正在登录，请稍候…";
          fetch("/api/v1/auth/web/exchange", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ login_txn: txn, web_ticket: webTicket })
          })
            .then(function (r) { return r.json(); })
            .then(function (res) {
              if (res && res.ok && res.data && res.data.access_token) {
                localStorage.setItem("dis_web_session", JSON.stringify(res.data));
              }
              window.location.replace(window.location.pathname || "/");
            })
            .catch(function () {
              window.location.replace("/");
            });
        }
      })();
    </script>
  </body>
</html>`;
}

// 服务端首屏和浏览器执行回执共用同一套展示规则，避免刷新前后口径不同。
function reservationTime(iso) {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "暂无回执";
  return new Date(timestamp + 8 * 3600000).toISOString().slice(0, 19).replace("T", " ");
}

function reservationWallet(wallet, userId) {
  const balance = wallet?.micropeach_balance;
  const unavailable = { text: "余额待核实", balance: null };
  if (!userId || wallet?.cloud_user_id !== userId) return unavailable;
  if (wallet.source === "xpeach-sso-uninitialized") return { ...unavailable, text: "余额尚未初始化" };
  if (!Number.isSafeInteger(balance)) return unavailable;
  const text = "🍑 " + (balance / MICROPEACH_PER_PEACH).toFixed(4).replace(/(\.[0-9]{2,3}?)0+$/, "$1");
  // 缓存快照的 fetched_at 也可能是本次请求时间，不能据此认定余额有效。
  if (wallet.source === "xpeach-sso-cached") return { ...unavailable, text: "缓存余额 " + text + "（可能已过期）" };
  if (wallet.source === "xpeach-sso-sandbox") return { balance, text: "沙箱余额 " + text };
  if (wallet.source === "xpeach-sso-live") return { balance, text };
  return unavailable;
}

function reservationBill(order, billingState) {
  // 补扣和退还可单独更新订单。任务上残留的欠费或已付标记不能替代订单回执。
  if (!order?.id) return billingState === "HELD_PENDING_REVIEW" ? "暂停结算，待核实" : "暂无结算回执";
  const payment = order.payment_state;
  const amount = orderPriceMicropeach(order);
  const price = Number.isSafeInteger(amount) && amount >= 0 ? " " + reservationAmount(amount) + " 🍑" : "";
  if (payment === "DEBIT_PENDING") return "待扣费" + price;
  if (payment === "PAYMENT_DUE") return "欠费待补扣" + price;
  if (payment === "HELD_PENDING_REVIEW") return "暂停结算，待核实";
  if (payment === "PAID") return "已结清" + price;
  if (payment === "REFUNDED") return refundLabel(order) + (price ? "，原价" + price : "");
  if (payment === "NOT_REQUIRED") return "无需扣费";
  return "暂无结算回执";
}

function reservationStatus(job, plan, order, nextJobId) {
  const state = job.state;
  const stopPending = Boolean(job._stopPersistencePending || plan._stopPersistencePending);
  const unknown = ["RESULT_UNKNOWN", "DELEGATION_STOPPED_RESULT_UNKNOWN"].includes(state) ||
    ["RESULT_UNKNOWN", "DISPATCH_INTENT"].includes(job.external_execution_state);
  const receipt = job.school_reservation;
  const states = [state, job.display_status, job.school_cancellation_state,
    receipt?.school_cancellation_state, receipt?.official_status];
  const cancelled = !stopPending && !unknown && state === "SCHOOL_CANCELLED" &&
    job.school_cancellation_state === "SCHOOL_CANCELLED" &&
    (!job.display_status || job.display_status === "SCHOOL_CANCELLED") &&
    (!receipt || (receipt.official_status === "SCHOOL_CANCELLED" &&
      receipt.school_cancellation_state === "SCHOOL_CANCELLED" &&
      (!receipt.job_id || receipt.job_id === (job.job_id || job.id))));
  const cancelUnknown = states.some(value => value === "CANCEL_RESULT_UNKNOWN" || value === "CANCEL_IN_PROGRESS") ||
    (!cancelled && states.includes("SCHOOL_CANCELLED")) ||
    (stopPending && states.includes("MANUAL_ACTION_REQUIRED"));
  const manual = !cancelUnknown && job.school_cancellation_state === "MANUAL_ACTION_REQUIRED";
  const confirmed = !cancelled && !cancelUnknown && !unknown &&
    ["CONFIRMED", "DELEGATION_STOPPED_SCHOOL_CONFIRMED"].includes(state);
  const queued = !manual && !unknown && !cancelled && !cancelUnknown &&
    (!job.user_intent_state || job.user_intent_state === "ACTIVE") &&
    ["ARMED", "QUEUED", "PRECHECK_OK", "FINAL_CHECK_OK", "READY_TO_FIRE"].includes(state);
  let school = "结果待核实";
  if (cancelUnknown) school = "退座结果待核实";
  else if (cancelled) school = "学校已退座";
  else if (unknown) school = "学校结果待核实，请勿重复提交";
  else if (confirmed) school = "学校已确认预约";
  else if (job.user_intent_state === "NEEDS_RECONFIRMATION") school = "待重新确认授权";
  else if (queued) school = "等待执行";
  else if (state === "EXECUTING") school = "执行中";
  else if (state === "SKIPPED_FINANCE") school = "余额不足，已跳过";
  else if (state === "SKIPPED_AUTH") school = "授权失效，已跳过";
  else if (state === "FAILED") school = "预约失败";
  else if (state === "EXPIRED") school = "已过预约窗口";
  else if (state === "CANCELLED" || state === "REVOKED") school = "已停止委托";
  if (stopPending) school = cancelUnknown ? "退座结果待核实，记录尚未保存" : "停止结果待核实，记录尚未保存";
  else if (manual && !cancelled) school += "，退座需人工处理，请到学校端核实";
  if (job.capability === "MOCK_ONLY") school = "模拟环境 · " + school;

  const linkedOrder = order?.id && order.job_id && order.job_id === job.id ? order : null;
  const bill = reservationBill(linkedOrder, job.billing_state);
  let renewal = "暂无续期回执";
  const due = linkedOrder?.payment_state === "PAYMENT_DUE";
  if (stopPending) renewal = "停止结果待核实";
  else if (due && plan.enabled === false) renewal = "欠费，后续续期已停止";
  else if (plan.enabled === false || state === "DELEGATION_STOPPED_SCHOOL_CONFIRMED") renewal = "后续续期已停止";
  else if (due) renewal = "欠费会暂停续期，计划状态待核实";
  else if (nextJobId || job.next_job_id) renewal = "已生成下一次任务";
  else if (Number(job.repeat_days ?? plan.repeat_days) === 1) renewal = "单次计划，无需续期";
  else if (Number(job.repeat_days ?? plan.repeat_days) > 1) renewal = "连续计划，下一次任务待核实";

  const actual = Date.parse(job.attempt_started_at);
  const target = Date.parse(job.booking_local_date + "T" + job.target_local_time + "+08:00");
  let execution = reservationTime(job.attempt_started_at);
  if (actual > target) execution += "（延迟 " + (actual - target) / 1000 + " 秒）";
  if (actual < target) execution += "（提前执行）";
  return { school, bill, renewal, execution, confirmed: confirmed && !stopPending, queued: queued && !stopPending,
    cancelled, cancelUnknown, manual, due, stopPending };
}

const devicePullNotice = "设备最后拉取时间暂无回执，请在手机端核实。";

function renderReservationJob(job, plan, order) {
  const status = reservationStatus(job, plan, order);
  const jobId = escapeHtml(job.id);
  const planId = escapeHtml(plan.id || job.plan_id);
  const date = escapeHtml(job.booking_local_date);
  const area = job.confirmed_region_name || plan.area_name || plan.area_code || "图书馆自习室";
  const seat = job.confirmed_seat_name || job.booked_seat_alias ||
    (Array.isArray(plan.candidate_seats) ? plan.candidate_seats.join(" / ") : "");
  const actions = [];
  if (status.stopPending && !status.cancelUnknown) {
    actions.push(`<button type="button" class="xp-pill xp-pill--compact" data-cancel-job="${jobId}" data-plan-id="${planId}" data-stop-read-only="true">只读核实停止结果</button>`);
  } else if (status.cancelUnknown) {
    actions.push(`<button type="button" class="xp-pill xp-pill--compact" data-verify-seat-job="${jobId}" data-seat-plan="${planId}">只读核实退座结果</button>`);
  } else if (!status.manual && status.confirmed) {
    actions.push(`<button type="button" class="xp-pill xp-pill--compact" data-cancel-seat-job="${jobId}" data-seat-plan="${planId}">退座并停止后续委托</button>`);
  }
  if (status.queued) {
    if (date && plan.enabled !== false) {
      actions.push(`<button type="button" class="xp-pill xp-pill--active xp-pill--compact" data-execute-now-job="${jobId}" data-plan-id="${planId}" data-booking-date="${date}">立即抢座</button>`);
    }
    actions.push(`<button type="button" class="xp-pill xp-pill--compact" data-cancel-job="${jobId}" data-plan-id="${planId}">停止委托</button>`);
  } else if (!status.stopPending && planId && plan.enabled === true) {
    actions.push(`<button type="button" class="xp-pill xp-pill--compact" data-stop-plan="${planId}" data-stop-job="${jobId}" data-plan-id="${planId}">停止后续连抢</button>`);
  }

  return `<article class="xp-row-card" data-job-row="${jobId}">
    <div class="xp-row-card-main">
      <div class="xp-icon-box xp-icon-box--sm" aria-hidden="true">💺</div>
      <div class="xp-entity-title-col">
        <div class="xp-badge-flow">
          <span class="xp-row-card-title">${escapeHtml(area)}</span>
          <code class="xp-code-pill">${escapeHtml(seat || "座位待核实")}</code>
          <span id="school-state-${jobId}">${xpeachBadge(status.school, status.confirmed && !status.manual ? "success" : status.queued ? "primary" : "warning")}</span>
          ${xpeachBadge("账单 · " + status.bill, "peach")}
        </div>
        <div class="xp-row-card-meta">
          <span>目标（北京时间） ${date || "日期待核实"} ${escapeHtml(job.target_local_time || plan.target_local_time || "时刻待核实")}</span>
          <span>实际开始（北京时间） ${escapeHtml(status.execution)}</span>
          ${job.result_verified_at ? `<span>学校回查（北京时间） ${reservationTime(job.result_verified_at)}</span>` : ""}
          <span>用座时段 ${escapeHtml(plan.slot_window || "待核实")}</span>
          ${job.external_booking_id ? `<span>学校预约号 <code>${escapeHtml(job.external_booking_id)}</code></span>` : ""}
          ${order?.id ? `<span>账单号 <code>${escapeHtml(String(order.id).slice(0, 12))}</code></span>` : ""}
          <span id="renewal-${jobId}" data-renewal-plan="${planId}">续期 · ${escapeHtml(status.renewal)}</span>
          ${plan.repeat_days > 1 ? `<span>共 ${escapeHtml(plan.repeat_days)} 天，剩余 ${escapeHtml(plan.remaining_days ?? "待核实")}</span>` : ""}
        </div>
      </div>
    </div>
    ${actions.length ? `<div class="xp-row-card-actions"><div class="xp-action-group">${actions.join("")}</div></div>` : ""}
  </article>`;
}

function renderReservationOrder(order) {
  return `<article class="xp-row-card" data-order-row="${escapeHtml(order.id)}">
    <div class="xp-row-card-main">
      <div class="xp-icon-box xp-icon-box--sm xp-icon-box--peach" aria-hidden="true">🍑</div>
      <div class="xp-entity-title-col">
        <div class="xp-badge-flow">
          <span class="xp-row-card-title">图书馆座位自动预约</span>
          ${xpeachBadge(reservationBill(order), order.payment_state === "PAID" ? "success" : "neutral")}
        </div>
        <div class="xp-row-card-meta">
          <span>账单号 <code>${escapeHtml(String(order.id || "").slice(0, 12))}</code></span>
          <span>建单时间（北京时间） ${reservationTime(order.created_at)}</span>
          ${order.paid_at ? `<span>付款时间（北京时间） ${reservationTime(order.paid_at)}</span>` : ""}
        </div>
      </div>
    </div>
  </article>`;
}

export function renderConsoleHtml(ctx = {}) {
  const pricingMicropeach = ctx.pricingMicropeach;
  const pricePeachText = reservationAmount(pricingMicropeach);
  const user = ctx.user || null;
  if (ctx.financeDenied || (user && ctx.activeNav === "orders" && ctx.canViewFinance === false)) {
    return renderUnauthenticatedLandingHtml({ mode: "console", financeDenied: true });
  }
  if (!user) {
    return renderUnauthenticatedLandingHtml({
      mode: ctx.authLandingMode || (ctx.activeNav && ctx.activeNav !== "reservations" ? "console" : "portal"),
      nonAdminBlocked: Boolean(ctx.nonAdminBlocked)
    });
  }

  const roles = Array.isArray(ctx.roles) ? ctx.roles : [];
  const canViewSupport = ctx.canViewSupport === true &&
    (roles.includes("SUPPORT") || roles.includes("SUPPORT_OPERATOR"));
  if (ctx.activeNav === "users" && (!canViewSupport || !ctx.support)) {
    return renderUnauthenticatedLandingHtml({ mode: "console", nonAdminBlocked: true });
  }
  const username = user.username || user.display_name || "XPeach 用户";
  const userInitial = String(username).trim().slice(0, 1).toUpperCase() || "U";
  const isAdmin =
    roles.includes("ADMIN") ||
    roles.includes("OPERATOR") ||
    roles.includes("FINANCE") ||
    roles.includes("PLATFORM_OWNER") ||
    user.role === "admin" ||
    user.role === "owner";
  const userRoleLabel =
    user.role === "owner"
      ? "平台所有者"
      : user.role === "admin"
        ? "站点管理员"
        : roles.includes("PLATFORM_OWNER")
          ? "平台所有者"
          : roles.includes("ADMIN") || roles.includes("OPERATIONS_ADMIN")
            ? "站点管理员"
            : roles.includes("FINANCE_OPERATOR")
              ? "财务运营"
              : roles.includes("SECURITY_AUDITOR")
                ? "安全审计"
                : isAdmin
                  ? "运维成员"
                  : "校园通行证";
  const activeNav = ctx.activeNav || (isAdmin ? "console" : "reservations");
  // 学生工作台也可能带管理员导航，未传财务标记时只按当前财务角色展示后台链接。
  const canViewFinance = ctx.canViewFinance ?? (activeNav !== "reservations" ||
    roles.includes("PLATFORM_OWNER") || roles.includes("FINANCE_OPERATOR"));

  const wallet = ctx.wallet && typeof ctx.wallet === "object" ? ctx.wallet : user.peach_wallet || {};
  const balanceSnapshot = reservationWallet(wallet, user.id);
  const used = wallet.peach_used_formatted || wallet.peachUsedFormatted;
  const usageHint = balanceSnapshot.balance !== null && used ? `累计已用 🍑 ${used} · ` : "";

  const userBindings = Array.isArray(ctx.userBindings) ? [...ctx.userBindings].reverse() : [];
  const activeBinding =
    userBindings.find(
      (b) => !b.revoked_at && (b.status === "DELEGATED_ACTIVE" || b.status === "ACTIVE")
    ) ||
    userBindings.find((b) => !b.revoked_at) ||
    null;
  const bindingExpired = Boolean(activeBinding?.credential_expires_at &&
    Date.parse(activeBinding.credential_expires_at) <= Date.parse(ctx.nowIso || new Date().toISOString()));
  const activeStudentNo = activeBinding
    ? cleanDisplayText(activeBinding.student_no || activeBinding.student_no_masked, "")
    : "";
  const userPlans = Array.isArray(ctx.userPlans) ? ctx.userPlans : [];
  const userJobs = Array.isArray(ctx.userJobs) ? ctx.userJobs : [];
  const userOrders = Array.isArray(ctx.userOrders) ? ctx.userOrders : [];

  const adminStats = ctx.adminStats && typeof ctx.adminStats === "object" ? ctx.adminStats : {};
  const allJobs = Array.isArray(ctx.allJobs) ? ctx.allJobs : [];
  const allEvents = Array.isArray(ctx.allEvents) ? ctx.allEvents : null;
  const allOrders = Array.isArray(ctx.allOrders) ? ctx.allOrders : [];
  const refundRequests = Array.isArray(ctx.refundRequests) ? ctx.refundRequests : [];
  const legacyRefundOps = Array.isArray(ctx.legacyRefundOps) ? ctx.legacyRefundOps : [];
  const viewerUserId = ctx.user?.id || ctx.user?.subject || null;
  const schools = Array.isArray(ctx.schools) ? ctx.schools : [];
  const auditEvents = (Array.isArray(ctx.auditEvents) ? ctx.auditEvents : []).filter(event =>
    canViewFinance || (!["reservation_order", "refund_request", "finance_operation"].includes(event.resource_kind) &&
      !/(?:REFUND|DEBIT|FINANCE|PAYMENT)/i.test(event.action || "")));
  const financeMatrix = canViewFinance && ctx.financeMatrix && typeof ctx.financeMatrix === "object" ? ctx.financeMatrix : null;

  const campusContent = ctx.campusContent || {
    version: 2,
    updated_at: "",
    bulletin: {
      enabled: true,
      title: "河工大社团与竞赛目录",
      content: "汇总校内合作社团招新群与常见学科竞赛信息。",
      tag: "社团与竞赛"
    },
    channels: [],
    clubs: []
  };
  const ccBulletin = campusContent.bulletin || {};
  const ccChannels = Array.isArray(campusContent.channels) ? campusContent.channels : [];
  const ccClubs = Array.isArray(campusContent.clubs) ? campusContent.clubs : [];
  const ccCompetitions = Array.isArray(campusContent.competitions) ? campusContent.competitions : [];

  const accessToken = ctx.accessToken || "";

  const pageHeaderConfig = {
    reservations: {
      title: "图书馆云端抢座",
      subtitle: "在学校开放窗口内选择目标时刻。学校结果、账单和后续任务可分别查看。"
    },
    console: {
      title: "运维总览",
      subtitle: "站点运行指标、学校服务状态与最近审计事件。"
    },
    users: {
      title: "账号支持",
      subtitle: "查看本人学校身份、同步进度和旧帖归属。"
    },
    jobs: {
      title: "预约任务管理",
      subtitle: "全站图书馆占座任务与三段式调度事件监控。"
    },
    orders: {
      title: "账单与退还",
      subtitle: "核对扣款与退还凭据，退还申请由另一名财务人员复核。"
    },
    audit: {
      title: "审计日志",
      subtitle: "安全与操作审计事件检索，敏感字段已在服务端脱敏。"
    },
    schools: {
      title: "学校服务管理",
      subtitle: "图书馆服务熔断开关与运维授权审批。"
    },
    content: {
      title: "校园内容云控",
      subtitle: "社团、竞赛、频道与社区横幅公告的云端下发管理。"
    }
  }[activeNav] || {
    title: "图书馆云端抢座",
    subtitle: "绑定学号后选择区域、座位和预约时刻。"
  };

  function jobStateBadge(state) {
    if (state === "SCHOOL_CONFIRMED" || state === "CONFIRMED") return xpeachBadge("预约已确认", "success");
    if (state === "NOT_DISPATCHED") return xpeachBadge("未派发", "warning");
    if (state === "SCHOOL_REJECTED") return xpeachBadge("学校已拒绝", "danger");
    if (state === "MANUAL_ACTION_REQUIRED") return xpeachBadge("需人工处理，结果待核实", "warning");
    if (state === "DELEGATION_STOPPED_RESULT_UNKNOWN") return xpeachBadge("委托已停，结果待核实", "warning");
    if (state === "DELEGATION_STOPPED" || state === "REVOKED") return xpeachBadge("已停止委托", "neutral");
    if (state === "SKIPPED_FINANCE") return xpeachBadge("余额不足已跳过", "warning");
    if (state === "SKIPPED_AUTH") return xpeachBadge("授权失效已跳过", "warning");
    if (state === "EXECUTING") return xpeachBadge("执行中", "primary");
    if (["ARMED", "READY_TO_FIRE", "QUEUED"].includes(state)) return xpeachBadge("等待执行", "primary");
    if (state === "RESULT_UNKNOWN") return xpeachBadge("结果待核实", "warning");
    if (state === "CANCEL_RESULT_UNKNOWN") return xpeachBadge("退座待核实", "warning");
    if (state === "SCHOOL_CANCELLED") return xpeachBadge("学校已退座", "neutral");
    if (state === "NEEDS_RECONFIRMATION") return xpeachBadge("待重新授权", "warning");
    if (state === "DELEGATION_STOPPED_SCHOOL_CONFIRMED") return xpeachBadge("委托已停，学校仍有预约", "warning");
    if (state === "FAILED") return xpeachBadge("执行失败", "danger");
    if (state === "CANCELLED") return xpeachBadge("已停止委托", "neutral");
    if (state === "EXPIRED") return xpeachBadge("已过期", "warning");
    if (state === "FINAL_CHECK_OK") return xpeachBadge("终检通过", "primary");
    if (state === "PRECHECK_OK") return xpeachBadge("预检通过", "primary");
    return xpeachBadge(state || "ARMED", "primary");
  }

  function renderAdminJobRow(job) {
    const j = job || {};
    const state = cleanDisplayText(j.state, "ARMED");
    const ownerLabel = cleanDisplayText(j.username || j.cloud_user_id, "-");
    const planLabel = cleanDisplayText(j.plan_label || j.plan_id, "-");
    const repDays = Number(j.repeat_days || 1);
    const zone = escapeHtml(j.zoneLabel || "北京时间");
    const searchText =
      `${j.id || ""} ${ownerLabel} ${j.cloud_user_id || ""} ${planLabel} ${j.plan_id || ""} ${j.school_id || ""} ${state} ${j.booking_local_date || ""}`.toLowerCase();
    return `
      <article class="xp-row-card" data-job-row data-job-id="${escapeHtml(j.id)}" data-job-category="${escapeHtml(j.category)}" data-job-state="${escapeHtml(state)}" data-job-search="${escapeHtml(searchText)}">
        <div class="xp-row-card-main">
          <div class="xp-icon-box xp-icon-box--sm" aria-hidden="true">💺</div>
          <div class="xp-entity-title-col">
            <div class="xp-badge-flow">
              <span class="xp-row-card-title">${escapeHtml(ownerLabel)}</span>
              <code class="xp-code-pill">${escapeHtml(planLabel)}</code>
              ${repDays > 1 ? xpeachBadge(`连续 ${repDays} 天`, "primary") : ""}
              ${jobStateBadge(state)}
            </div>
            <div class="xp-row-card-meta">
              <span>预约日期：<strong>${escapeHtml(j.booking_local_date || "-")}</strong></span>
              <span>目标时刻（${zone}）：<code>${escapeHtml(j.target_local_time || "-")}</code></span>
              <span>代次：${escapeHtml(String(j.generation ?? 1))}</span>
              <span>任务：<code>${escapeHtml(String(j.id || "-").slice(0, 12))}</code></span>
              <span>学校：${escapeHtml(j.school_id || "未记录")}</span>
              <span>创建（${zone}）：${escapeHtml(j.created || "未记录")}</span>
              <span>更新（${zone}）：${escapeHtml(j.updated || "未记录")}</span>
              ${j.last_error_code ? `<span>错误：<code>${escapeHtml(j.last_error_code)}</code></span>` : ""}
            </div>
            <details>
              <summary>查看调度、候选座位和学校回执</summary>
              <p>计划编号 ${escapeHtml(j.plan_id || "未关联")} · 任务编号 ${escapeHtml(j.id)}</p>
              <p>学校结果 · ${j.mock ? "模拟环境 · " : ""}${escapeHtml(j.receipt || "暂无匹配回执")}</p>
              <h4>阶段记录（${zone}）</h4>
              ${(j.stages || []).map(e => `<p>${escapeHtml(e.kind)} · 计划 ${escapeHtml(e.due || "未记录")} · 实际 ${escapeHtml(e.actual || "未执行")} · ${escapeHtml(e.status)}${e.diagnostic_code ? " · 诊断 " + escapeHtml(e.diagnostic_code) : ""}</p>`).join("") || "<p>暂无调度记录</p>"}
              <h4>候选座位与执行回读</h4>
              ${(j.attempts || []).map(a => `<p>${escapeHtml(a.area)} ${escapeHtml(a.seat)} · ${escapeHtml(a.at || "未记录")} · ${escapeHtml(a.finished || "无完成记录")} · ${escapeHtml(a.result)} · ${a.verified ? "已回读" : "待回读"}</p>`).join("") || "<p>暂无发出记录</p>"}
              <h4>同计划其他日期</h4>
              ${(j.siblings || []).map(s => `<p>${escapeHtml(s.date)} · ${escapeHtml(s.id)} · ${jobStateBadge(s.state)}</p>`).join("") || "<p>暂无其他日期任务</p>"}
            </details>
          </div>
        </div>
      </article>`;
  }

  function renderScheduleEventRow(ev) {
    const e = ev || {};
    const kindLabel =
      { PRECHECK: "预检 (T-30m)", FINAL_CHECK: "终检 (T-5m)", FIRE: "点火执行 (T)" }[e.kind] ||
      cleanDisplayText(e.kind, "EVENT");
    const status = cleanDisplayText(e.status, "ARMED");
    const statusTone = /FAIL|ERROR/i.test(status)
      ? "danger"
      : status === "DONE" || status === "FIRED" || status === "COMPLETED"
        ? "success"
        : "primary";
    const zone = escapeHtml(e.zoneLabel || "北京时间");
    return `
      <article class="xp-row-card" data-event-row data-event-job="${escapeHtml(e.job_id)}">
        <div class="xp-row-card-main">
          <div class="xp-icon-box xp-icon-box--sm" aria-hidden="true">⏱️</div>
          <div class="xp-entity-title-col">
            <div class="xp-badge-flow">
              <span class="xp-row-card-title">${escapeHtml(kindLabel)}</span>
              ${xpeachBadge(status, statusTone)}
              ${xpeachBadge(`代次 ${e.generation ?? 1}`, "neutral")}
            </div>
            <div class="xp-row-card-meta">
              <span>任务：<code>${escapeHtml(String(e.job_id || "-").slice(0, 12))}</code></span>
              <span>计划时间（${zone}）：<code>${escapeHtml(e.due || "未记录")}</code></span>
              <span>事件记录（${zone}）：${escapeHtml(e.actual || "暂无记录")}</span>
              ${e.diagnostic_code ? `<span>诊断：<code>${escapeHtml(e.diagnostic_code)}</code></span>` : ""}
            </div>
          </div>
        </div>
      </article>`;
  }

  function renderAdminAuditRow(ev) {
    const e = ev || {};
    const timeText = cleanDisplayText((e.created_at || "").replace("T", " ").slice(0, 19), "-");
    const outcome = cleanDisplayText(e.outcome, "SUCCESS");
    const outcomeTone =
      outcome === "DENY" || outcome === "ERROR" || outcome === "FAILED"
        ? "danger"
        : outcome === "SUCCESS" || outcome === "ALLOW"
          ? "success"
          : "warning";
    const searchText =
      `${e.actor_kind || ""} ${e.actor_ref || ""} ${e.action || ""} ${e.resource_kind || ""} ${e.resource_ref || ""} ${outcome}`.toLowerCase();
    return `
      <article class="xp-row-card" data-audit-row data-audit-search="${escapeHtml(searchText)}">
        <div class="xp-row-card-main">
          <div class="xp-icon-box xp-icon-box--sm" aria-hidden="true">🛡️</div>
          <div class="xp-entity-title-col">
            <div class="xp-badge-flow">
              <span class="xp-row-card-title">${escapeHtml(e.action || "AUDIT_EVENT")}</span>
              ${xpeachBadge(outcome, outcomeTone)}
              ${xpeachBadge(e.actor_kind || "SYSTEM", "neutral")}
            </div>
            <div class="xp-row-card-meta">
              <span>👤 操作者：<code>${escapeHtml(e.actor_ref || "-")}</code></span>
              <span>🎯 资源：<code>${escapeHtml(e.resource_kind || "resource")}:${escapeHtml(String(e.resource_ref || "-").slice(0, 24))}</code></span>
              <span>🕒 ${escapeHtml(timeText)}</span>
              ${e.detail ? `<span>详情：<code>${escapeHtml(JSON.stringify(e.detail)).slice(0, 80)}</code></span>` : ""}
            </div>
          </div>
        </div>
      </article>`;
  }

  function renderFinanceMatrixCard() {
    if (!financeMatrix) return "";
    const matrixData =
      financeMatrix.data && typeof financeMatrix.data === "object" ? financeMatrix.data : financeMatrix;
    const scalarEntries = Object.entries(matrixData)
      .filter(([, v]) => ["string", "number", "boolean"].includes(typeof v))
      .slice(0, 10);
    const jsonText = JSON.stringify(financeMatrix, null, 2) || "{}";
    return `
      <section class="xp-card" style="margin-bottom: 18px;">
        <div class="xp-entity-header" style="margin-bottom: 14px;">
          <div class="xp-icon-box xp-icon-box--success" aria-hidden="true">💹</div>
          <div class="xp-entity-title-col">
            <div class="xp-badge-flow" style="justify-content: space-between;">
              <h2 class="xp-entity-title">XPeach 财务大盘对账矩阵</h2>
              ${xpeachBadge("跨站实时同步", "success")}
            </div>
            <p class="xp-entity-summary" style="margin-top: 2px;">来自 XPeach 主站财务矩阵接口的站点级 🍑 结算汇总。</p>
          </div>
        </div>
        ${
          scalarEntries.length > 0
            ? `<div class="xp-well" style="margin-bottom: 12px; display: flex; flex-direction: column; gap: 6px;">
                ${scalarEntries
                  .map(
                    ([k, v]) =>
                      `<div class="xp-meta-row"><span>${escapeHtml(k)}：</span><strong>${escapeHtml(String(v))}</strong></div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
        <details class="xp-well" style="margin: 0;">
          <summary class="text-xs text-muted" style="cursor: pointer;">查看原始矩阵 JSON</summary>
          <pre style="margin: 10px 0 0; white-space: pre-wrap; word-break: break-all; font-size: 12px;"><code>${escapeHtml(
            jsonText.length > 6000 ? `${jsonText.slice(0, 6000)}…` : jsonText
          )}</code></pre>
        </details>
      </section>`;
  }

  function renderSchoolsSection() {
    return `
      <section class="xp-card" style="margin-bottom: 18px;">
        <div class="xp-entity-header" style="margin-bottom: 14px;">
          <div class="xp-icon-box" aria-hidden="true">🏫</div>
          <div class="xp-entity-title-col">
            <h2 class="xp-entity-title">学校图书馆服务状态管理</h2>
            <p class="xp-entity-summary" style="margin-top: 2px;">当学校图书馆系统临时维护时，可在此一键开启/恢复预约保护熔断开关。</p>
          </div>
        </div>
        <div class="xp-row-list">
          ${
            schools.length === 0
              ? xpeachEmptyState({
                  icon: "🏫",
                  title: "暂无接入学校",
                  subtitle: "学校服务集成由部署配置下发。"
                })
              : schools.map((s) => xpeachSchoolControlCard(s)).join("")
          }
        </div>
      </section>`;
  }

  function jobLink(scope, unresolved) {
    const query = new URLSearchParams();
    if (unresolved) query.set("scope", "unresolved");
    if (scope.school) query.set("school", scope.school);
    if (scope.date) query.set("date", scope.date);
    return escapeHtml("/console/jobs" + (query.size ? "?" + query : ""));
  }

  function jobScopeForm(scope, path) {
    return `<form class="xp-search-bar" method="get" action="${path}">
      ${scope.unresolved ? '<input type="hidden" name="scope" value="unresolved">' : ""}
      <label>学校标识 <input name="school" class="input" value="${escapeHtml(scope.school || "")}" placeholder="全部学校"></label>
      <label>预约日期（学校当地） <input name="date" type="date" class="input" value="${escapeHtml(scope.date || "")}"></label>
      <button type="submit" class="xp-pill">筛选预约</button>
      <a href="${path}">重置范围</a>
    </form>`;
  }

  function renderDashboardView() {
    const stats = adminStats;
    const count = value => Number.isInteger(value) ? String(value) : "未取得统计";
    return `
      ${jobScopeForm(stats, "/console")}
      <section class="xp-bento-grid" aria-label="站点运行指标">
        ${xpeachBentoTile({
          label: "已接入 XPeach 用户",
          value: count(stats.users_count),
          hint: Number.isInteger(stats.active_bindings_count)
            ? `${stats.school ? "所选学校" : ""}已绑定学号：${stats.active_bindings_count} 人` : "有效绑定人数未取得统计",
          badge: xpeachBadge("OIDC PKCE", "primary")
        })}
        ${xpeachBentoTile({
          label: stats.school || stats.date ? "筛选范围内预约任务" : "累计占座预约任务",
          value: count(stats.jobs_count),
          hint: "三阶段调度 (T-30m/T-5m/T)",
          badge: xpeachBadge("按任务时间调度", "primary")
        })}
        ${Number.isInteger(stats.review_count)
          ? `<a class="xp-card" href="${jobLink(stats, true)}">需要核实的预约 · ${stats.review_count}</a>`
          : '<p role="status">需要核实的预约 · 未取得统计，请稍后重试</p>'}
        ${canViewFinance ? xpeachBentoTile({
          label: "累计 🍑 结算账单",
          value: count(stats.orders_count),
          hint: "实时上报 XPeach 主站账本",
          badge: xpeachBadge(`${pricePeachText} 🍑/次`, "peach")
        }) : ""}
        ${xpeachBentoTile({
          label: "全站同步快递包裹",
          value: count(stats.parcels_count),
          hint: Number.isInteger(stats.audit_events_count) ? `安全审计记录：${stats.audit_events_count} 条` : "审计记录未取得统计",
          badge: xpeachBadge("KMS 加密", "primary")
        })}
      </section>

      ${renderSchoolsSection()}

      ${canViewSupport ? `<section class="xp-card">
        <h2 class="xp-entity-title">账号支持</h2>
        <a href="/console/users">查看本人授权范围内的记录</a>
      </section>` : ""}

      <section class="xp-card" style="margin-bottom: 18px;">
        <div class="xp-entity-header" style="margin-bottom: 14px;">
          <div class="xp-icon-box" aria-hidden="true">🛡️</div>
          <div class="xp-entity-title-col">
            <div class="xp-badge-flow" style="justify-content: space-between;">
              <h2 class="xp-entity-title">最近安全与操作审计记录</h2>
              <a class="xp-pill xp-pill--compact" href="/console/audit">查看全部 →</a>
            </div>
            <p class="xp-entity-summary" style="margin-top: 2px;">自动记录凭据加密托管、预约执行、社团云控变更${canViewFinance ? "与账单退还" : ""}操作。</p>
          </div>
        </div>
        <div class="xp-row-list">
          ${
            auditEvents.length === 0
              ? xpeachEmptyState({
                  icon: "🛡️",
                  title: "暂无操作记录"
                })
              : auditEvents
                  .slice(0, 10)
                  .map((ev) => xpeachAuditRowCard(ev))
                  .join("")
          }
        </div>
      </section>

      ${renderFinanceMatrixCard()}`;
  }

  function renderJobsView() {
    if (ctx.jobReportUnavailable) return '<p role="status">未取得预约任务和调度事件，请稍后重试</p>';
    return `
      ${jobScopeForm(ctx, "/console/jobs")}
      ${ctx.unresolved ? `<p>只显示需要核实的预约 · <a href="${jobLink(ctx, false)}">查看全部任务</a></p>` : ""}
      <section class="xp-card" id="section-jobs" style="margin-bottom: 18px;">
        <div class="xp-entity-header" style="margin-bottom: 14px;">
          <div class="xp-icon-box" aria-hidden="true">💺</div>
          <div class="xp-entity-title-col">
            <div class="xp-badge-flow" style="justify-content: space-between;">
              <h2 class="xp-entity-title" id="jobs-count" aria-live="polite">预约任务 (${allJobs.length})</h2>
              ${xpeachBadge("三阶段调度", "primary")}
            </div>
            <p class="xp-entity-summary" style="margin-top: 2px;">按状态筛选或搜索任务 ID、用户名与计划标识，监控占座任务执行结果。</p>
          </div>
        </div>
        <div class="xp-search-bar" style="margin-bottom: 12px;">
          <input class="input xp-search-input" id="jobs-search" type="search" placeholder="搜索任务 ID、用户名、计划或日期…" />
          <div class="xp-pill-bar" id="jobs-state-pills">
            <button type="button" class="xp-pill xp-pill--compact xp-pill--active" data-job-state-filter="ALL" id="jobs-all">全部 (${allJobs.length})</button>
            <button type="button" class="xp-pill xp-pill--compact" data-job-state-filter="ACTIVE">进行中</button>
            <button type="button" class="xp-pill xp-pill--compact" data-job-state-filter="CONFIRMED">已成功</button>
            <button type="button" class="xp-pill xp-pill--compact" data-job-state-filter="REVIEW">待核实</button>
            <button type="button" class="xp-pill xp-pill--compact" data-job-state-filter="SCHOOL_CANCELLED">退座已核实</button>
            <button type="button" class="xp-pill xp-pill--compact" data-job-state-filter="SKIPPED">已跳过</button>
            <button type="button" class="xp-pill xp-pill--compact" data-job-state-filter="FAILED">失败</button>
            <button type="button" class="xp-pill xp-pill--compact" data-job-state-filter="CANCELLED">已停止委托</button>
            <button type="button" class="xp-pill xp-pill--compact" data-job-state-filter="EXPIRED">已过期</button>
          </div>
        </div>
        <div class="xp-row-list" id="jobs-admin-list">
          ${
            allJobs.length === 0
              ? xpeachEmptyState({
                  icon: "💺",
                  title: "暂无预约任务",
                  subtitle: "用户在客户端创建占座计划后将在此列出。"
                })
              : allJobs.map((j) => renderAdminJobRow(j)).join("")
          }
        </div>
      </section>

      ${
        allEvents
          ? `<section class="xp-card">
        <div class="xp-entity-header" style="margin-bottom: 14px;">
          <div class="xp-icon-box" aria-hidden="true">⏱️</div>
          <div class="xp-entity-title-col">
            <div class="xp-badge-flow" style="justify-content: space-between;">
              <h2 class="xp-entity-title" id="events-count" aria-live="polite">调度事件 (${allEvents.length})</h2>
              ${xpeachBadge("PRECHECK · FINAL_CHECK · FIRE", "primary")}
            </div>
            <p class="xp-entity-summary" style="margin-top: 2px;">每个占座任务的三段式持久化调度事件与诊断状态。</p>
          </div>
        </div>
        <div class="xp-row-list">
          ${
            allEvents.length === 0
              ? xpeachEmptyState({
                  icon: "⏱️",
                  title: "暂无调度事件",
                  subtitle: "任务创建后会生成预检、终检与执行三条调度事件。"
                })
              : allEvents.map((ev) => renderScheduleEventRow(ev)).join("")
          }
        </div>
      </section>`
          : ""
      }`;
  }

  function renderRefundRequestRow(req) {
    const statusLabel = {
      PENDING_APPROVAL: "待第二管理员审批",
      APPROVED: "已审批 · 待执行",
      EXECUTING: "执行中",
      RESULT_UNKNOWN: "结果待核对",
      REFUNDED: "已退还",
      FAILED: "已失败",
      EXPIRED: "已过期"
    }[req.status] || req.status;
    const peach = reservationAmount(req.amount_micropeach);
    const mine = req.created_by === viewerUserId;
    const parts = [];
    parts.push('<article class="xp-row-card" data-refund-request="' + escapeHtml(req.id) + '">');
    parts.push('<div class="xp-row-card-main"><div class="xp-icon-box xp-icon-box--sm xp-icon-box--peach" aria-hidden="true">🧾</div>');
    parts.push('<div class="xp-entity-title-col"><div class="xp-badge-flow">');
    parts.push('<span class="xp-row-card-title">退还申请 ' + escapeHtml(peach) + ' 🍑</span>');
    parts.push(xpeachBadge(statusLabel, req.status === "REFUNDED" ? "success" : req.status === "FAILED" ? "danger" : "neutral"));
    parts.push('</div><div class="xp-row-card-meta">');
    parts.push('<span>申请号：<code>' + escapeHtml(String(req.id).slice(-8)) + '</code></span>');
    parts.push('<span>账单：<code>' + escapeHtml(String(req.order_id || "").slice(-8)) + '</code></span>');
    parts.push('<span>原因：' + escapeHtml(req.reason || "-") + '</span>');
    parts.push('</div></div></div><div class="xp-row-card-actions">');
    if (req.status === "PENDING_APPROVAL" && !mine) {
      parts.push('<button type="button" class="xp-pill xp-pill--compact" data-approve-refund="' + escapeHtml(req.id) + '">审批（第二人）</button>');
    }
    if (req.status === "PENDING_APPROVAL" && mine) {
      parts.push('<span class="xp-meta-highlight">等待另一管理员审批</span>');
    }
    if (req.status === "APPROVED") {
      parts.push('<button type="button" class="xp-pill xp-pill--compact" data-execute-refund="' + escapeHtml(req.id) + '">执行退还</button>');
    }
    if (req.status === "EXECUTING" || req.status === "RESULT_UNKNOWN") {
      parts.push('<button type="button" class="xp-pill xp-pill--compact" data-execute-refund="' + escapeHtml(req.id) + '">核对/重试</button>');
    }
    parts.push('</div></article>');
    return parts.join("");
  }

  function renderLegacyRefundRow(op) {
    return [
      '<article class="xp-row-card" data-legacy-refund="' + escapeHtml(op.order_id) + '">',
      '<div class="xp-row-card-main"><div class="xp-icon-box xp-icon-box--sm" aria-hidden="true">⚠️</div>',
      '<div class="xp-entity-title-col"><div class="xp-badge-flow">',
      '<span class="xp-row-card-title">账单 <code>' + escapeHtml(String(op.order_id || "").slice(-8)) + '</code></span>',
      xpeachBadge("待人工核对", "neutral"),
      '</div><div class="xp-row-card-meta">',
      '<span>事件键：<code>' + escapeHtml(String(op.event_key || "").slice(-16)) + '</code></span>',
      '<span>状态：' + escapeHtml(op.status) + ' · 尝试 ' + escapeHtml(String(op.attempt_count || 0)) + ' 次</span>',
      '</div></div></div>',
      '<div class="xp-row-card-actions"><button type="button" class="xp-pill xp-pill--compact" data-reconcile-legacy="' + escapeHtml(op.order_id) + '">按原键查单核对</button></div>',
      '</article>'
    ].join("");
  }

  function renderOrdersAdminView() {
    const statement = ctx.statement;
    const totals = statement?.totals;
    const filters = statement ? `
      <form action="/console/orders" method="get" class="xp-action-bar">
        <label>创建月份（北京时间）<input class="input" type="month" name="month" value="${escapeHtml(statement.month)}"></label>
        <label>任务号或订单号<input class="input" name="order" value="${escapeHtml(statement.keyword)}"></label>
        <label><input type="checkbox" name="differences" value="1" ${statement.differences ? "checked" : ""}>只看待核实</label>
        <button class="xp-pill xp-pill--active" type="submit">核对账单</button>
        <a href="/console/orders">清除筛选</a>
      </form>
      ${statement.invalidMonth ? '<p role="alert">月份无效，请重新选择。</p>' : `
        <p>筛选后共 ${allOrders.length + statement.orphans.length} 笔，待核实 ${statement.unresolved} 笔。金额单位为微桃，跨月退还计入原订单月。</p>
        <p>报价合计 ${totals.quoted} · 凭据确认已收 ${totals.received} · 待扣 ${totals.pending} · 欠款 ${totals.due} · 凭据确认已退 ${totals.returned}</p>
        <p>金额缺失或无效的记录不计入合计。上方审批队列与下方外部汇总不随此筛选变化。</p>`}` : "";
    const activeRequests = refundRequests
      .filter((r) => r.status !== "REFUNDED")
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    const pendingReqOrderIds = new Set(
      refundRequests
        .filter((r) => ["PENDING_APPROVAL", "APPROVED", "EXECUTING", "RESULT_UNKNOWN"].includes(r.status))
        .map((r) => r.order_id)
    );
    return `
      <section class="xp-card" style="margin-bottom: 18px;">
        <div class="xp-entity-header" style="margin-bottom: 14px;">
          <div class="xp-icon-box xp-icon-box--peach" aria-hidden="true">🧾</div>
          <div class="xp-entity-title-col">
            <h2 class="xp-entity-title">退还申请（双人审批）(${activeRequests.length})</h2>
            <p class="xp-entity-summary" style="margin-top: 2px;">发起申请后须由另一名财务管理员审批，再执行退还；执行结果真实同步 XPeach 主站。</p>
          </div>
        </div>
        <div class="xp-row-list">
          ${activeRequests.length === 0
            ? xpeachEmptyState({ icon: "🧾", title: "暂无进行中的退还申请" })
            : activeRequests.map(renderRefundRequestRow).join("")}
        </div>
        ${legacyRefundOps.length > 0 ? `
          <div class="xp-entity-title-col" style="margin-top: 14px;">
            <h3 class="xp-entity-title" style="font-size: 15px;">历史遗留退还待人工核对 (${legacyRefundOps.length})</h3>
            <p class="xp-entity-summary" style="margin-top: 2px;">升级前已发起但无双人审批记录的退还，须按原幂等键向 XPeach 主站查单确认后才能继续。</p>
          </div>
          <div class="xp-row-list">${legacyRefundOps.map(renderLegacyRefundRow).join("")}</div>` : ""}
      </section>

      <section class="xp-card" style="margin-bottom: 18px;">
        <div class="xp-entity-header" style="margin-bottom: 14px;">
          <div class="xp-icon-box xp-icon-box--peach" aria-hidden="true">🍑</div>
          <div class="xp-entity-title-col">
            <h2 class="xp-entity-title">全站消费账单对账</h2>
            <p class="xp-entity-summary" style="margin-top: 2px;">按本站订单与流水核对，有差异时请回查钱包记录。</p>
          </div>
        </div>
        <div class="xp-row-list">
          ${filters}
          ${(statement?.orphans || []).map(op => `<p class="xp-well">缺少原订单 · ${escapeHtml(op.id || "编号缺失")} · ${op.kind === "DEBIT" ? "扣款" : "退还"}流水 ${op.amount ?? "金额未知"} 微桃，按流水月列示，不计入合计。</p>`).join("")}
          ${
            statement?.invalidMonth || (!allOrders.length && statement?.orphans.length) ? "" : allOrders.length === 0
              ? xpeachEmptyState({
                  icon: "🍑",
                  title: statement?.month || statement?.keyword || statement?.differences ? "暂无符合条件的消费账单" : "暂无全站 🍑 消费账单记录"
                })
              : allOrders
                  .map((o) =>
                    (statement ? `<div class="xp-well">
                      <p>任务 ${escapeHtml(o.job_id || "未关联")} · 订单 ${escapeHtml(o.id)} · ${escapeHtml(o.period || "日期待核实")}</p>
                      <p>报价 ${Number.isSafeInteger(o.price_micropeach) && o.price_micropeach >= 0 ? o.price_micropeach : "待核实"} 微桃 · 版本 ${escapeHtml(o.price_version || "未记录")} · 已收 ${o.confirmed ? o.price_micropeach : "未确认"} · 已退 ${o.refund_amount_micropeach ?? "未确认"}</p>
                      <p>${escapeHtml(o.problems.join("、") || "本站记录相符")}</p>
                    </div>` : "") + xpeachOrderRowCard(statement && o.problems.length && ["PAID", "REFUNDED"].includes(o.payment_state)
                      ? { ...o, payment_state: "HELD_PENDING_REVIEW" } : o, {
                      isAdmin: true,
                      pendingRefund: pendingReqOrderIds.has(o.id)
                    })
                  )
                  .join("")
          }
        </div>
      </section>

      ${renderFinanceMatrixCard()}`;
  }

  function renderAuditView() {
    return `
      <section class="xp-card" id="section-audit">
        <div class="xp-entity-header" style="margin-bottom: 14px;">
          <div class="xp-icon-box" aria-hidden="true">🛡️</div>
          <div class="xp-entity-title-col">
            <div class="xp-badge-flow" style="justify-content: space-between;">
              <h2 class="xp-entity-title">安全与操作审计日志 (${auditEvents.length})</h2>
              ${xpeachBadge("服务端已脱敏", "success")}
            </div>
            <p class="xp-entity-summary" style="margin-top: 2px;">按操作者、动作、资源或结果关键字检索全站审计事件。</p>
          </div>
        </div>
        <div class="xp-search-bar" style="margin-bottom: 12px;">
          <input class="input xp-search-input" id="audit-search" type="search" placeholder="搜索操作者、动作、资源或结果…" />
        </div>
        <div class="xp-row-list" id="audit-admin-list">
          ${
            auditEvents.length === 0
              ? xpeachEmptyState({
                  icon: "🛡️",
                  title: "暂无审计事件",
                  subtitle: "管理操作与系统事件将自动记录在此。"
                })
              : auditEvents.map((ev) => renderAdminAuditRow(ev)).join("")
          }
        </div>
      </section>`;
  }

  function renderSchoolsView() {
    const schoolOptions =
      schools.length > 0
        ? schools
            .map(
              (s) =>
                `<option value="${escapeHtml(s.school_id || "haut")}">${escapeHtml(s.display_name || s.school_id || "河南工业大学")} (${escapeHtml(s.school_id || "haut")})</option>`
            )
            .join("")
        : `<option value="haut">河南工业大学 (haut)</option>`;
    return `
      ${renderSchoolsSection()}

      <section class="xp-card">
        <div class="xp-entity-header" style="margin-bottom: 14px;">
          <div class="xp-icon-box xp-icon-box--peach" aria-hidden="true">✅</div>
          <div class="xp-entity-title-col">
            <div class="xp-badge-flow" style="justify-content: space-between;">
              <h2 class="xp-entity-title">运维授权审批</h2>
              ${xpeachBadge("双人复核", "peach")}
            </div>
            <p class="xp-entity-summary" style="margin-top: 2px;">提交学校级敏感操作（如恢复熔断、批量变更）的二级授权审批记录。</p>
          </div>
        </div>
        <div class="xp-well" style="padding: 16px;">
          <div class="xp-form-grid-3">
            <div class="field">
              <label class="label" for="aa-school">目标学校</label>
              <select class="input" id="aa-school">${schoolOptions}</select>
            </div>
            <div class="field">
              <label class="label" for="aa-approver">二级审批人标识</label>
              <input class="input" id="aa-approver" type="text" placeholder="如 admin:liwei 或 owner:yellowpeach" />
            </div>
            <div class="field">
              <label class="label" for="aa-evidence">授权凭证引用</label>
              <input class="input" id="aa-evidence" type="text" placeholder="如 ticket-2026-0001 / 审批单链接" />
            </div>
          </div>
          <div class="xp-action-bar">
            <span class="text-xs text-muted">POST /api/v1/admin/schools/{schoolId}/authorization-approval</span>
            <button type="button" class="xp-pill xp-pill--active" id="btn-submit-auth-approval">提交授权审批</button>
          </div>
        </div>
      </section>`;
  }

  function renderContentView() {
    return `
      <section class="xp-card" id="section-campus-content-admin" style="margin-bottom: 18px;">
        <div class="xp-entity-header" style="margin-bottom: 16px;">
          <div class="xp-icon-box" aria-hidden="true">📢</div>
          <div class="xp-entity-title-col">
            <div class="xp-badge-flow" style="justify-content: space-between;">
              <h2 class="xp-entity-title">合作社团与校园频道云控中心 (实时热更新)</h2>
              ${xpeachBadge(`云控 v${campusContent.version || 2} · ${ccClubs.length} 社团 / ${ccChannels.length} 频道`, "success")}
            </div>
            <p class="xp-entity-summary" style="margin-top: 2px;">在后台动态新增、置顶、隐藏或修改合作社团 QQ 群号与校园频道，保存后所有「日在校园」Android 客户端与网页端实时生效。</p>
          </div>
        </div>

        <!-- 1. 顶部社区横幅公告云控 -->
        <div class="xp-well" style="padding: 16px; margin-bottom: 18px;">
          <div class="xp-badge-flow" style="justify-content: space-between; margin-bottom: 10px;">
            <h3 class="xp-entity-title" style="font-size: 15px;">1. 社区顶部横幅公告 (App 与网页端置顶展示)</h3>
            ${xpeachBadge(ccBulletin.enabled !== false ? "当前已启用" : "当前已隐藏", ccBulletin.enabled !== false ? "primary" : "neutral")}
          </div>
          <div class="xp-form-grid-3">
            <div class="field">
              <label class="label" for="cc-bulletin-title">公告标题</label>
              <input class="input" id="cc-bulletin-title" type="text" value="${escapeHtml(ccBulletin.title || "")}" placeholder="例如：河工大合作社团与交流群云端直通车" />
            </div>
            <div class="field">
              <label class="label" for="cc-bulletin-tag">角标标签</label>
              <input class="input" id="cc-bulletin-tag" type="text" value="${escapeHtml(ccBulletin.tag || "云端实时同步")}" />
            </div>
            <div class="field">
              <label class="label" for="cc-bulletin-enabled">展示状态</label>
              <select class="input" id="cc-bulletin-enabled">
                <option value="true" ${ccBulletin.enabled !== false ? "selected" : ""}>启用展示</option>
                <option value="false" ${ccBulletin.enabled === false ? "selected" : ""}>隐藏横幅</option>
              </select>
            </div>
          </div>
          <div class="field" style="margin-top: 10px;">
            <label class="label" for="cc-bulletin-content">公告正文</label>
            <input class="input" id="cc-bulletin-content" type="text" value="${escapeHtml(ccBulletin.content || "")}" placeholder="输入向全校学生展示的引导说明文案" />
          </div>
          <div class="xp-action-bar">
            <span class="text-xs text-muted">保存后将自动递增云控版本号并同步至全端</span>
            <button type="button" class="xp-pill xp-pill--active" id="btn-save-bulletin">保存并下发横幅公告</button>
          </div>
        </div>

        <!-- 2. 合作社团名录云控管理 (5层无遮挡卡片网格 + 编辑表单) -->
        <div class="xp-well" style="padding: 16px; margin-bottom: 18px;">
          <div class="xp-badge-flow" style="justify-content: space-between; margin-bottom: 12px;">
            <h3 class="xp-entity-title" style="font-size: 15px;">2. 合作社团名录云控管理 (${ccClubs.length} 个社团)</h3>
            ${xpeachStatusDot("与 Android 社团卡片 1:1 视觉对齐", "success")}
          </div>
          <div class="xp-card-grid" style="margin-bottom: 16px;">
            ${
              ccClubs.length === 0
                ? xpeachEmptyState({
                    icon: "🤝",
                    title: "暂无学生社团配置",
                    subtitle: "在下方填写社团名称与 QQ 群号即可新增并实时下发。"
                  })
                : ccClubs.map((cl) => xpeachClubCard(cl, { isAdmin: true })).join("")
            }
          </div>
          <div class="xp-form-grid-3">
            <div class="field">
              <label class="label" for="cc-club-id">社团 ID (编辑自动填入，留空自动生成)</label>
              <input class="input" id="cc-club-id" type="text" placeholder="如 club_partner_chiyekong_acg" />
            </div>
            <div class="field">
              <label class="label" for="cc-club-name">社团名称</label>
              <input class="input" id="cc-club-name" type="text" placeholder="如 炽夜空动漫社" />
            </div>
            <div class="field">
              <label class="label" for="cc-club-category">社团分类</label>
              <select class="input" id="cc-club-category">
                <option value="TECH_INNOVATION">科技创新</option>
                <option value="ART_PERFORMANCE">文艺展演</option>
                <option value="ACADEMIC_CULTURE">学术文化</option>
                <option value="SPORTS_FITNESS">体育竞技</option>
                <option value="VOLUNTEER_ORG">志愿与组织</option>
              </select>
            </div>
            <div class="field">
              <label class="label" for="cc-club-qq">纳新/交流 QQ 群号</label>
              <input class="input" id="cc-club-qq" type="text" placeholder="如 314623763" />
            </div>
            <div class="field">
              <label class="label" for="cc-club-unit">挂靠/指导单位</label>
              <input class="input" id="cc-club-unit" type="text" placeholder="如 校团委社团管理部" />
            </div>
            <div class="field">
              <label class="label" for="cc-club-venue">常规活动场地</label>
              <input class="input" id="cc-club-venue" type="text" placeholder="如 大学生活动中心" />
            </div>
            <div class="field">
              <label class="label" for="cc-club-highlights">亮点标签 (逗号分隔)</label>
              <input class="input" id="cc-club-highlights" type="text" placeholder="如 合作社团,动漫文化节,Cosplay/宅舞" />
            </div>
            <div class="field">
              <label class="label" for="cc-club-sort">排序权重 (越小越靠前)</label>
              <input class="input" id="cc-club-sort" type="number" value="10" />
            </div>
          </div>
          <div class="field" style="margin-top: 10px;">
            <label class="label" for="cc-club-summary">社团活动简介</label>
            <input class="input" id="cc-club-summary" type="text" placeholder="简要介绍社团主要活动方向与技术交流内容" />
          </div>
          <div class="xp-action-bar">
            <span class="text-xs text-muted">点击上方社团卡片的「编辑/改群号」可快速回填表单</span>
            <button type="button" class="xp-pill xp-pill--active" id="btn-save-club">新增 / 更新合作社团</button>
          </div>
        </div>

        <!-- 3. 学科竞赛清单与专业发展指南云控管理 -->
        <div class="xp-well" style="padding: 16px; margin-bottom: 18px;">
          <div class="xp-badge-flow" style="justify-content: space-between; margin-bottom: 12px;">
            <h3 class="xp-entity-title" style="font-size: 15px;">3. 学科竞赛清单与专业指南云控管理 (${ccCompetitions.length} 项赛事)</h3>
            ${xpeachBadge("支持按专业赛道与合作社团联动下发", "peach")}
          </div>
          <div class="xp-card-grid" style="margin-bottom: 16px;">
            ${
              ccCompetitions.length === 0
                ? xpeachEmptyState({
                    icon: "🏆",
                    title: "暂无学科竞赛配置",
                    subtitle: "在下方表单填写竞赛名称与官网链接即可新增并实时下发。"
                  })
                : ccCompetitions.map((cp) => xpeachCompetitionCard(cp, { isAdmin: true })).join("")
            }
          </div>
          <div class="xp-form-grid-3">
            <div class="field">
              <label class="label" for="cc-comp-id">竞赛 ID (编辑自动填入，留空自动生成)</label>
              <input class="input" id="cc-comp-id" type="text" placeholder="如 comp_lanqiao" />
            </div>
            <div class="field">
              <label class="label" for="cc-comp-title">竞赛完整名称</label>
              <input class="input" id="cc-comp-title" type="text" placeholder="如 蓝桥杯全国软件和信息技术专业人才大赛" />
            </div>
            <div class="field">
              <label class="label" for="cc-comp-short">竞赛简称</label>
              <input class="input" id="cc-comp-short" type="text" placeholder="如 蓝桥杯" />
            </div>
            <div class="field">
              <label class="label" for="cc-comp-tier">赛事级别徽标</label>
              <input class="input" id="cc-comp-tier" type="text" value="教育部白名单 A 类赛事" />
            </div>
            <div class="field">
              <label class="label" for="cc-comp-category">兴趣发展分类</label>
              <select class="input" id="cc-comp-category">
                <option value="ALGO_PROGRAMMING">算法与程序设计</option>
                <option value="ELECTRONICS_ROBO">电子与机器人硬件</option>
                <option value="MATH_MODELING">数学建模与数据分析</option>
                <option value="INNOVATION_ENTREPRENEURSHIP">创新创业与双创孵化</option>
                <option value="CYBER_SECURITY_AI">网安与人工智能</option>
                <option value="DIGITAL_MEDIA_ART">数媒创意与外语综合</option>
              </select>
            </div>
            <div class="field">
              <label class="label" for="cc-comp-url">官方网站 (HTTPS)</label>
              <input class="input" id="cc-comp-url" type="url" placeholder="https://dasai.lanqiao.cn" />
            </div>
            <div class="field">
              <label class="label" for="cc-comp-majors">适合专业赛道 (逗号分隔枚举)</label>
              <input class="input" id="cc-comp-majors" type="text" placeholder="CS_AI_SOFTWARE,EE_AUTOMATION_IOT,ALL_MAJORS" />
            </div>
            <div class="field">
              <label class="label" for="cc-comp-tags">能力/兴趣标签 (逗号分隔)</label>
              <input class="input" id="cc-comp-tags" type="text" placeholder="算法编程,单片机/EDA,保研加分" />
            </div>
            <div class="field">
              <label class="label" for="cc-comp-window">报名与赛程时间窗</label>
              <input class="input" id="cc-comp-window" type="text" placeholder="每年 10月–12月报名 · 次年 4月省赛" />
            </div>
            <div class="field">
              <label class="label" for="cc-comp-college">校内承办学院</label>
              <input class="input" id="cc-comp-college" type="text" placeholder="信息科学与工程学院" />
            </div>
            <div class="field">
              <label class="label" for="cc-comp-club-name">关联组队合作社团名称</label>
              <input class="input" id="cc-comp-club-name" type="text" placeholder="如 计算机服务社 / 硬件技术联盟" />
            </div>
            <div class="field">
              <label class="label" for="cc-comp-club-qq">关联社团 QQ 群号</label>
              <input class="input" id="cc-comp-club-qq" type="text" placeholder="如 1043885481" />
            </div>
          </div>
          <div class="xp-form-grid-3" style="margin-top: 10px;">
            <div class="field" style="grid-column: span 2;">
              <label class="label" for="cc-comp-roadmap">备赛成长路线</label>
              <input class="input" id="cc-comp-roadmap" type="text" placeholder="从零基础入门到冲奖的学习路径建议" />
            </div>
            <div class="field">
              <label class="label" for="cc-comp-sort">排序权重</label>
              <input class="input" id="cc-comp-sort" type="number" value="20" />
            </div>
          </div>
          <div class="field" style="margin-top: 10px;">
            <label class="label" for="cc-comp-summary">赛事简介与参赛价值</label>
            <input class="input" id="cc-comp-summary" type="text" placeholder="介绍赛事含金量、考察形式与适合人群" />
          </div>
          <div class="xp-action-bar">
            <span class="text-xs text-muted">保存后实时同步下发至全校 Android 客户端与网页端「竞赛指南」</span>
            <button type="button" class="xp-pill xp-pill--active" id="btn-save-comp">新增 / 更新学科竞赛</button>
          </div>
        </div>

        <!-- 4. 校园频道云控管理 -->
        <div class="xp-well" style="padding: 16px;">
          <div class="xp-badge-flow" style="justify-content: space-between; margin-bottom: 12px;">
            <h3 class="xp-entity-title" style="font-size: 15px;">4. 校园频道云控列表 (${ccChannels.length} 个频道 · 当前默认置空)</h3>
            ${xpeachBadge(ccChannels.length === 0 ? "已置空" : `${ccChannels.length} 个启用`, "neutral")}
          </div>
          ${
            ccChannels.length === 0
              ? `<p class="text-xs text-muted" style="margin: 0 0 12px;">当前校园频道处于置空状态（客户端展示空状态提示）。如需后续开放频道，可在下方表单新增。</p>`
              : `<div class="xp-card-grid" style="margin-bottom: 14px;">${ccChannels.map((ch) => xpeachChannelCard(ch, { isAdmin: true })).join("")}</div>`
          }
          <div class="xp-form-grid-3">
            <div class="field">
              <label class="label" for="cc-ch-id">频道 ID (选填)</label>
              <input class="input" id="cc-ch-id" type="text" placeholder="如 ch_official_main" />
            </div>
            <div class="field">
              <label class="label" for="cc-ch-title">频道名称</label>
              <input class="input" id="cc-ch-title" type="text" placeholder="如 工大主频道" />
            </div>
            <div class="field">
              <label class="label" for="cc-ch-tag">分类标签</label>
              <input class="input" id="cc-ch-tag" type="text" placeholder="如 主频道 / 新生 / 学习" />
            </div>
            <div class="field">
              <label class="label" for="cc-ch-url">频道邀请链接</label>
              <input class="input" id="cc-ch-url" type="text" placeholder="https://pd.qq.com/s/..." />
            </div>
            <div class="field">
              <label class="label" for="cc-ch-subtitle">副标题简介</label>
              <input class="input" id="cc-ch-subtitle" type="text" placeholder="版本更新 · 校园消息 · 答疑" />
            </div>
            <div class="field">
              <label class="label" for="cc-ch-sort">排序权重</label>
              <input class="input" id="cc-ch-sort" type="number" value="10" />
            </div>
          </div>
          <div class="xp-action-bar">
            <span class="text-xs text-muted">频道列表为空时，App 自动展示「校园频道暂时置空」卡片</span>
            <button type="button" class="xp-pill" id="btn-save-channel">新增 / 更新校园频道</button>
          </div>
        </div>
      </section>`;
  }

  function renderReservationsView() {
    // 浏览器只需隔离索引和原幂等键，无需保留账号、学号、座位、请求体或登录凭据。
    const bindingVersion = Number(activeBinding?.auth_version || 1);
    const receiptScope = user.id && activeBinding?.id
      ? crypto.createHash("sha256").update(JSON.stringify([
          "web-plan-v1", user.id, activeBinding.school_id || "haut", activeBinding.id, bindingVersion
        ])).digest("hex") : "";
    const sortedJobs = [...userJobs].reverse();
    const sortedOrders = [...userOrders].reverse();
    const plansById = new Map(userPlans.map(plan => [plan.id, plan]));
    const ordersByJob = new Map(userOrders.map(order => [order.job_id, order]));
    return `
      <section class="xp-bento-grid" aria-label="云端抢座状态概览" style="margin-bottom: 18px;">
        ${xpeachBentoTile({
          label: "XPeach 账户余额",
          value: balanceSnapshot.text,
          valueId: "wallet-balance-text",
          hint: `${usageHint}当前报价 ${pricePeachText} 🍑/次`,
          badge: `<button type="button" class="xp-pill xp-pill--compact" id="btn-sync-wallet">同步余额</button>`
        })}
        ${xpeachBentoTile({
          label: "校园学号绑定",
          value: activeStudentNo || "待绑定",
          hint: bindingExpired ? "学校授权已过期，请重新验证学号与密码" : activeStudentNo ? "河南工业大学 · KMS 信封加密托管" : "请在下方第一步完成学号验证",
          badge: bindingExpired ? xpeachBadge("授权已过期", "warning") : activeStudentNo
            ? xpeachBadge("已授权", "success")
            : xpeachBadge("需绑定", "warning")
        })}
        ${xpeachBentoTile({
          label: "启用中的抢座计划",
          value: `${userPlans.filter((p) => p.enabled !== false).length} 项`,
          hint: "支持单日或连续多日预约",
          badge: xpeachBadge("自选时刻", "primary")
        })}
        ${xpeachBentoTile({
          label: "历史预约记录",
          value: `${sortedJobs.length} 条`,
          hint: "结算进度以对应账单为准",
          badge: xpeachBadge("权威回查", "success")
        })}
      </section>

      <section class="xp-card" id="section-reservations" style="margin-bottom: 18px;">
        <div class="xp-entity-header" style="margin-bottom: 16px;">
          <div class="xp-icon-box" aria-hidden="true">📚</div>
          <div class="xp-entity-title-col">
            <div class="xp-badge-flow" style="justify-content: space-between;">
              <h2 class="xp-entity-title">云端定时抢座工作台</h2>
              ${xpeachBadge(`${pricePeachText} 🍑 / 次 · 学校确认后结算`, "peach")}
            </div>
            <p class="xp-entity-summary" style="margin-top: 2px;">按学校当地时间设置预约。云端在目标时刻前 30 分钟初检、前 5 分钟复检，实际发起时间可能有延迟。</p>
          </div>
        </div>

        <div class="xp-split-grid">
          <!-- Step 1: 绑定校园学号 -->
          <div class="xp-well" style="padding: 18px;">
            <div class="xp-badge-flow" style="justify-content: space-between; margin-bottom: 8px;">
              <h3 class="xp-entity-title" style="font-size: 15px;">第一步：绑定校园学号</h3>
              ${
                activeStudentNo
                  ? xpeachBadge(`已绑定 ${activeStudentNo}`, "success")
                  : xpeachBadge("待绑定", "warning")
              }
            </div>
            <p class="text-xs text-muted" style="margin: 0 0 14px;">凭据经 KMS AES-256-GCM 加密保存，仅用于您本人授权的图书馆选座。手机上的记录在联网拉取后更新。</p>
            <div class="stack gap-3">
              <div class="field">
                <label class="label" for="bind-school">所属学校</label>
                <select class="input" id="bind-school">
                  <option value="haut">河南工业大学（莲花街校区图书馆）</option>
                </select>
              </div>
              <div class="field">
                <label class="label" for="bind-student-no">校园学号</label>
                <input class="input" id="bind-student-no" type="text" placeholder="请输入 12 位学号，例如 231040600206" value="${escapeHtml(activeStudentNo)}" />
              </div>
              <div class="field">
                <label class="label" for="bind-secret">统一身份认证 / 图书馆密码</label>
                <input class="input" id="bind-secret" type="password" placeholder="请输入登录密码（实时连接学校验证）" />
              </div>
              <div class="xp-action-group">
                <button type="button" class="btn btn-primary" style="flex:1;" id="btn-save-binding">
                  ${activeStudentNo ? "更新验证学号与密码" : "验证并绑定学号"}
                </button>
                ${
                  activeBinding
                    ? `<button type="button" class="btn btn-secondary" id="btn-revoke-binding" data-binding-id="${escapeHtml(activeBinding.id)}">解绑停用</button>`
                    : ""
                }
              </div>
            </div>
            <div id="binding-list-box" style="margin-top: 12px;" class="text-xs text-muted">
              ${
                activeStudentNo
                  ? `当前生效学号：<strong>${escapeHtml(activeStudentNo)}</strong>（更换学号或解绑会自动终止旧排队委托）`
                  : "尚未绑定校园学号，绑定后会自动拉取图书馆实时自习室与座位。"
              }
            </div>
          </div>

          <!-- Step 2: 选择区域、座位与抢座时间 -->
          <div class="xp-well" style="padding: 18px;">
            <div class="xp-badge-flow" style="justify-content: space-between; margin-bottom: 8px;">
              <h3 class="xp-entity-title" style="font-size: 15px;">第二步：选择自习室与备选座位</h3>
              <span class="xp-badge xp-badge--success" id="live-region-badge" style="display:none;">实时座位数据已连接</span>
            </div>
            <p class="text-xs text-muted" style="margin: 0 0 10px;">点选楼层区域与座位卡片设置首选 + 2 个备选座位（按优先级依次尝试）。</p>
            <p id="seat-query-status" class="text-xs text-muted" role="status" style="display:none;"></p>

            <div class="xp-pill-bar" id="area-pills-bar" style="margin-bottom: 12px;">
              <button type="button" class="area-pill active" data-area-pill="五层中区">五层中区</button>
              <button type="button" class="area-pill" data-area-pill="四层西书库北区">四层西书库北区</button>
              <button type="button" class="area-pill" data-area-pill="三层西书库北区">三层西书库北区</button>
              <button type="button" class="area-pill" data-area-pill="四层东书库南区">四层东书库南区</button>
            </div>

            <div class="stack gap-3">
              <div class="field">
                <label class="label" for="plan-area">1. 目标自习区域</label>
                <select class="input" id="plan-area">
                  <option value="五层中区">五层 · 五层中区</option>
                  <option value="四层西书库北区">四层 · 四层西书库北区</option>
                  <option value="三层西书库北区">三层 · 三层西书库北区</option>
                  <option value="四层东书库南区">四层 · 四层东书库南区</option>
                </select>
              </div>

              <div class="field">
                <div class="xp-badge-flow" style="justify-content: space-between; margin-bottom: 4px;">
                  <label class="label" style="margin: 0;">2. 点选候选座位（蓝色首选，绿色备选）</label>
                  <span class="text-xs text-muted" id="seat-selection-summary">正在加载座位…</span>
                </div>
                <div class="seat-visual-grid" id="seat-visual-grid" style="max-height: 220px; overflow-y: auto;"></div>
              </div>

              <div class="xp-form-grid-3">
                <div class="field">
                  <label class="label" for="plan-seat-1">1号首选座位</label>
                  <select class="input" id="plan-seat-1"></select>
                </div>
                <div class="field">
                  <label class="label" for="plan-seat-2">2号备选座位</label>
                  <select class="input" id="plan-seat-2"></select>
                </div>
                <div class="field">
                  <label class="label" for="plan-seat-3">3号备选座位</label>
                  <select class="input" id="plan-seat-3"></select>
                </div>
              </div>

              <div class="xp-form-grid-3">
                <div class="field">
                  <div class="xp-badge-flow" style="justify-content: space-between; margin-bottom: 4px;">
                    <label class="label" for="plan-date" style="margin: 0;">预约用座日期</label>
                    <span style="display: inline-flex; gap: 4px;">
                      <button type="button" class="xp-pill xp-pill--compact" id="btn-date-tomorrow" style="padding: 1px 8px; font-size: 11px;">明天</button>
                      <button type="button" class="xp-pill xp-pill--compact" id="btn-date-today" style="padding: 1px 8px; font-size: 11px;">今天</button>
                    </span>
                  </div>
                  <input class="input" id="plan-date" type="date" required />
                </div>
                <div class="field">
                  <label class="label" for="plan-time">目标开抢时刻（北京时间）</label>
                  <input class="input" id="plan-time" type="time" step="1" required aria-describedby="plan-window" />
                  <p class="text-xs text-muted" id="plan-window" role="status">正在读取学校开放窗口…</p>
                </div>
                <div class="field">
                  <label class="label" for="plan-repeat-days">连续抢座周期</label>
                  <select class="input" id="plan-repeat-days">
                    <option value="1">单次（仅所选日期）</option>
                    <option value="3">连续 3 天自动抢座</option>
                    <option value="7">连续 7 天自动抢座</option>
                    <option value="14">连续 14 天自动抢座</option>
                    <option value="30">连续 30 天自动抢座</option>
                  </select>
                </div>
              </div>

              <div class="field">
                <label class="label" for="plan-slot">自习用座时段</label>
                <select class="input" id="plan-slot">
                  <option value="07:30-22:00">07:30 - 22:00（全天开馆时段）</option>
                  <option value="08:00-22:00">08:00 - 22:00（全天标准时段）</option>
                  <option value="08:00-12:00">08:00 - 12:00（上午时段）</option>
                  <option value="14:00-18:00">14:00 - 18:00（下午时段）</option>
                  <option value="18:30-22:00">18:30 - 22:00（晚间时段）</option>
                </select>
              </div>

              <p class="text-xs text-muted" id="plan-quote" data-price-micropeach="${pricePeachText === "待核实" ? "" : pricingMicropeach}" data-user-id="${escapeHtml(user.id)}" data-receipt-scope="${receiptScope}" data-binding-version="${bindingVersion}">每次经学校确认的预约按本次报价 ${pricePeachText} 🍑 结算。立即抢座仅限今天开放期间，会尝试提前执行所选计划。同日已有委托时请先核对记录。</p>
              <div id="plan-feedback" role="status" aria-live="polite"></div>
              <button type="button" class="xp-pill" id="btn-check-plan" hidden>只读核实上次建单</button>
              <button type="button" class="xp-pill" id="btn-refresh-plan" hidden>刷新报价与记录</button>
              <div class="xp-action-group">
                <button type="button" class="btn btn-primary" style="flex:1;" id="btn-create-plan">创建定时抢座计划</button>
                <button type="button" class="btn btn-secondary" id="btn-fire-now">立即抢座</button>
              </div>
            </div>
          </div>
        </div>

        <div class="divider"></div>

        <h3 class="xp-section-subtitle">我的云端抢座计划与记录 (${sortedJobs.length})</h3>
        <p class="text-xs text-muted">${devicePullNotice} 手机离线时，记录可能滞后。</p>
        <div class="xp-row-list" id="jobs-tbody">
          ${
            sortedJobs.length === 0
              ? xpeachEmptyState({
                  icon: "💺",
                  title: "暂无云端抢座记录",
                  subtitle: "在上方绑定学号并选择自习室与座位后，填写日期和时刻，点击「创建定时抢座计划」。"
                })
              : sortedJobs.map(job => renderReservationJob(job, plansById.get(job.plan_id) || {}, ordersByJob.get(job.id))).join("")
          }
        </div>
      </section>

      <section class="xp-card" id="section-user-orders" style="margin-bottom: 18px;">
        <div class="xp-entity-header" style="margin-bottom: 14px;">
          <div class="xp-icon-box xp-icon-box--peach" aria-hidden="true">🍑</div>
          <div class="xp-entity-title-col">
            <div class="xp-badge-flow" style="justify-content: space-between;">
              <h2 class="xp-entity-title">🍑 消费与退还明细 (${sortedOrders.length})</h2>
              <a class="xp-pill xp-pill--compact" href="https://sso.xpeach.codes/portal">XPeach 账户账单 →</a>
            </div>
            <p class="xp-entity-summary" style="margin-top: 2px;">每笔金额以该计划创建时确认的报价为准。学校确认座位后才会进入结算。</p>
          </div>
        </div>
        <div class="xp-row-list">
          ${
            sortedOrders.length === 0
              ? xpeachEmptyState({
                  icon: "🍑",
                  title: "暂无 🍑 消费记录",
                  subtitle: "学校确认座位后，请在此查看对应账单的结算进度。"
                })
              : sortedOrders.map(renderReservationOrder).join("")
          }
        </div>
      </section>`;
  }

  const activeMainHtml =
    activeNav === "reservations"
      ? renderReservationsView()
      : activeNav === "users" ? renderAccountSupport(ctx.support)
      : activeNav === "jobs"
        ? renderJobsView()
        : activeNav === "orders"
          ? renderOrdersAdminView()
          : activeNav === "audit"
            ? renderAuditView()
            : activeNav === "schools"
              ? renderSchoolsView()
              : activeNav === "content"
                ? renderContentView()
                : renderDashboardView();

  const htmlDocTitle =
    activeNav === "reservations"
      ? "日在校园 · 图书馆云端抢座"
      : "日在校园 · 运维管理控制台";

  return `${renderHead(htmlDocTitle)}
  <body class="console-body">
    <div class="mobile-topbar">
      <a class="brand" href="/">
        <img src="/static/xpeach-logo.png" alt="XPeach" class="brand-logo brand-logo--sm" width="28" height="28" />
        <span class="brand-title">XPeach · 日在校园</span>
      </a>
      <div class="mobile-topbar-actions">
        <button type="button" class="xp-pill xp-pill--compact" data-ui-style-toggle title="切换液态毛玻璃 / 经典 M3">
          <span data-ui-style-label>✨ 毛玻璃</span>
        </button>
        <button type="button" class="icon-btn theme-toggle" data-theme-toggle aria-label="切换明暗主题">
          <svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="4"></circle>
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"></path>
          </svg>
          <svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
          </svg>
        </button>
      </div>
    </div>

    <div class="console-shell">
      <aside class="sidebar" id="console-sidebar" aria-label="主导航">
        <div class="sidebar-top">
          <a class="brand" href="/">
            <img src="/static/xpeach-logo.png" alt="XPeach" class="brand-logo brand-logo--md" width="34" height="34" />
            <div class="brand-copy">
              <span class="brand-title">XPeach</span>
              <span class="brand-caption">日在校园</span>
            </div>
          </a>
          ${xpeachBadge(isAdmin ? "运维管理" : "云端抢座", "primary")}
        </div>

        <nav class="sidebar-nav">
          <div class="nav-section">
            <div class="nav-section-title">校园服务</div>
            <a class="nav-item ${activeNav === "reservations" ? "active" : ""}" href="/reservations">
              <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
              <span>图书馆云端抢座</span>
            </a>
          </div>

          ${canViewSupport ? `<a class="nav-item ${activeNav === "users" ? "active" : ""}" href="/console/users"><span>账号支持</span></a>` : ""}
          ${
            isAdmin
              ? `<div class="nav-section">
                  <div class="nav-section-title">站点管理</div>
                  <a class="nav-item ${activeNav === "console" ? "active" : ""}" href="/console">
                    <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>
                    <span>运维总览</span>
                  </a>
                  <a class="nav-item ${activeNav === "jobs" ? "active" : ""}" href="/console/jobs">
                    <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/></svg>
                    <span>预约任务</span>
                  </a>
                  ${canViewFinance ? `<a class="nav-item ${activeNav === "orders" ? "active" : ""}" href="/console/orders">
                    <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
                    <span>账单退还</span>
                  </a>` : ""}
                  <a class="nav-item ${activeNav === "audit" ? "active" : ""}" href="/console/audit">
                    <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
                    <span>审计日志</span>
                  </a>
                  <a class="nav-item ${activeNav === "schools" ? "active" : ""}" href="/console/schools">
                    <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10L12 5 2 10l10 5 10-5z"/><path d="M6 12v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5"/></svg>
                    <span>学校服务</span>
                  </a>
                  <a class="nav-item ${activeNav === "content" ? "active" : ""}" href="/console/content">
                    <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49M7.76 16.24a6 6 0 0 1 0-8.49M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14"/></svg>
                    <span>内容云控</span>
                  </a>
                </div>`
              : ""
          }

          <div class="nav-section">
            <div class="nav-section-title">互联站点</div>
            <a class="nav-item" href="https://sso.xpeach.codes/portal">
              <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>
              <span>返回 XPeach 主站</span>
            </a>
            <a class="nav-item" href="https://github.com/yellowpeachxgp/day-in-school/releases/latest" target="_blank" rel="noopener">
              <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              <span>下载 Android 客户端</span>
            </a>
          </div>
        </nav>

        <div class="sidebar-foot">
          <div class="user-card">
            <div class="user-avatar">${escapeHtml(userInitial)}</div>
            <div class="user-meta">
              <div class="user-name">${escapeHtml(username)}</div>
              <div class="user-role">${escapeHtml(userRoleLabel)}</div>
            </div>
            <div class="sidebar-foot-actions">
              <button type="button" class="icon-btn theme-toggle" data-theme-toggle aria-label="切换明暗主题" title="切换明暗主题">
                <svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="4"></circle>
                  <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"></path>
                </svg>
                <svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
                </svg>
              </button>
              <a class="icon-btn user-logout-btn" href="/api/v1/auth/web/logout" title="退出登录" aria-label="退出登录">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
                  <path d="M16 17l5-5-5-5"></path>
                  <path d="M21 12H9"></path>
                </svg>
              </a>
            </div>
          </div>
        </div>
      </aside>

      <main class="console-main">
        <header class="page-head">
          <div>
            <h1 class="page-title">${escapeHtml(pageHeaderConfig.title)}</h1>
            <p class="page-subtitle">${escapeHtml(pageHeaderConfig.subtitle)}</p>
          </div>
          <div class="xp-action-group">
            ${
              isAdmin && activeNav === "reservations"
                ? `<a class="xp-pill xp-pill--compact" href="/console">🛠️ 运维控制台</a>`
                : isAdmin
                  ? `<a class="xp-pill xp-pill--active xp-pill--compact" href="/reservations">💺 云端抢座</a>`
                  : ""
            }
            <button type="button" class="xp-pill xp-pill--compact" data-ui-style-toggle title="切换液态毛玻璃 / 经典 M3 视觉语言">
              <span data-ui-style-label>✨ 液态毛玻璃</span>
            </button>
            <a class="xp-pill xp-pill--compact" href="https://sso.xpeach.codes/portal">XPeach 主站 ↗</a>
          </div>
        </header>

        <div id="toast-banner" class="alert alert-success" style="display:none;margin-bottom:16px;"></div>

        ${activeMainHtml}
      </main>
    </div>

    <nav class="mobile-glass-dock" aria-label="快捷导航">
      <a class="mobile-dock-item ${activeNav === "reservations" ? "active" : ""}" href="/reservations">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
        <span>抢座</span>
      </a>
      ${canViewSupport ? `<a class="mobile-dock-item ${activeNav === "users" ? "active" : ""}" href="/console/users"><span>支持</span></a>` : ""}
      ${
        isAdmin
          ? `<a class="mobile-dock-item ${activeNav === "console" ? "active" : ""}" href="/console">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>
              <span>总览</span>
            </a>
            <a class="mobile-dock-item ${activeNav === "jobs" ? "active" : ""}" href="/console/jobs">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/></svg>
              <span>任务</span>
            </a>
            ${canViewFinance ? `<a class="mobile-dock-item ${activeNav === "orders" ? "active" : ""}" href="/console/orders">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
              <span>账单</span>
            </a>` : ""}
            <a class="mobile-dock-item ${activeNav === "schools" ? "active" : ""}" href="/console/schools">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10L12 5 2 10l10 5 10-5z"/><path d="M6 12v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5"/></svg>
              <span>学校</span>
            </a>`
          : `<a class="mobile-dock-item" href="https://sso.xpeach.codes/portal">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
              <span>账户</span>
            </a>
            <a class="mobile-dock-item" href="https://github.com/yellowpeachxgp/day-in-school/releases/latest" target="_blank" rel="noopener">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              <span>客户端</span>
            </a>`
      }
    </nav>

    <script src="/static/app.js?v=${CONSOLE_UI_VERSION}" defer></script>
    <script>
      (function () {
        var SERVER_TOKEN = ${JSON.stringify(accessToken).replace(/</g, "\\u003c")};
        function escHtml(v) {
          return String(v == null ? "" : v)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
        }

        // Liquid Glass / Flutter M3 UI style switcher
        function syncAllStyleLabels() {
          var cur = document.documentElement.getAttribute("data-ui-style") || "liquid-glass";
          document.querySelectorAll("[data-ui-style-label]").forEach(function (el) {
            el.textContent = cur === "liquid-glass" ? "✨ 液态毛玻璃" : "🎨 经典 M3";
          });
        }
        syncAllStyleLabels();
        document.querySelectorAll("[data-ui-style-toggle]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var cur = document.documentElement.getAttribute("data-ui-style") || "liquid-glass";
            var next = cur === "liquid-glass" ? "flutter-m3" : "liquid-glass";
            document.documentElement.setAttribute("data-ui-style", next);
            try { localStorage.setItem("xpeach-ui-style", next); } catch (e) {}
            syncAllStyleLabels();
          });
        });

        function showToast(msg, isError) {
          var el = document.getElementById("toast-banner");
          if (!el) return;
          el.className = isError ? "alert alert-danger" : "alert alert-success";
          el.textContent = msg;
          el.style.display = "block";
          setTimeout(function () { el.style.display = "none"; }, 4500);
        }

        function apiFetch(url, options) {
          options = options || {};
          options.headers = options.headers || {};
          if (SERVER_TOKEN) {
            options.headers["Authorization"] = "Bearer " + SERVER_TOKEN;
          }
          options.headers["Content-Type"] = "application/json";
          return fetch(url, options).then(function (r) {
            return r.json().then(function (d) {
              if (!r.ok || (d && d.ok === false)) {
                var e = new Error((d && d.error && d.error.message) || "操作失败，请稍后重试");
                e.status = r.status;
                e.code = d && ((d.error && d.error.code) || d.code);
                e.details = d && d.error && (d.error.detail || d.error.details);
                throw e;
              }
              return d;
            });
          });
        }

        // Clean up ?web_ticket query param if present
        if (window.location.search.indexOf("web_ticket=") !== -1) {
          window.history.replaceState({}, document.title, window.location.pathname || "/");
        }

        function initDisConsoleStage() {
        // Copy QQ Group on admin club / competition cards
        document.querySelectorAll("[data-copy-qq]").forEach(function (btn) {
          if (btn.dataset.disBound) return;
          btn.dataset.disBound = "1";
          btn.addEventListener("click", function () {
            var qq = btn.getAttribute("data-copy-qq") || "";
            var name = btn.getAttribute("data-copy-club-name") || "合作社团";
            if (navigator.clipboard && qq) {
              navigator.clipboard.writeText(qq).catch(function () {});
            }
            showToast("已复制「" + name + "」官方 QQ 群号：" + qq);
          });
        });

        // Admin: toggle school kill-switch
        document.querySelectorAll("[data-toggle-kill]").forEach(function (btn) {
          if (btn.dataset.disBound) return;
          btn.dataset.disBound = "1";
          btn.addEventListener("click", function () {
            var schoolId = btn.getAttribute("data-toggle-kill");
            var currentKill = btn.getAttribute("data-current-kill") === "true";
            apiFetch("/api/v1/admin/schools/" + encodeURIComponent(schoolId) + "/kill-switch", {
              method: "POST",
              body: JSON.stringify({ kill_switch: !currentKill })
            })
              .then(function () {
                showToast(!currentKill ? "已暂停该校预约服务" : "已恢复该校预约服务");
                setTimeout(function () { window.location.reload(); }, 500);
              })
              .catch(function (err) {
                showToast(err.message, true);
              });
          });
        });

        // Admin: dual-person refund workflow — this admin only CREATES the
        // request; a SECOND finance admin must approve, then execute. The UI
        // never claims money has moved until the order shows REFUNDED.
        document.querySelectorAll("[data-refund-order]").forEach(function (btn) {
          if (btn.dataset.disBound) return;
          btn.dataset.disBound = "1";
          btn.addEventListener("click", function () {
            var orderId = btn.getAttribute("data-refund-order");
            var reason = window.prompt(
              "创建退还申请（将由第二名管理员审批后执行）。退还原因：",
              "管理员在站点后台申请退还 🍑"
            );
            if (!reason || !reason.trim()) {
              return;
            }
            btn.disabled = true;
            btn.textContent = "提交中…";
            apiFetch("/api/v1/admin/orders/" + encodeURIComponent(orderId) + "/quick-refund", {
              method: "POST",
              body: JSON.stringify({ reason: reason.trim() })
            })
              .then(function (res) {
                var reqId = (res && res.data && res.data.refund_request && res.data.refund_request.id) || "";
                showToast("退还申请已创建（" + reqId.slice(-8) + "），待第二管理员审批后执行，尚未实际退款。");
                setTimeout(function () { window.location.reload(); }, 800);
              })
              .catch(function (err) {
                btn.disabled = false;
                btn.textContent = "申请退还";
                showToast(err.message, true);
              });
          });
        });

        // Second-admin approval of a pending refund request.
        document.querySelectorAll("[data-approve-refund]").forEach(function (btn) {
          if (btn.dataset.disBound) return;
          btn.dataset.disBound = "1";
          btn.addEventListener("click", function () {
            var reqId = btn.getAttribute("data-approve-refund");
            if (!window.confirm("以当前管理员身份审批该退还申请？")) return;
            btn.disabled = true;
            apiFetch("/api/v1/admin/refund-requests/" + encodeURIComponent(reqId) + "/approve", {
              method: "POST",
              body: JSON.stringify({})
            })
              .then(function () {
                showToast("已审批，等待执行退还。");
                setTimeout(function () { window.location.reload(); }, 600);
              })
              .catch(function (err) {
                btn.disabled = false;
                showToast(err.message, true);
              });
          });
        });

        // Execute an approved request / reconcile an in-flight one.
        document.querySelectorAll("[data-execute-refund]").forEach(function (btn) {
          if (btn.dataset.disBound) return;
          btn.dataset.disBound = "1";
          btn.addEventListener("click", function () {
            var reqId = btn.getAttribute("data-execute-refund");
            if (!window.confirm("按原幂等键执行/核对该退还？")) return;
            btn.disabled = true;
            apiFetch("/api/v1/admin/refund-requests/" + encodeURIComponent(reqId) + "/execute", {
              method: "POST",
              body: JSON.stringify({})
            })
              .then(function (res) {
                var st = (res && res.data && res.data.refund_request && res.data.refund_request.status) || "";
                showToast(st === "REFUNDED" ? "退还已到账，账单已同步。" : "已提交核对，当前状态：" + (st || "执行中"));
                setTimeout(function () { window.location.reload(); }, 800);
              })
              .catch(function (err) {
                btn.disabled = false;
                showToast(err.message, true);
              });
          });
        });

        // Legacy (pre-dual-approval) refund reconcile by original event key.
        document.querySelectorAll("[data-reconcile-legacy]").forEach(function (btn) {
          if (btn.dataset.disBound) return;
          btn.dataset.disBound = "1";
          btn.addEventListener("click", function () {
            var orderId = btn.getAttribute("data-reconcile-legacy");
            if (!window.confirm("按原事件键向上游查单核对此笔历史退还？")) return;
            btn.disabled = true;
            apiFetch("/api/v1/admin/orders/" + encodeURIComponent(orderId) + "/refund-reconcile", {
              method: "POST",
              body: JSON.stringify({})
            })
              .then(function (res) {
                var rec = (res && res.data && res.data.reconciled) || "UNKNOWN";
                showToast(
                  rec === "SUCCEEDED"
                    ? "上游确认已退还，账单状态已同步。"
                    : rec === "NEVER_RECEIVED"
                      ? "上游确认未收到该操作，可创建新的双人退还申请。"
                      : "查单无法确认结果，保持人工核对队列。"
                );
                setTimeout(function () { window.location.reload(); }, 800);
              })
              .catch(function (err) {
                btn.disabled = false;
                showToast(err.message, true);
              });
          });
        });

        // Admin: jobs table state pills + text search
        var jobsSearchInput = document.getElementById("jobs-search");
        var activeJobStateFilter = "ALL";
        function filterAdminJobs() {
          var q = jobsSearchInput ? jobsSearchInput.value.trim().toLowerCase() : "";
          var visible = new Set();
          var matching = 0;
          document.querySelectorAll("[data-job-row]").forEach(function (row) {
            var category = row.getAttribute("data-job-category");
            var text = row.getAttribute("data-job-search") || "";
            var matches = !q || text.includes(q);
            if (matches) matching++;
            var show = matches && (activeJobStateFilter === "ALL" || activeJobStateFilter === category);
            row.style.display = show ? "" : "none";
            if (show) visible.add(row.getAttribute("data-job-id"));
          });
          var eventCount = 0;
          document.querySelectorAll("[data-event-row]").forEach(function (row) {
            var show = visible.has(row.getAttribute("data-event-job"));
            row.style.display = show ? "" : "none";
            if (show) eventCount++;
          });
          var jobsCount = document.getElementById("jobs-count");
          var allCount = document.getElementById("jobs-all");
          if (allCount) allCount.textContent = "全部 (" + matching + ")";
          var eventsCount = document.getElementById("events-count");
          if (jobsCount) jobsCount.textContent = "预约任务 (" + visible.size + ")" + (visible.size ? "" : " · 暂无匹配任务");
          if (eventsCount) eventsCount.textContent = "调度事件 (" + eventCount + ")" + (eventCount ? "" : " · 暂无匹配事件");
        }
        if (jobsSearchInput) {
          jobsSearchInput.addEventListener("input", filterAdminJobs);
        }
        document.querySelectorAll("[data-job-state-filter]").forEach(function (pill) {
          pill.addEventListener("click", function () {
            activeJobStateFilter = pill.getAttribute("data-job-state-filter") || "ALL";
            document.querySelectorAll("[data-job-state-filter]").forEach(function (p) {
              p.classList.toggle("xp-pill--active", p === pill);
            });
            filterAdminJobs();
          });
        });

        // Admin: audit table text search
        var auditSearchInput = document.getElementById("audit-search");
        function filterAuditRows() {
          var q = auditSearchInput ? auditSearchInput.value.trim().toLowerCase() : "";
          document.querySelectorAll("[data-audit-row]").forEach(function (row) {
            var haystack = row.getAttribute("data-audit-search") || "";
            row.style.display = !q || haystack.indexOf(q) !== -1 ? "" : "none";
          });
        }
        if (auditSearchInput) {
          auditSearchInput.addEventListener("input", filterAuditRows);
        }

        // Admin: school authorization-approval submission
        var btnAuthApproval = document.getElementById("btn-submit-auth-approval");
        if (btnAuthApproval) {
          btnAuthApproval.addEventListener("click", function () {
            var schoolEl = document.getElementById("aa-school");
            var schoolId = ((schoolEl && schoolEl.value) || "haut").trim();
            var approver = (document.getElementById("aa-approver").value || "").trim();
            var evidence = (document.getElementById("aa-evidence").value || "").trim();
            if (!approver || !evidence) {
              showToast("请填写二级审批人标识与授权凭证引用", true);
              return;
            }
            btnAuthApproval.disabled = true;
            apiFetch(
              "/api/v1/admin/schools/" + encodeURIComponent(schoolId) + "/authorization-approval",
              {
                method: "POST",
                body: JSON.stringify({
                  secondary_approver_ref: approver,
                  authorization_evidence_ref: evidence
                })
              }
            )
              .then(function () {
                showToast("授权审批已提交并记录审计！");
                setTimeout(function () { window.location.reload(); }, 600);
              })
              .catch(function (err) {
                btnAuthApproval.disabled = false;
                showToast(err.message, true);
              });
          });
        }

        // Admin: Cloud-Controlled Campus Channels & Student Clubs
        var btnSaveBulletin = document.getElementById("btn-save-bulletin");
        if (btnSaveBulletin) {
          btnSaveBulletin.addEventListener("click", function () {
            btnSaveBulletin.disabled = true;
            apiFetch("/api/v1/admin/campus-content", {
              method: "PUT",
              body: JSON.stringify({
                school_id: "haut",
                bulletin: {
                  title: (document.getElementById("cc-bulletin-title").value || "").trim(),
                  tag: (document.getElementById("cc-bulletin-tag").value || "云端实时同步").trim(),
                  content: (document.getElementById("cc-bulletin-content").value || "").trim(),
                  enabled: document.getElementById("cc-bulletin-enabled").value !== "false"
                }
              })
            })
              .then(function () {
                showToast("社区横幅公告已更新并实时下发至全校客户端！");
                setTimeout(function () { window.location.reload(); }, 500);
              })
              .catch(function (err) {
                btnSaveBulletin.disabled = false;
                showToast(err.message, true);
              });
          });
        }

        var btnSaveChannel = document.getElementById("btn-save-channel");
        if (btnSaveChannel) {
          btnSaveChannel.addEventListener("click", function () {
            var title = (document.getElementById("cc-ch-title").value || "").trim();
            if (!title) {
              showToast("请填写校园频道名称", true);
              return;
            }
            btnSaveChannel.disabled = true;
            apiFetch("/api/v1/admin/campus-content/channels", {
              method: "POST",
              body: JSON.stringify({
                school_id: "haut",
                id: (document.getElementById("cc-ch-id").value || "").trim() || undefined,
                title: title,
                tag_label: (document.getElementById("cc-ch-tag").value || "频道").trim(),
                invite_url: (document.getElementById("cc-ch-url").value || "").trim(),
                subtitle: (document.getElementById("cc-ch-subtitle").value || "").trim(),
                sort_order: Number(document.getElementById("cc-ch-sort").value || 50)
              })
            })
              .then(function () {
                showToast("校园频道已保存并下发！");
                setTimeout(function () { window.location.reload(); }, 500);
              })
              .catch(function (err) {
                btnSaveChannel.disabled = false;
                showToast(err.message, true);
              });
          });
        }

        document.querySelectorAll("[data-edit-channel]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            try {
              var ch = JSON.parse(btn.getAttribute("data-edit-channel"));
              document.getElementById("cc-ch-id").value = ch.id || "";
              document.getElementById("cc-ch-title").value = ch.title || "";
              document.getElementById("cc-ch-tag").value = ch.tag_label || "";
              document.getElementById("cc-ch-url").value = ch.invite_url || "";
              document.getElementById("cc-ch-subtitle").value = ch.subtitle || "";
              document.getElementById("cc-ch-sort").value = ch.sort_order || 10;
              document.getElementById("cc-ch-title").focus();
            } catch (e) {}
          });
        });

        document.querySelectorAll("[data-toggle-pin-channel]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var ch = JSON.parse(btn.getAttribute("data-toggle-pin-channel"));
            apiFetch("/api/v1/admin/campus-content/channels", {
              method: "POST",
              body: JSON.stringify({ id: ch.id, title: ch.title, pinned: !ch.pinned })
            }).then(function () {
              showToast(!ch.pinned ? "已置顶频道" : "已取消置顶");
              setTimeout(function () { window.location.reload(); }, 400);
            });
          });
        });

        document.querySelectorAll("[data-toggle-enable-channel]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var ch = JSON.parse(btn.getAttribute("data-toggle-enable-channel"));
            var nextEnabled = ch.enabled === false;
            apiFetch("/api/v1/admin/campus-content/channels", {
              method: "POST",
              body: JSON.stringify({ id: ch.id, title: ch.title, enabled: nextEnabled })
            }).then(function () {
              showToast(nextEnabled ? "已启用频道" : "已隐藏频道");
              setTimeout(function () { window.location.reload(); }, 400);
            });
          });
        });

        document.querySelectorAll("[data-delete-channel]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var id = btn.getAttribute("data-delete-channel");
            apiFetch("/api/v1/admin/campus-content/channels/" + encodeURIComponent(id), {
              method: "DELETE"
            }).then(function () {
              showToast("频道已删除");
              setTimeout(function () { window.location.reload(); }, 400);
            });
          });
        });

        var btnSaveClub = document.getElementById("btn-save-club");
        if (btnSaveClub) {
          btnSaveClub.addEventListener("click", function () {
            var name = (document.getElementById("cc-club-name").value || "").trim();
            if (!name) {
              showToast("请填写学生社团名称", true);
              return;
            }
            btnSaveClub.disabled = true;
            apiFetch("/api/v1/admin/campus-content/clubs", {
              method: "POST",
              body: JSON.stringify({
                school_id: "haut",
                id: (document.getElementById("cc-club-id").value || "").trim() || undefined,
                name: name,
                category: document.getElementById("cc-club-category").value || "TECH_INNOVATION",
                qq_group_number: (document.getElementById("cc-club-qq").value || "").trim(),
                affiliated_unit: (document.getElementById("cc-club-unit").value || "").trim(),
                activity_venue: (document.getElementById("cc-club-venue").value || "").trim(),
                highlights: (document.getElementById("cc-club-highlights").value || "").trim(),
                summary: (document.getElementById("cc-club-summary").value || "").trim(),
                sort_order: Number(document.getElementById("cc-club-sort").value || 50)
              })
            })
              .then(function () {
                showToast("合作社团信息已保存并实时下发！");
                setTimeout(function () { window.location.reload(); }, 500);
              })
              .catch(function (err) {
                btnSaveClub.disabled = false;
                showToast(err.message, true);
              });
          });
        }

        document.querySelectorAll("[data-edit-club]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            try {
              var cl = JSON.parse(btn.getAttribute("data-edit-club"));
              document.getElementById("cc-club-id").value = cl.id || "";
              document.getElementById("cc-club-name").value = cl.name || "";
              document.getElementById("cc-club-category").value = cl.category || "TECH_INNOVATION";
              document.getElementById("cc-club-qq").value = cl.qq_group_number || "";
              document.getElementById("cc-club-unit").value = cl.affiliated_unit || "";
              document.getElementById("cc-club-venue").value = cl.activity_venue || "";
              document.getElementById("cc-club-highlights").value = (cl.highlights || []).join(",");
              document.getElementById("cc-club-summary").value = cl.summary || "";
              document.getElementById("cc-club-sort").value = cl.sort_order || 50;
              document.getElementById("cc-club-name").focus();
            } catch (e) {}
          });
        });

        document.querySelectorAll("[data-toggle-pin-club]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var cl = JSON.parse(btn.getAttribute("data-toggle-pin-club"));
            apiFetch("/api/v1/admin/campus-content/clubs", {
              method: "POST",
              body: JSON.stringify({ id: cl.id, name: cl.name, pinned: !cl.pinned })
            }).then(function () {
              showToast(!cl.pinned ? "已置顶社团" : "已取消置顶");
              setTimeout(function () { window.location.reload(); }, 400);
            });
          });
        });

        document.querySelectorAll("[data-toggle-enable-club]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var cl = JSON.parse(btn.getAttribute("data-toggle-enable-club"));
            var nextEnabled = cl.enabled === false;
            apiFetch("/api/v1/admin/campus-content/clubs", {
              method: "POST",
              body: JSON.stringify({ id: cl.id, name: cl.name, enabled: nextEnabled })
            }).then(function () {
              showToast(nextEnabled ? "已启用社团展示" : "已隐藏社团");
              setTimeout(function () { window.location.reload(); }, 400);
            });
          });
        });

        document.querySelectorAll("[data-delete-club]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var id = btn.getAttribute("data-delete-club");
            apiFetch("/api/v1/admin/campus-content/clubs/" + encodeURIComponent(id), {
              method: "DELETE"
            }).then(function () {
              showToast("社团已删除");
              setTimeout(function () { window.location.reload(); }, 400);
            });
          });
        });

        var btnSaveComp = document.getElementById("btn-save-comp");
        if (btnSaveComp) {
          btnSaveComp.addEventListener("click", function () {
            var title = (document.getElementById("cc-comp-title").value || "").trim();
            if (!title) {
              showToast("请填写学科竞赛名称", true);
              return;
            }
            btnSaveComp.disabled = true;
            apiFetch("/api/v1/admin/campus-content/competitions", {
              method: "POST",
              body: JSON.stringify({
                school_id: "haut",
                id: (document.getElementById("cc-comp-id").value || "").trim() || undefined,
                title: title,
                short_title: (document.getElementById("cc-comp-short").value || title).trim(),
                tier_badge: (document.getElementById("cc-comp-tier").value || "教育部白名单 A 类赛事").trim(),
                category: document.getElementById("cc-comp-category").value || "INNOVATION_ENTREPRENEURSHIP",
                official_website_url: (document.getElementById("cc-comp-url").value || "").trim(),
                recommended_major_tracks: (document.getElementById("cc-comp-majors").value || "ALL_MAJORS").trim(),
                interest_tags: (document.getElementById("cc-comp-tags").value || "").trim(),
                registration_window: (document.getElementById("cc-comp-window").value || "").trim(),
                haut_host_college: (document.getElementById("cc-comp-college").value || "").trim(),
                partner_club_name: (document.getElementById("cc-comp-club-name").value || "").trim(),
                partner_club_qq: (document.getElementById("cc-comp-club-qq").value || "").trim(),
                skill_roadmap: (document.getElementById("cc-comp-roadmap").value || "").trim(),
                summary: (document.getElementById("cc-comp-summary").value || "").trim(),
                sort_order: Number(document.getElementById("cc-comp-sort").value || 20)
              })
            })
              .then(function () {
                showToast("学科竞赛信息已保存并实时下发！");
                setTimeout(function () { window.location.reload(); }, 500);
              })
              .catch(function (err) {
                btnSaveComp.disabled = false;
                showToast(err.message, true);
              });
          });
        }

        document.querySelectorAll("[data-edit-comp]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            try {
              var cp = JSON.parse(btn.getAttribute("data-edit-comp"));
              document.getElementById("cc-comp-id").value = cp.id || "";
              document.getElementById("cc-comp-title").value = cp.title || "";
              document.getElementById("cc-comp-short").value = cp.short_title || "";
              document.getElementById("cc-comp-tier").value = cp.tier_badge || "教育部白名单 A 类赛事";
              document.getElementById("cc-comp-category").value = cp.category || "INNOVATION_ENTREPRENEURSHIP";
              document.getElementById("cc-comp-url").value = cp.official_website_url || "";
              document.getElementById("cc-comp-majors").value = (cp.recommended_major_tracks || []).join(",");
              document.getElementById("cc-comp-tags").value = (cp.interest_tags || []).join(",");
              document.getElementById("cc-comp-window").value = cp.registration_window || "";
              document.getElementById("cc-comp-college").value = cp.haut_host_college || "";
              document.getElementById("cc-comp-club-name").value = cp.partner_club_name || "";
              document.getElementById("cc-comp-club-qq").value = cp.partner_club_qq || "";
              document.getElementById("cc-comp-roadmap").value = cp.skill_roadmap || "";
              document.getElementById("cc-comp-summary").value = cp.summary || "";
              document.getElementById("cc-comp-sort").value = cp.sort_order || 20;
              document.getElementById("cc-comp-title").focus();
            } catch (e) {}
          });
        });

        document.querySelectorAll("[data-toggle-pin-comp]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var cp = JSON.parse(btn.getAttribute("data-toggle-pin-comp"));
            apiFetch("/api/v1/admin/campus-content/competitions", {
              method: "POST",
              body: JSON.stringify({ id: cp.id, title: cp.title, pinned: !cp.pinned })
            }).then(function () {
              showToast(!cp.pinned ? "已置顶竞赛" : "已取消置顶");
              setTimeout(function () { window.location.reload(); }, 400);
            });
          });
        });

        document.querySelectorAll("[data-toggle-enable-comp]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var cp = JSON.parse(btn.getAttribute("data-toggle-enable-comp"));
            var nextEnabled = cp.enabled === false;
            apiFetch("/api/v1/admin/campus-content/competitions", {
              method: "POST",
              body: JSON.stringify({ id: cp.id, title: cp.title, enabled: nextEnabled })
            }).then(function () {
              showToast(nextEnabled ? "已启用竞赛展示" : "已隐藏竞赛");
              setTimeout(function () { window.location.reload(); }, 400);
            });
          });
        });

        document.querySelectorAll("[data-delete-comp]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var id = btn.getAttribute("data-delete-comp");
            apiFetch("/api/v1/admin/campus-content/competitions/" + encodeURIComponent(id), {
              method: "DELETE"
            }).then(function () {
              showToast("竞赛已删除");
              setTimeout(function () { window.location.reload(); }, 400);
            });
          });
        });

        // =========================================================================
        // 用户预约工作台（/reservations 和 /）
        // =========================================================================
        var dateInput = document.getElementById("plan-date");
        var reservationBusy = false;
        function shanghaiDateStrings() {
          var shNow = new Date(Date.now() + 8 * 3600000);
          return {
            todayStr: shNow.toISOString().slice(0, 10),
            tomorrowStr: new Date(shNow.getTime() + 86400000).toISOString().slice(0, 10),
            time: shNow.toISOString().slice(11, 19)
          };
        }
        if (dateInput) dateInput.min = shanghaiDateStrings().todayStr;
        var btnDateTomorrow = document.getElementById("btn-date-tomorrow");
        var btnDateToday = document.getElementById("btn-date-today");
        if (btnDateTomorrow && dateInput) {
          btnDateTomorrow.addEventListener("click", function () {
            dateInput.value = shanghaiDateStrings().tomorrowStr;
            loadLiveRegionsIfBound();
          });
        }
        if (btnDateToday && dateInput) {
          btnDateToday.addEventListener("click", function () {
            dateInput.value = shanghaiDateStrings().todayStr;
            loadLiveRegionsIfBound();
          });
        }

        var areaSelect = document.getElementById("plan-area");
        var areaPillsBar = document.getElementById("area-pills-bar");
        var liveBadge = document.getElementById("live-region-badge");
        var seat1 = document.getElementById("plan-seat-1");
        var seat2 = document.getElementById("plan-seat-2");
        var seat3 = document.getElementById("plan-seat-3");
        var seatGrid = document.getElementById("seat-visual-grid");
        var seatSummary = document.getElementById("seat-selection-summary");
        var LIVE_REGIONS_MAP = {};
        var liveQueryRevision = 0;
        var seatQueryRevision = 0;
        var seatCatalog = {};
        var displayedSeatArea = "";
        var queryStatus = document.getElementById("seat-query-status");

        function showSeatQueryStatus(message) {
          if (queryStatus) { queryStatus.textContent = message; queryStatus.style.display = message ? "block" : "none"; }
        }
        function markSeatResultsAsReference() {
          if (liveBadge) liveBadge.style.display = "none";
          if (seatGrid) seatGrid.querySelectorAll(".seat-chip-tag").forEach(function (tag) {
            tag.textContent = "参考座位，当前日期状态未核验";
          });
          [seat1, seat2, seat3].forEach(function (select) {
            if (select && select.options) Array.from(select.options).forEach(function (option) {
              if (option.value) option.textContent = option.value + "（参考座位，当前日期状态未核验）";
            });
          });
          if (seatGrid) seatGrid.querySelectorAll(".seat-chip").forEach(function (chip) {
            chip.disabled = false; chip.classList.remove("occupied"); chip.removeAttribute("aria-disabled");
          });
          document.querySelectorAll("[data-area-pill]").forEach(function (pill) {
            var region = LIVE_REGIONS_MAP[pill.getAttribute("data-area-pill")];
            if (region) pill.textContent = region.name + "（参考目录）";
          });
          if (areaSelect && areaSelect.options) Array.from(areaSelect.options).forEach(function (option) {
            var region = LIVE_REGIONS_MAP[option.value];
            if (region) option.textContent = region.layerName + " · " + region.name + "（参考目录）";
          });
        }
        function showSeatQueryError(error) {
          markSeatResultsAsReference();
          var message = error && error.code === "SCHOOL_AUTH_EXPIRED"
            ? "学校授权已过期，请在第一步重新验证学号与密码；已选座位保留。"
            : error && error.code === "CLOUD_AUTH_REQUIRED"
              ? "云账号登录已过期，请重新登录 XPeach；已选座位保留。"
              : "当前日期的实时状态暂不可用，已选座位仅作预约偏好，到执行时再核验。";
          showSeatQueryStatus(message);
        }

        var FALLBACK_AREAS = {
          "五层中区": { name: "五层中区", prefix: "01桌 ", seats: ["01桌 A座", "01桌 B座", "01桌 C座", "01桌 D座", "02桌 A座", "02桌 B座", "02桌 C座", "02桌 D座", "03桌 A座", "03桌 B座", "04桌 A座", "04桌 B座"] },
          "四层西书库北区": { name: "四层西书库北区", seats: ["05桌 A座", "05桌 B座", "06桌 A座", "06桌 F座", "07桌 A座", "08桌 A座", "08桌 B座", "09桌 A座", "10桌 A座", "10桌 B座", "11桌 A座", "12桌 A座"] },
          "三层西书库北区": { name: "三层西书库北区", seats: ["02桌 A座", "02桌 E座", "04桌 B座", "04桌 D座", "04桌 F座", "06桌 B座", "08桌 A座", "10桌 A座", "10桌 B座", "12桌 A座", "14桌 A座", "16桌 A座"] },
          "四层东书库南区": { name: "四层东书库南区", seats: ["01桌 A座", "01桌 B座", "02桌 A座", "02桌 B座", "03桌 A座", "03桌 B座", "04桌 A座", "04桌 B座", "05桌 A座", "05桌 B座", "06桌 A座", "06桌 B座"] }
        };

        function updateSeatGridHighlights() {
          if (!seatGrid || !seat1 || !seat2 || !seat3) return;
          var s1 = seat1.value;
          var s2 = seat2.value;
          var s3 = seat3.value;
          var chosen = [s1, s2, s3].filter(Boolean);
          if (seatSummary) {
            seatSummary.textContent = "已选：" + (chosen.length ? chosen.join(" / ") : "请点击下方座位");
          }
          seatGrid.querySelectorAll(".seat-chip").forEach(function (chip) {
            var code = chip.getAttribute("data-seat-code");
            chip.classList.remove("selected-primary", "selected-backup");
            if (code === s1) {
              chip.classList.add("selected-primary");
            } else if (code === s2 || code === s3) {
              chip.classList.add("selected-backup");
            }
          });
        }

        function bindSeatChipsClick() {
          if (!seatGrid || !seat1 || !seat2 || !seat3) return;
          seatGrid.querySelectorAll(".seat-chip").forEach(function (chip) {
            chip.addEventListener("click", function () {
              if (chip.disabled) return;
              var code = chip.getAttribute("data-seat-code");
              if (seat1.value === code) return;
              if (seat2.value === code) {
                seat2.value = seat1.value;
                seat1.value = code;
              } else if (seat3.value === code) {
                seat3.value = seat2.value;
                seat2.value = seat1.value;
                seat1.value = code;
              } else {
                seat3.value = seat2.value;
                seat2.value = seat1.value;
                seat1.value = code;
              }
              updateSeatGridHighlights();
            });
          });
        }

        function populateSeatsFromList(seatItems) {
          if (!seat1 || !seat2 || !seat3) return;
          var previous = [seat1.value, seat2.value, seat3.value];
          var html1 = "";
          var html2 = '<option value="">不设置备选</option>';
          var html3 = '<option value="">不设置备选</option>';
          var gridHtml = "";
          var availableCodes = [];

          seatItems.forEach(function (item) {
            var code = String(item.code || "");
            var tag = String(item.tag || "");
            var safeCode = escHtml(code);
            var safeTag = escHtml(tag);
            var isAvail = item.available !== false;
            var label = safeCode + "（" + safeTag + "）";
            html1 += '<option value="' + safeCode + '">' + label + "</option>";
            html2 += '<option value="' + safeCode + '">' + label + "</option>";
            html3 += '<option value="' + safeCode + '">' + label + "</option>";
            if (isAvail) availableCodes.push(code);
            gridHtml +=
              '<button type="button" class="seat-chip' +
              (isAvail ? "" : " occupied") +
              '"' +
              (isAvail ? "" : ' disabled aria-disabled="true"') +
              ' data-seat-code="' +
              safeCode +
              '"><span class="seat-chip-code">' +
              safeCode +
              '</span><span class="seat-chip-tag">' +
              safeTag +
              "</span></button>";
          });

          seat1.innerHTML = html1;
          seat2.innerHTML = html2;
          seat3.innerHTML = html3;
          if (seatGrid) {
            seatGrid.innerHTML = gridHtml;
            bindSeatChipsClick();
          }
          var pickPool = availableCodes.length > 0 ? availableCodes : seatItems.map(function (x) { return x.code; });
          var codes = seatItems.map(function (item) { return String(item.code); });
          seat1.value = codes.includes(previous[0]) ? previous[0] : (pickPool[0] || "");
          seat2.value = codes.includes(previous[1]) && previous[1] !== seat1.value ? previous[1] : "";
          seat3.value = codes.includes(previous[2]) && previous[2] !== seat1.value && previous[2] !== seat2.value ? previous[2] : "";
          updateSeatGridHighlights();
        }

        function populateSeatsForArea() {
          if (!areaSelect || !seat1 || !seat2 || !seat3) return;
          var areaKey = areaSelect.value || "五层中区";
          document.querySelectorAll("[data-area-pill]").forEach(function (pill) {
            pill.classList.toggle("active", pill.getAttribute("data-area-pill") === areaKey);
          });

          var thisSeatQuery = ++seatQueryRevision;
          var regionRevision = liveQueryRevision;
          if (LIVE_REGIONS_MAP[areaKey]) {
            var referenceRegion = LIVE_REGIONS_MAP[areaKey];
            if (displayedSeatArea !== areaKey) {
              var sameArea = displayedSeatArea === referenceRegion.name;
              var referenceSeats = seatCatalog[areaKey] || (FALLBACK_AREAS[referenceRegion.name]
                ? FALLBACK_AREAS[referenceRegion.name].seats.map(function (code) {
                    return { code: code, tag: "参考座位，状态未核验", available: true };
                  }) : []);
              if (!sameArea) populateSeatsFromList(referenceSeats);
              else markSeatResultsAsReference();
            }
            displayedSeatArea = areaKey;
            var bDate = dateInput && dateInput.value;
            if (!bDate) return;
            apiFetch(
              "/api/v1/schools/haut/library/live-seats?region_id=" +
                encodeURIComponent(areaKey) +
                "&booking_date=" +
                encodeURIComponent(bDate),
              { method: "GET" }
            )
              .then(function (res) {
                if (thisSeatQuery !== seatQueryRevision || regionRevision !== liveQueryRevision ||
                    areaSelect.value !== areaKey || dateInput.value !== bDate) return;
                var seats = (res.data && res.data.seats) || [];
                if (seats.length) seatCatalog[areaKey] = seats.map(function (item) {
                  return { code: item.short_name || item.seat_name || String(item.seat_id), tag: "参考座位，状态未核验", available: true };
                });
                if (seats.length > 0) {
                  populateSeatsFromList(
                    seats.map(function (s) {
                      var cleanShort = s.short_name && s.short_name !== "null" ? s.short_name : "";
                      var cleanFull = s.seat_name && s.seat_name !== "null" ? s.seat_name : "";
                      return {
                        code: cleanShort || cleanFull || String(s.seat_id),
                        tag: s.available ? "空闲可选" : "已占",
                        available: Boolean(s.available)
                      };
                    })
                  );
                  showSeatQueryStatus("");
                  if (liveBadge) liveBadge.style.display = "inline-flex";
                } else {
                  markSeatResultsAsReference();
                  showSeatQueryStatus("当前日期未返回实时座位，已选座位仅作预约偏好，到执行时再核验。");
                }
              })
              .catch(function (error) {
                if (thisSeatQuery === seatQueryRevision && regionRevision === liveQueryRevision) showSeatQueryError(error);
              });
            return;
          }

          displayedSeatArea = areaKey;
          var fb = FALLBACK_AREAS[areaKey] || FALLBACK_AREAS["五层中区"];
          populateSeatsFromList(
            fb.seats.map(function (code) {
              return { code: code, tag: "参考座位，状态未核验", available: true };
            })
          );
        }

        var liveRegionsLoading = false;
        function setActionButtonsRegionLoading(loading) {
          liveRegionsLoading = loading;
          var bCreate = document.getElementById("btn-create-plan");
          var bFire = document.getElementById("btn-fire-now");
          if (document.getElementById("plan-date") !== dateInput) return;
          if (bCreate) bCreate.disabled = loading || reservationBusy;
          if (bFire) bFire.disabled = loading || reservationBusy;
        }

        function loadLiveRegionsIfBound() {
          if (!areaSelect) return;
          var revision = ++liveQueryRevision;
          ++seatQueryRevision;
          markSeatResultsAsReference();
          var bDate = dateInput && dateInput.value;
          if (!bDate) {
            setActionButtonsRegionLoading(false);
            showSeatQueryStatus("请选择用座日期以查询座位。");
            return;
          }
          showSeatQueryStatus("正在查询所选日期；参考座位不代表当前空闲。");
          var hasBoundAccount = Boolean(document.getElementById("btn-revoke-binding"));
          if (hasBoundAccount) setActionButtonsRegionLoading(true);
          apiFetch("/api/v1/schools/haut/library/live-regions?booking_date=" + encodeURIComponent(bDate), {
            method: "GET"
          })
            .then(function (res) {
              if (revision !== liveQueryRevision || dateInput.value !== bDate) return;
              var regions = (res.data && res.data.regions) || [];
              if (!regions.length) {
                showSeatQueryStatus("当前日期未返回实时区域，已选座位仅作预约偏好，到执行时再核验。");
                return;
              }
              var previousArea = areaSelect.value;
              var previousAreaName = LIVE_REGIONS_MAP[previousArea] ? LIVE_REGIONS_MAP[previousArea].name : previousArea;
              LIVE_REGIONS_MAP = {};
              var optHtml = "";
              var pillsHtml = "";
              regions.forEach(function (r, idx) {
                var key = String(r.region_id);
                var safeKey = escHtml(key);
                var safeLayer = escHtml(r.layer_name);
                var safeName = escHtml(r.region_name);
                var safeAvail = escHtml(r.available_seats);
                var safeTotal = escHtml(r.total_seats);
                LIVE_REGIONS_MAP[key] = {
                  name: r.region_name,
                  layerName: r.layer_name,
                  totalSeats: r.total_seats,
                  availableSeats: r.available_seats
                };
                optHtml +=
                  '<option value="' +
                  safeKey +
                  '">' +
                  safeLayer +
                  " · " +
                  safeName +
                  "（空闲 " +
                  safeAvail +
                  "/" +
                  safeTotal +
                  "）</option>";
                if (idx < 8) {
                  pillsHtml +=
                    '<button type="button" class="area-pill' +
                    (idx === 0 ? " active" : "") +
                    '" data-area-pill="' +
                    safeKey +
                    '">' +
                    safeName +
                    " (" +
                    safeAvail +
                    ")</button>";
                }
              });
              areaSelect.innerHTML = optHtml;
              var previousRegion = regions.find(function (region) {
                return String(region.region_id) === previousArea || region.region_name === previousAreaName;
              });
              areaSelect.value = String((previousRegion || regions[0]).region_id);
              if (areaPillsBar && pillsHtml) {
                areaPillsBar.innerHTML = pillsHtml;
                areaPillsBar.querySelectorAll("[data-area-pill]").forEach(function (pill) {
                  pill.addEventListener("click", function () {
                    areaSelect.value = pill.getAttribute("data-area-pill");
                    populateSeatsForArea();
                  });
                });
              }
              populateSeatsForArea();
            })
            .catch(function (error) {
              if (revision === liveQueryRevision) showSeatQueryError(error);
            })
            .finally(function () {
              if (hasBoundAccount && revision === liveQueryRevision) setActionButtonsRegionLoading(false);
            });
        }

        if (areaSelect) {
          areaSelect.addEventListener("change", populateSeatsForArea);
          if (dateInput) dateInput.addEventListener("change", loadLiveRegionsIfBound);
          if (seat1) seat1.addEventListener("change", updateSeatGridHighlights);
          if (seat2) seat2.addEventListener("change", updateSeatGridHighlights);
          if (seat3) seat3.addEventListener("change", updateSeatGridHighlights);
          document.querySelectorAll("[data-area-pill]").forEach(function (pill) {
            pill.addEventListener("click", function () {
              areaSelect.value = pill.getAttribute("data-area-pill");
              populateSeatsForArea();
            });
          });
          populateSeatsForArea();
          loadLiveRegionsIfBound();
        }

        var btnSyncWallet = document.getElementById("btn-sync-wallet");
        function displayWallet(wallet, userId) {
          var snapshot = reservationWallet(wallet, userId);
          var label = document.getElementById("wallet-balance-text");
          if (label && displayedQuote === document.getElementById("plan-quote")) label.textContent = snapshot.text;
          return snapshot;
        }
        if (btnSyncWallet) {
          btnSyncWallet.addEventListener("click", async function () {
            btnSyncWallet.disabled = true;
            btnSyncWallet.textContent = "同步中…";
            try {
              var result = await apiFetch("/api/v1/me/wallet", { method: "GET", cache: "no-store" });
              var snapshot = displayWallet(result.data, displayedQuote.dataset.userId);
              showToast(snapshot.text, snapshot.balance === null);
            } catch {
              displayWallet(null, displayedQuote.dataset.userId);
              showToast("余额查询失败，请稍后重新核实。", true);
            } finally {
              btnSyncWallet.disabled = false;
              btnSyncWallet.textContent = "同步余额";
            }
          });
        }

        var bindingRevision = 0;
        var btnSaveBinding = document.getElementById("btn-save-binding");
        if (btnSaveBinding) {
          btnSaveBinding.addEventListener("click", function () {
            var schoolId = (document.getElementById("bind-school") && document.getElementById("bind-school").value) || "haut";
            var studentNo = (document.getElementById("bind-student-no").value || "").trim();
            var secret = (document.getElementById("bind-secret").value || "").trim();
            if (!studentNo) {
              showToast("请填写您的校园学号", true);
              return;
            }
            if (!secret) {
              showToast("请填写您的统一认证 / 图书馆密码", true);
              return;
            }
            bindingRevision++;
            btnSaveBinding.disabled = true;
            btnSaveBinding.textContent = "正在连接学校验证…";
            apiFetch("/api/v1/school-bindings/bind-live", {
              method: "POST",
              body: JSON.stringify({ school_id: schoolId, student_no: studentNo, password: secret })
            })
              .then(function (r) {
                var uName = r.data && r.data.user_name ? "（" + r.data.user_name + "）" : "";
                showToast("学号 " + studentNo + uName + " 验证并加密绑定成功！");
                setTimeout(function () { window.location.reload(); }, 600);
              })
              .catch(function (err) {
                showToast(err.message, true);
              })
              .finally(function () {
                btnSaveBinding.disabled = false;
                btnSaveBinding.textContent = "验证并绑定学号";
              });
          });
        }

        var btnRevokeBinding = document.getElementById("btn-revoke-binding");
        if (btnRevokeBinding) {
          btnRevokeBinding.addEventListener("click", function () {
            var bindId = btnRevokeBinding.getAttribute("data-binding-id");
            if (!bindId) return;
            bindingRevision++;
            btnRevokeBinding.disabled = true;
            apiFetch("/api/v1/school-bindings/" + encodeURIComponent(bindId), {
              method: "DELETE"
            })
              .then(function () {
                showToast("已解绑学号并停止所有未执行的云端排队委托");
                setTimeout(function () { window.location.reload(); }, 600);
              })
              .catch(function (err) {
                btnRevokeBinding.disabled = false;
                showToast(err.message, true);
              });
          });
        }

        function ensureBindingAndConsent() {
          return Promise.all([
            apiFetch("/api/v1/school-bindings", { method: "GET", cache: "no-store" }),
            apiFetch("/api/v1/me/consents", { method: "GET", cache: "no-store" })
          ]).then(function (results) {
            var bList = ((results[0].data && results[0].data.bindings) || []).slice().reverse();
            var cList = ((results[1].data && results[1].data.consents) || []).slice().reverse();
            var activeBinding =
              bList.find(function (b) {
                return (
                  !b.revoked_at &&
                  (b.status === "DELEGATED_ACTIVE" || b.status === "ACTIVE") &&
                  !b.credential_needs_reconfirmation &&
                  b.credential_ref
                );
              }) ||
              bList.find(function (b) {
                return !b.revoked_at && (b.status === "DELEGATED_ACTIVE" || b.status === "ACTIVE");
              }) ||
              bList.find(function (b) {
                return !b.revoked_at && b.status !== "REVOKED";
              });
            if (!activeBinding) return null;
            var bindAuthVer = Number(activeBinding.auth_version || 1);
            var bindSchoolId = activeBinding.school_id || "haut";
            var latestSchoolConsent = cList.find(function (c) {
              return (
                !c.withdrawn_at &&
                (c.school_id || "haut") === bindSchoolId &&
                Number(c.auth_version || 1) === bindAuthVer
              );
            });
            if (latestSchoolConsent && activeBinding.consent_id && activeBinding.consent_id !== latestSchoolConsent.id) {
              var alignedBinding = bList.find(function (b) {
                return (
                  !b.revoked_at &&
                  (b.status === "DELEGATED_ACTIVE" || b.status === "ACTIVE") &&
                  (b.school_id || "haut") === bindSchoolId &&
                  Number(b.auth_version || 1) === bindAuthVer &&
                  b.consent_id === latestSchoolConsent.id
                );
              });
              if (alignedBinding) activeBinding = alignedBinding;
            }
            // 核对期间只读。确认仍是原绑定后，才允许沿用原有的授权补齐流程。
            return {
              bindingId: activeBinding.id,
              consentId: latestSchoolConsent?.id,
              school: bindSchoolId,
              student: String(activeBinding.student_no || activeBinding.student_no_masked || "").trim(),
              status: activeBinding.status,
              createdAt: activeBinding.created_at,
              authVersion: bindAuthVer
            };
          });
        }

        function createReservationPlanFromSelection() {
          return submitReservation(false);
        }

        var MICROPEACH_PER_PEACH = ${MICROPEACH_PER_PEACH};
        ${reservationAmount.toString()}
        ${orderPriceMicropeach.toString()}
        ${refundLabel.toString()}
        ${reservationWallet.toString()}
        ${reservationBill.toString()}
        ${reservationTime.toString()}
        ${reservationStatus.toString()}
        var devicePullNotice = ${JSON.stringify(devicePullNotice)};
        var btnCreatePlan = document.getElementById("btn-create-plan");
        var btnFireNow = document.getElementById("btn-fire-now");
        var btnRefreshPlan = document.getElementById("btn-refresh-plan");
        var planFeedback = document.getElementById("plan-feedback");
        var timeInput = document.getElementById("plan-time");
        var windowLabel = document.getElementById("plan-window");
        var displayedQuote = document.getElementById("plan-quote");
        var rulesRequest;

        function planMessage(message, failed, refresh) {
          if (planFeedback) planFeedback.textContent = message;
          if (btnRefreshPlan) btnRefreshPlan.hidden = !refresh;
          showToast(message, failed);
        }

        function clockTime(value) {
          if (!/^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$/.test(value)) return "";
          return value.length === 5 ? value + ":00" : value;
        }

        function loadBookingRules() {
          if (rulesRequest) return rulesRequest;
          rulesRequest = apiFetch("/api/v1/schools/haut/booking-rules", { method: "GET", cache: "no-store" })
            .then(function (res) {
              var rules = res.data || {};
              var start = clockTime(rules.window_start);
              var end = clockTime(rules.window_end_exclusive);
              if (rules.school_id !== "haut" || rules.time_zone !== "Asia/Shanghai" || !start || !end || start >= end) {
                throw new Error("学校预约窗口或时区无效");
              }
              timeInput.min = start;
              timeInput.max = new Date(Date.parse("2000-01-01T" + end + "Z") - 1000).toISOString().slice(11, 19);
              windowLabel.textContent = "北京时间（Asia/Shanghai）" + start + " 至 " + end + "，不含结束时刻。";
              return { start: start, end: end, zone: rules.time_zone, version: rules.rule_version };
            })
            .catch(function () {
              windowLabel.textContent = "无法确认学校开放窗口或时区，提交时将重新查询。";
              return null;
            })
            .finally(function () { rulesRequest = null; });
          return rulesRequest;
        }

        function checkImmediateDate(date, rules) {
          var now = shanghaiDateStrings();
          if (date !== now.todayStr) throw new Error("仅可立即执行北京时间今天的任务，其他日期请创建定时计划。");
          if (now.time < rules.start || now.time >= rules.end) throw new Error("当前不在学校开放窗口内，不能立即抢座。");
        }

        function readSelection() {
          var date = dateInput.value;
          var time = clockTime(timeInput.value);
          var area = areaSelect.value;
          var seats = [seat1.value, seat2.value, seat3.value].filter(Boolean);
          var slot = document.getElementById("plan-slot").value;
          var days = Number(document.getElementById("plan-repeat-days").value);
          if (!date || !time) throw new Error("请补选用座日期和目标开抢时刻。");
          var midnight = Date.parse(date + "T00:00:00Z");
          if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date) {
            throw new Error("请选择有效的用座日期。");
          }
          if (!area || !seats.length || !slot || !days) throw new Error("请补选区域、候选座位、用座时段和周期。");
          return {
            area_code: area, area_name: (LIVE_REGIONS_MAP[area] || FALLBACK_AREAS[area] || {}).name || area,
            candidate_seats: seats, slot_window: slot, target_local_date: date, target_local_time: time,
            repeat_days: days, remaining_days: days
          };
        }

        function checkSelection(selection, rules, immediate) {
          if (!rules) throw new Error("无法确认学校开放窗口或时区，未提交计划。");
          if (dateInput !== document.getElementById("plan-date") || liveRegionsLoading ||
              JSON.stringify(readSelection()) !== JSON.stringify(selection)) {
            throw new Error("预约选项发生变化，请重新确认。");
          }
          var date = selection.target_local_date;
          var time = selection.target_local_time;
          var now = shanghaiDateStrings();
          if (time < rules.start || time >= rules.end) throw new Error("目标时刻不在学校开放窗口内，请重新选择。");
          if (date < now.todayStr || (date === now.todayStr && time <= now.time)) {
            throw new Error("目标时刻已过，请按北京时间重新选择。");
          }
          if (immediate) checkImmediateDate(date, rules);
        }

        function checkQuote(quote) {
          var shown = displayedQuote.dataset.priceMicropeach;
          if (!shown || !quote || !quote.quote_id || quote.cloud_user_id !== displayedQuote.dataset.userId ||
              quote.unit !== "PER_CONFIRMED_RESERVATION" || !quote.price_version ||
              !Number.isSafeInteger(quote.amount_micropeach) || quote.amount_micropeach < 0 ||
              !(Date.parse(quote.expires_at) > Date.now())) {
            throw Object.assign(new Error("报价无效或已过期，请刷新报价并重新确认。"), { refreshQuote: true });
          }
          if (Number(shown) !== quote.amount_micropeach) {
            throw Object.assign(new Error("报价已变化，未创建计划。请刷新报价并重新确认。"), { refreshQuote: true });
          }
        }

        function checkBalance(wallet, quote) {
          var snapshot = displayWallet(wallet, quote.cloud_user_id);
          if (snapshot.balance === null) {
            throw new Error(snapshot.text + "，无法核实可用余额，未创建计划。请重新同步余额。");
          }
          if (snapshot.balance < quote.amount_micropeach) {
            throw new Error("账户余额不足，本次报价 " + reservationAmount(quote.amount_micropeach) + " 🍑，请先补充余额。");
          }
        }

        function checkReservationBinding(ids, revision, original) {
          var studentInput = document.getElementById("bind-student-no");
          if (!btnRevokeBinding && !ids) throw new Error("请先验证并绑定校园学号。");
          if (!ids?.bindingId || ids.bindingId !== btnRevokeBinding?.getAttribute("data-binding-id") ||
              !ids.student || ids.student !== studentInput.defaultValue.trim() || ids.student !== studentInput.value.trim() ||
              ids.school !== document.getElementById("bind-school").value ||
              !["ACTIVE", "DELEGATED_ACTIVE"].includes(ids.status) ||
              ids.authVersion !== Number(displayedQuote.dataset.bindingVersion) ||
              revision !== bindingRevision || btnSaveBinding.disabled || btnRevokeBinding.disabled ||
              (original && JSON.stringify(ids) !== JSON.stringify(original))) {
            throw Object.assign(new Error("校园绑定已变化。请刷新核实学号，重新选择区域、座位和预约时间。"),
              { bindingChanged: true });
          }
        }

        function clearReservationSelection() {
          // 使原绑定下尚未返回的区域与座位查询失效，避免晚到结果重新选中旧座位。
          ++liveQueryRevision;
          ++seatQueryRevision;
          LIVE_REGIONS_MAP = {};
          seatCatalog = {};
          displayedSeatArea = "";
          areaSelect.value = "";
          dateInput.value = "";
          timeInput.value = "";
          [seat1, seat2, seat3].forEach(function (seat) { seat.value = ""; seat.innerHTML = ""; });
          if (seatGrid) seatGrid.innerHTML = "";
          if (areaPillsBar) areaPillsBar.innerHTML = "";
          if (liveBadge) liveBadge.style.display = "none";
          updateSeatGridHighlights();
          showSeatQueryStatus("校园绑定已变化，请刷新后重新选择。");
        }

        var checkPlanButton = document.getElementById("btn-check-plan");
        var receiptSlot = displayedQuote?.dataset.receiptScope
          ? "cis:pending-plan:v1:" + displayedQuote.dataset.receiptScope : null;

        function pendingPlanKey() {
          try {
            return receiptSlot ? window.localStorage.getItem(receiptSlot) : null;
          } catch {
            throw new Error("无法读取本机建单凭证，请恢复浏览器存储后刷新核实。");
          }
        }

        function rememberPlanKey(key) {
          if (!receiptSlot || !/^web-plan-q_[a-zA-Z0-9_-]{1,64}$/.test(key)) {
            throw new Error("建单凭证无效，未提交计划。请刷新报价。");
          }
          if (pendingPlanKey() !== null) throw new Error("上次建单结果待核实，请刷新记录，勿重复提交。");
          try {
            window.localStorage.setItem(receiptSlot, key);
            if (pendingPlanKey() === key) return;
          } catch {}
          throw new Error("无法保存建单凭证，未提交计划。请恢复浏览器存储后刷新。");
        }

        function clearPlanKey(key) {
          try {
            // 旧页面的迟到响应不能删除其他页面刚保存的凭证。
            if (pendingPlanKey() !== key) return false;
            window.localStorage.removeItem(receiptSlot);
            return pendingPlanKey() === null;
          } catch {
            return false;
          }
        }

        async function reconcilePlan() {
          if (!receiptSlot || !checkPlanButton || checkPlanButton.disabled) return;
          var revision = bindingRevision;
          try {
            var key = pendingPlanKey();
            if (key === null) return;
            reservationBusy = true;
            setActionButtonsRegionLoading(liveRegionsLoading);
            checkPlanButton.hidden = false;
            checkPlanButton.disabled = true;
            planMessage("正在只读核实上次建单，请勿重复提交。", false, false);
            if (!/^web-plan-q_[a-zA-Z0-9_-]{1,64}$/.test(key)) throw new Error();
            var result = await apiFetch("/api/v1/reservation-plans", {
              method: "GET", cache: "no-store", headers: { "Idempotency-Key": key }
            });
            var receipt = result.meta?.reservation_receipt;
            var plans = result.data?.plans;
            var unused = result.meta?.expired_unused_quote_id;
            if (!receipt && typeof unused === "string" && "web-plan-" + unused === key &&
                Array.isArray(plans) && !plans.some(function (p) { return p.accepted_quote_id === unused; }) &&
                revision === bindingRevision && document.getElementById("plan-quote") === displayedQuote &&
                clearPlanKey(key)) {
              checkPlanButton.hidden = true;
              planMessage("已核实上次报价过期且未使用。请刷新页面，重新选择并确认报价。", false, true);
              return;
            }
            var plan = Array.isArray(plans) && plans.find(function (p) { return p.id === receipt?.plan_id; });
            if (!receipt?.job_id || !receipt.plan_id || !plan || plan.cloud_user_id !== displayedQuote.dataset.userId ||
                plan.school_binding_id !== btnRevokeBinding?.getAttribute("data-binding-id") ||
                plan.auth_version !== Number(displayedQuote.dataset.bindingVersion) ||
                plan.acceptance_source !== "SERVER_QUOTE" || "web-plan-" + plan.accepted_quote_id !== key ||
                revision !== bindingRevision || document.getElementById("plan-quote") !== displayedQuote ||
                !clearPlanKey(key)) throw new Error();
            checkPlanButton.hidden = true;
            planMessage("已按原凭证核实，上次计划已创建。未重复建单或发起立即执行，请刷新查看任务与账单。", false, true);
          } catch {
            reservationBusy = true;
            setActionButtonsRegionLoading(liveRegionsLoading);
            checkPlanButton.hidden = false;
            planMessage("上次建单结果待核实。请稍后只读核实，勿重复提交或清除浏览器存储。", true, true);
          } finally {
            checkPlanButton.disabled = false;
          }
        }

        async function submitReservation(immediate) {
          if (reservationBusy || liveRegionsLoading) return;
          reservationBusy = true;
          setActionButtonsRegionLoading(liveRegionsLoading);
          var submitted = false;
          var planKey;
          var created = false;
          var requireRefresh = false;
          try {
            if (pendingPlanKey() !== null) {
              requireRefresh = true;
              await reconcilePlan();
              return;
            }
            var revision = bindingRevision;
            var selection = readSelection();
            var rules = await loadBookingRules();
            checkSelection(selection, rules, immediate);
            var originalBinding = await ensureBindingAndConsent();
            checkReservationBinding(originalBinding, revision);
            checkSelection(selection, rules, immediate);
            var quote = (await apiFetch("/api/v1/reservation-quote", { method: "GET", cache: "no-store" })).data;
            checkQuote(quote);
            var wallet = await apiFetch("/api/v1/me/wallet", { method: "GET", cache: "no-store" })
              .catch(function () { return null; });
            checkBalance(wallet?.data, quote);
            checkSelection(selection, rules, immediate);
            var ids = await ensureBindingAndConsent();
            checkReservationBinding(ids, revision, originalBinding);
            checkSelection(selection, rules, immediate);
            checkQuote(quote);
            if (!ids.consentId) {
              var consent = await apiFetch("/api/v1/me/consents", {
                method: "POST", body: JSON.stringify({ school_id: ids.school })
              });
              ids = await ensureBindingAndConsent();
              if (!consent.data?.id) throw new Error("未取得授权回执，请核实校园绑定。");
              if (ids && !ids.consentId) ids.consentId = consent.data.id;
              checkReservationBinding(ids, revision, { ...originalBinding, consentId: consent.data.id });
              checkSelection(selection, rules, immediate);
              checkQuote(quote);
            }
            // 一次报价对应一次建单意图。相同请求重放复用同一回执，不覆盖已有委托。
            planKey = "web-plan-" + quote.quote_id;
            rememberPlanKey(planKey);
            submitted = true;
            var result = await apiFetch("/api/v1/reservation-plans", {
              method: "POST",
              headers: { "Idempotency-Key": planKey },
              body: JSON.stringify({
                ...selection,
                school_binding_id: ids.bindingId, consent_id: ids.consentId,
                execution_mode: "CLOUD_HOSTED", time_zone: rules.zone, accepted_policy_version: rules.version,
                quote_id: quote.quote_id, accepted_price_version: quote.price_version,
                expected_price_micropeach: quote.amount_micropeach,
                replace_existing: false
              })
            });
            var plan = result.data || {};
            var jobId = plan.job_id || plan.job?.id;
            if (!jobId || !(plan.plan_id || plan.plan?.id)) throw new Error("缺少建单回执");
            created = true;
            if (!clearPlanKey(planKey)) {
              requireRefresh = true;
              planMessage("计划已创建，原凭证仍待核对，未发起立即执行。请刷新记录。", true, true);
              return;
            }
            requireRefresh = true;
            if (revision !== bindingRevision || document.getElementById("plan-quote") !== displayedQuote) {
              planMessage("计划已创建，绑定或页面已变化，未发起立即执行。请核实原计划。", true, true);
              return;
            }
            if (!immediate || result.code === "REQUEST_DUPLICATE") {
              planMessage("计划已创建，学校结果和账单待核实。" +
                (selection.repeat_days > 1 ? "后续续期以实际任务为准。" : "") +
                devicePullNotice, false, true);
              return;
            }
            try {
              checkImmediateDate(selection.target_local_date, rules);
            } catch {
              planMessage("计划已创建，当前已不在当天开放窗口内，未发起立即执行。请刷新记录核实计划。", true, true);
              return;
            }
            await executeJob(jobId);
          } catch (error) {
            var message = error.message || "操作未完成，请刷新核实。";
            var rejected = error.code === "STORAGE_PERSISTENCE_FAILED" ||
              (error.code && error.code !== "STORAGE_COMMIT_UNKNOWN" &&
                error.status >= 400 && error.status < 500 && error.status !== 408);
            var uncertain = submitted && !created && !rejected;
            if (submitted && !created && !uncertain) clearPlanKey(planKey);
            if (created) {
              message = "计划已创建，立即执行结果待核实。请刷新记录，勿重复提交。";
            } else if (error.bindingChanged) {
              clearReservationSelection();
              requireRefresh = true;
            } else if (uncertain) {
              requireRefresh = true;
              checkPlanButton.hidden = false;
              message = "建单结果待核实，请刷新记录，勿重复提交。";
            } else if (error.code === "CONFLICT" && (error.details?.current_price_micropeach != null || /报价|价格/.test(message))) {
              requireRefresh = true;
              message = "报价已变化或失效，未创建计划。请刷新报价并重新确认。";
            } else if (error.code === "CONFLICT") {
              message = /补扣/.test(message) ? message : "建单冲突，请先核实已有委托和授权。";
            } else if (error.code === "BOOKING_WINDOW_CLOSED") {
              message = "学校开放窗口已变化，请重新选择目标时刻。";
            } else if (error.refreshQuote) {
              requireRefresh = true;
            } else if (!/\\p{Script=Han}/u.test(message)) {
              message = "无法完成预约核验，请检查网络和登录状态。";
            }
            planMessage(message, true, requireRefresh);
          } finally {
            reservationBusy = requireRefresh;
            setActionButtonsRegionLoading(liveRegionsLoading);
          }
        }

        if (checkPlanButton) {
          checkPlanButton.addEventListener("click", reconcilePlan);
          reconcilePlan();
        }
        if (dateInput && timeInput) loadBookingRules();
        if (btnRefreshPlan) btnRefreshPlan.addEventListener("click", function () { window.location.reload(); });
        if (btnCreatePlan) btnCreatePlan.addEventListener("click", createReservationPlanFromSelection);
        if (btnFireNow) btnFireNow.addEventListener("click", function () { return submitReservation(true); });

        // 立即执行遇到已结束任务时，接口可能只返回任务。订单和计划分别回查，互不覆盖。
        async function readReservationReceipt(url, collection, match) {
          try {
            var result = await apiFetch(url, { method: "GET", cache: "no-store" });
            var records = result.data?.[collection];
            return Array.isArray(records) ? records.find(match) : null;
          } catch {
            return null;
          }
        }

        async function executeJob(jobId) {
          var result = await apiFetch("/api/v1/reservation-jobs/" + encodeURIComponent(jobId) + "/execute-now", {
            method: "POST", body: JSON.stringify({})
          });
          var data = result.data || {};
          if (!data.job || data.job.id !== jobId) throw new Error("未取得对应的任务回执");
          var planId = data.job.plan_id;
          function matchesOrder(order) {
            return order?.id && order.job_id === jobId && order.payment_state;
          }
          function hasSettlement(order) {
            return matchesOrder(order) && (order.payment_state !== "REFUNDED" || order.refund_amount_micropeach != null);
          }
          function matchesPlan(plan) {
            return planId && plan?.id === planId && typeof plan.enabled === "boolean";
          }
          var [order, plan] = await Promise.all([
            hasSettlement(data.order) ? data.order : readReservationReceipt("/api/v1/me/orders", "orders", matchesOrder),
            matchesPlan(data.plan) ? data.plan : planId && readReservationReceipt("/api/v1/reservation-plans", "plans", matchesPlan)
          ]);
          var status = reservationStatus(data.job, plan || {}, order || (matchesOrder(data.order) ? data.order : null), data.next_job_id);
          var seat = data.job.confirmed_seat_name || data.schoolReservation?.seat_alias || data.school_reservation?.seat_alias;
          planMessage(status.school + (status.confirmed && seat ? "（" + seat + "）" : "") +
            "。账单 · " + status.bill + "。续期 · " + status.renewal +
            "。实际开始（北京时间）" + status.execution + "。" + devicePullNotice,
            !status.confirmed || status.due || status.manual, true);
        }

        document.querySelectorAll("[data-execute-now-job]").forEach(function (btn) {
          btn.addEventListener("click", async function () {
            if (btn.disabled || reservationBusy) return;
            btn.disabled = true;
            reservationBusy = true;
            setActionButtonsRegionLoading(liveRegionsLoading);
            try {
              var rules = await loadBookingRules();
              if (!rules) throw new Error("无法确认学校开放窗口，未执行。");
              checkImmediateDate(btn.getAttribute("data-booking-date"), rules);
            } catch (error) {
              planMessage(error.message, true, false);
              reservationBusy = false;
              setActionButtonsRegionLoading(liveRegionsLoading);
              btn.disabled = Boolean(btn.dataset.stopRequested);
              return;
            }
            if (btn.dataset.stopRequested) {
              reservationBusy = false;
              setActionButtonsRegionLoading(liveRegionsLoading);
              return;
            }
            try {
              await executeJob(btn.getAttribute("data-execute-now-job"));
            } catch {
              planMessage("立即执行结果待核实，请刷新记录，勿重复提交。", true, true);
            }
          });
        });

        // 计划下的多个任务可能同时展示操作入口。一次停止发出后，本页只允许回读。
        function freezePlanActions(planId, jobId) {
          document.querySelectorAll("[data-plan-id]").forEach(function (action) {
            if (planId ? action.getAttribute("data-plan-id") === planId :
                action.getAttribute("data-execute-now-job") === jobId) {
              action.dataset.stopRequested = "1";
              action.disabled = true;
            }
          });
        }

        async function readStoppedJob(jobId, planId) {
          try {
            var current = (await apiFetch("/api/v1/reservation-jobs/" + encodeURIComponent(jobId),
              { method: "GET", cache: "no-store" })).data;
            if (!current || current._stopPersistencePending || current.id !== jobId || (current.plan_id || "") !== (planId || "") ||
                (current.cloud_user_id && current.cloud_user_id !== displayedQuote.dataset.userId)) return null;
            return current;
          } catch {
            return null;
          }
        }

        function stopRecorded(job, planId) {
          return job && (!planId || (job.parent_plan_enabled === false &&
            ["STOP_REQUESTED", "REVOKED"].includes(job.parent_plan_user_intent_state))) &&
            ["STOP_REQUESTED", "REVOKED"].includes(job.user_intent_state);
        }

        function updateStopRows(jobId, planId, school, stopped) {
          var row = document.getElementById("school-state-" + jobId);
          if (row) row.textContent = school;
          if (!planId) return;
          document.querySelectorAll("[data-renewal-plan]").forEach(function (line) {
            if (line.getAttribute("data-renewal-plan") === planId) {
              line.textContent = stopped ? "续期 · 后续续期已停止" : "续期 · 停止结果待核实";
            }
          });
        }

        function bindStop(btn) {
          var jobId = btn.getAttribute("data-cancel-job") || btn.getAttribute("data-stop-job");
          var planId = btn.getAttribute("data-plan-id");
          var sent = btn.getAttribute("data-stop-read-only") === "true";
          var blocked = [];
          if (!jobId) return;
          btn.addEventListener("click", async function () {
            if (btn.disabled) return;
            btn.disabled = true;
            btn.textContent = "正在核实停止结果…";
            if (!sent) {
              sent = true;
              freezePlanActions(planId, jobId);
              try {
                var response = planId
                  ? await apiFetch("/api/v1/reservation-plans/" + encodeURIComponent(planId), { method: "DELETE" })
                  : await apiFetch("/api/v1/reservation-jobs/" + encodeURIComponent(jobId) + "/cancel",
                      { method: "POST", body: JSON.stringify({}) });
                blocked = response?.data?.blocking_jobs || [];
              } catch (err) {
                // 超时可能发生在写入之后，冲突也可能只表示已有任务发出。
                blocked = err.details?.blocking_jobs || [];
              }
            }
            var job = await readStoppedJob(jobId, planId);
            var stopped = stopRecorded(job, planId);
            var status = job && reservationStatus(job, {}, null);
            var unsent = stopped && ["CANCELLED", "REVOKED"].includes(job.state) &&
              job.external_execution_state === "NOT_DISPATCHED";
            var processing = job && (job.state === "EXECUTING" || job.external_execution_state === "DISPATCH_INTENT");
            var school = unsent ? "已停止委托，预约未发出" : processing ? "预约处理中，学校结果待核实" :
              status && !status.queued && (stopped || status.confirmed || status.cancelUnknown) ? status.school : "停止结果待核实";
            var otherBlocked = Array.isArray(blocked) && blocked.some(function (item) { return item?.id !== jobId; });
            var pending = !stopped || processing || status.cancelUnknown ||
              (!unsent && !status.confirmed && job.state !== "SCHOOL_CANCELLED" &&
                !["FAILED", "SKIPPED_AUTH", "SKIPPED_FINANCE", "EXPIRED"].includes(job.state));
            updateStopRows(jobId, planId, school, stopped);
            btn.textContent = pending ? "只读核实停止结果" : "已停止委托";
            btn.disabled = !pending;
            var renewal = !stopped ? "请勿重复提交。" : planId ? "后续续期已停止。" : "";
            if (!stopped && school !== "停止结果待核实") renewal = "停止结果待核实。" + renewal;
            planMessage(renewal + school + "。" + (otherBlocked ? "同计划另有已发出或已确认的任务，请逐条核实。" : "") +
              "停止委托不会退座，结算请查看对应账单。", pending || otherBlocked, true);
          });
        }
        document.querySelectorAll("[data-cancel-job]").forEach(bindStop);
        document.querySelectorAll("[data-stop-plan]").forEach(bindStop);

        function bindSeatCancellation(btn, readOnly) {
          var jobId = btn.getAttribute(readOnly ? "data-verify-seat-job" : "data-cancel-seat-job");
          if (!jobId || btn.dataset.seatBound) return;
          btn.dataset.seatBound = "1";
          var path = "/api/v1/reservation-jobs/" + encodeURIComponent(jobId);
          var planId = btn.getAttribute("data-seat-plan");
          async function showCancellation(cancelled, manual, message) {
            var current = planId ? await readStoppedJob(jobId, planId) : null;
            var stopped = stopRecorded(current, planId);
            // 同计划回读必须也确认这笔退座，不能把停止续期或旧回执当成学校已释放。
            if (cancelled && planId && (!stopped || !reservationStatus(current, {}, null).cancelled)) {
              cancelled = false;
              message = "";
            }
            var impact = !planId ? "" : stopped ? "后续续期已停止，同计划未发出的任务已取消。" :
              "后续委托是否停止待核实，请刷新记录。";
            if (stopped) freezePlanActions(planId, jobId);
            var label = manual ? "退座需人工处理" : cancelled ? "学校已退座" : "退座结果待核实";
            btn.textContent = label;
            updateStopRows(jobId, planId, label, stopped);
            if (!cancelled && !manual) {
              // 未知结果只能再查云端证据。即使后续读到旧的已预约快照，也不恢复退座写入。
              readOnly = true;
              btn.removeAttribute("data-cancel-seat-job");
              btn.setAttribute("data-verify-seat-job", jobId);
              btn.textContent = "只读核实退座结果";
              btn.disabled = false;
            }
            planMessage(label + "。" + impact + (message || (cancelled ? "请刷新查看记录。" : "请在学校端核对预约号。")),
              !cancelled || Boolean(planId && !stopped), true);
          }
          btn.addEventListener("click", async function () {
            if (btn.disabled) return;
            btn.disabled = true;
            btn.textContent = "正在核对退座记录…";
            try {
              // 旧页面也可能在其他设备退座后仍显示可退座，先读取此任务当前状态。
              var evidence = (await apiFetch(path + "/evidence", { method: "GET", cache: "no-store" })).data;
              if (evidence?.job_id !== jobId) throw new Error("未取得对应的任务证据");
              var status = reservationStatus(evidence, {}, null);
              if (readOnly || !status.confirmed || status.manual) {
                return showCancellation(status.cancelled, status.manual, status.cancelled ? "云端记录已确认退座。" :
                  "仅查询了云端记录，请在学校端核对预约号。");
              }
              if (!window.confirm("确认退座并停止后续委托？提交后将停止同一计划的续期，并取消尚未发出的任务。即使退座失败、结果未知或需人工处理，后续委托也可能已停止。退座不会自动退款。")) {
                btn.disabled = false;
                btn.textContent = "退座并停止后续委托";
                return;
              }
              freezePlanActions(planId, jobId);
              var result = await apiFetch(path + "/cancel-seat", { method: "POST", body: JSON.stringify({}) });
              var data = result.data || {};
              if (data.job?.id !== jobId) throw new Error("未取得对应的退座回执");
              var cancellation = data.live_cancel;
              var resultStatus = reservationStatus({ ...data.job,
                school_reservation: data.school_reservation || data.job.school_reservation }, {}, null);
              var manual = resultStatus.manual && cancellation?.cancelled === false &&
                cancellation.school_cancellation_state === "MANUAL_ACTION_REQUIRED";
              var cancelled = resultStatus.cancelled && cancellation?.cancelled === true &&
                cancellation.school_cancellation_state === "SCHOOL_CANCELLED" &&
                (!cancellation.outcome || cancellation.outcome === "SCHOOL_CANCELLED");
              // 学校可能先返回成功文案，只有确认后的终态才能展示这段文字。
              return showCancellation(cancelled, manual, cancelled && typeof cancellation.message === "string"
                ? cancellation.message.trim() : manual ? "请持预约号在学校端自行处理。" : "请在学校端核对原预约，勿重复提交。");
            } catch {
              return showCancellation(false, false, "请刷新记录并在学校端核对，勿重复提交。");
            }
          });
        }
        document.querySelectorAll("[data-verify-seat-job]").forEach(function (btn) { bindSeatCancellation(btn, true); });
        document.querySelectorAll("[data-cancel-seat-job]").forEach(function (btn) { bindSeatCancellation(btn, false); });
        }

        window.initDisConsoleStage = initDisConsoleStage;
        initDisConsoleStage();
      })();
    </script>
  </body>
</html>`;
}

export function createConsoleServer(port = Number(process.env.CONSOLE_PORT || 8081)) {
  const securityHeaders = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin"
  };
  const server = http.createServer((req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { ...securityHeaders, "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "console", views: CONSOLE_VIEWS.length }));
      return;
    }
    res.writeHead(200, { ...securityHeaders, "content-type": "text/html; charset=utf-8" });
    res.end(renderConsoleHtml());
  });
  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.CONSOLE_PORT || 8081);
  createConsoleServer(port).listen(port, "127.0.0.1", () => {
    console.log(JSON.stringify({ service: "cloud-in-school-console", port }));
  });
}
