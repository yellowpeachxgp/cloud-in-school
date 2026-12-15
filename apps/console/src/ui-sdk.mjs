/**
 * ============================================================================
 * XPeach Web UI Component SDK (ui-sdk.mjs)
 * Standardized, zero-hardcoding UI primitives aligned 1:1 with Android's
 * `:core:designsystem` (`XPeachSdkComponents.kt` & `HautTheme.kt`).
 * ============================================================================
 */

import { MICROPEACH_PER_PEACH } from "../../../packages/contracts/src/index.mjs";

export function cleanDisplayText(val, fallback = "") {
  if (val === null || val === undefined) return fallback;
  const trimmed = String(val).trim();
  if (!trimmed) return fallback;
  const lower = trimmed.toLowerCase();
  if (lower === "null" || lower === "undefined" || lower === "none" || lower === "nil") {
    return fallback;
  }
  const cleaned = trimmed
    .replace(/\s*·\s*null\b/gi, "")
    .replace(/\bnull\s*·\s*/gi, "")
    .trim();
  return cleaned || fallback;
}

export function escapeHtml(val) {
  return String(cleanDisplayText(val, ""))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function xpeachBadge(text, tone = "neutral") {
  const safeText = escapeHtml(text);
  if (!safeText) return "";
  const toneClass =
    tone === "primary"
      ? "xp-badge--primary"
      : tone === "peach"
        ? "xp-badge--peach"
        : tone === "success"
          ? "xp-badge--success"
          : tone === "warning"
            ? "xp-badge--warning"
            : tone === "danger"
              ? "xp-badge--danger"
              : "";
  return `<span class="xp-badge ${toneClass}">${safeText}</span>`;
}

export function xpeachStatusDot(text, tone = "primary") {
  const safeText = escapeHtml(text);
  if (!safeText) return "";
  const toneClass =
    tone === "success"
      ? "xp-status-dot--success"
      : tone === "peach"
        ? "xp-status-dot--peach"
        : "";
  return `<span class="xp-status-dot ${toneClass}">${safeText}</span>`;
}

export function xpeachBentoTile({ label, value, hint, badge = "", valueId = "" }) {
  return `
    <div class="xp-bento-tile">
      <div class="xp-bento-top">
        <span class="xp-bento-label">${escapeHtml(label)}</span>
        ${badge}
      </div>
      <div class="xp-bento-value" ${valueId ? `id="${escapeHtml(valueId)}"` : ""}>${escapeHtml(value)}</div>
      <div class="xp-bento-hint">${escapeHtml(hint)}</div>
    </div>`;
}

export function xpeachEmptyState({
  icon = "✨",
  title,
  subtitle = "",
  actionLabel = "",
  actionHref = "",
  actionId = ""
}) {
  return `
    <div class="xp-empty-state">
      <div class="xp-empty-icon" aria-hidden="true">${escapeHtml(icon)}</div>
      <h3 class="xp-empty-title">${escapeHtml(title)}</h3>
      ${subtitle ? `<p class="xp-empty-subtitle">${escapeHtml(subtitle)}</p>` : ""}
      ${
        actionLabel && actionHref
          ? `<a class="xp-pill xp-pill--active" href="${escapeHtml(actionHref)}">${escapeHtml(actionLabel)}</a>`
          : actionLabel && actionId
            ? `<button type="button" class="xp-pill xp-pill--active" id="${escapeHtml(actionId)}">${escapeHtml(actionLabel)}</button>`
            : ""
      }
    </div>`;
}

export function xpeachBulletinHeroCard({ title, content, tag, version = 3, clubsCount = 3, competitionsCount = 14 }) {
  return `
    <section class="xp-card xp-card--accent" aria-label="社区公告">
      <div class="xp-entity-header">
        <div class="xp-icon-box" aria-hidden="true">📢</div>
        <div class="xp-entity-title-col">
          <div class="xp-badge-flow" style="justify-content: space-between;">
            ${tag ? xpeachStatusDot(tag, "primary") : ""}
            ${xpeachBadge(`${clubsCount} 社团 · ${competitionsCount} 竞赛`, "primary")}
          </div>
          <h2 class="xp-entity-title">${escapeHtml(title)}</h2>
          ${content ? `<p class="xp-entity-summary" style="margin-top: 2px;">${escapeHtml(content)}</p>` : ""}
        </div>
      </div>
    </section>`;
}

const CLUB_CATEGORY_META = {
  TECH_INNOVATION: { label: "科技创新", icon: "💻", boxClass: "" },
  ART_PERFORMANCE: { label: "文艺展演", icon: "🎨", boxClass: "xp-icon-box--pink" },
  ACADEMIC_CULTURE: { label: "学术文化", icon: "📖", boxClass: "" },
  SPORTS_FITNESS: { label: "体育竞技", icon: "🏆", boxClass: "xp-icon-box--success" },
  VOLUNTEER_ORG: { label: "志愿与组织", icon: "🤝", boxClass: "xp-icon-box--peach" }
};

export function xpeachClubCard(club, { isAdmin = false } = {}) {
  const catKey = String(club.category || "TECH_INNOVATION").toUpperCase();
  const catMeta = CLUB_CATEGORY_META[catKey] || CLUB_CATEGORY_META.TECH_INNOVATION;
  const categoryLabel = cleanDisplayText(club.category_label, catMeta.label);
  const unitLabel = cleanDisplayText(club.affiliated_unit, "校团委社团管理部");
  const venueLabel = cleanDisplayText(club.activity_venue, "大学生活动中心");
  const qqGroup = cleanDisplayText(club.qq_group_number, "-");
  const highlights = Array.isArray(club.highlights) ? club.highlights.filter(Boolean) : [];
  const clubJsonAttr = escapeHtml(JSON.stringify(club));

  return `
    <article class="xp-card xp-card--interactive" data-club-card="${escapeHtml(club.id)}" data-club-category="${escapeHtml(catKey)}" data-club-search="${escapeHtml(`${club.name} ${categoryLabel} ${unitLabel} ${venueLabel} ${qqGroup} ${highlights.join(" ")}`.toLowerCase())}">
      <!-- Layer 1: Identity Header (Icon + Full-Width Title + Wrapping Badges) -->
      <div class="xp-entity-header">
        <div class="xp-icon-box ${catMeta.boxClass}" aria-hidden="true">${catMeta.icon}</div>
        <div class="xp-entity-title-col">
          <h3 class="xp-entity-title">${escapeHtml(club.name)}</h3>
          <div class="xp-badge-flow">
            ${club.pinned ? xpeachBadge("合作社团", "primary") : ""}
            ${xpeachBadge(categoryLabel, "peach")}
            ${xpeachBadge(unitLabel, "neutral")}
            ${
              isAdmin
                ? club.enabled !== false
                  ? xpeachBadge(`启用 · #${club.sort_order ?? 10}`, "success")
                  : xpeachBadge("已隐藏", "danger")
                : ""
            }
          </div>
        </div>
      </div>

      <!-- Layer 2: Unobstructed Full-Width Summary -->
      ${
        club.summary
          ? `<p class="xp-entity-summary">${escapeHtml(club.summary)}</p>`
          : ""
      }

      <!-- Layer 3: Highlight Tag Chips -->
      ${
        highlights.length > 0
          ? `<div class="xp-tag-flow">
              ${highlights.map((tag) => `<span class="xp-tag-chip">#${escapeHtml(tag)}</span>`).join("")}
            </div>`
          : ""
      }

      <!-- Layer 4: Recessed Venue & Official QQ Group Well -->
      <div class="xp-well" style="margin-top: 12px; display: flex; flex-direction: column; gap: 6px;">
        <div class="xp-meta-row">
          <span>活动场地：</span>
          <strong>${escapeHtml(venueLabel)}</strong>
        </div>
        <div class="xp-meta-row">
          <span>QQ 群：</span>
          <span class="xp-meta-highlight">${escapeHtml(qqGroup)}</span>
        </div>
      </div>

      <!-- Layer 5: Dedicated Action Bar -->
      <div class="xp-action-bar">
        ${
          isAdmin
            ? `<div class="xp-action-group">
                <button type="button" class="xp-pill xp-pill--compact" data-edit-club='${clubJsonAttr}'>编辑</button>
                <button type="button" class="xp-pill xp-pill--compact" data-toggle-pin-club='${clubJsonAttr}'>${club.pinned ? "取消置顶" : "置顶"}</button>
                <button type="button" class="xp-pill xp-pill--compact" data-toggle-enable-club='${clubJsonAttr}'>${club.enabled !== false ? "隐藏" : "启用"}</button>
                <button type="button" class="xp-pill xp-pill--compact" data-delete-club="${escapeHtml(club.id)}">删除</button>
              </div>`
            : `<span class="xp-status-dot xp-status-dot--success">合作社团</span>`
        }
        <div class="xp-action-group">
          <button type="button" class="xp-pill xp-pill--compact" data-copy-qq="${escapeHtml(qqGroup)}" data-copy-club-name="${escapeHtml(club.name)}">复制群号</button>
          <a class="xp-pill xp-pill--active xp-pill--compact" href="mqqapi://card/show_pslcard?src_type=internal&version=1&uin=${encodeURIComponent(qqGroup)}&card_type=group&source=qrcode" data-copy-qq="${escapeHtml(qqGroup)}" data-copy-club-name="${escapeHtml(club.name)}">加入群聊</a>
        </div>
      </div>
    </article>`;
}

export function xpeachChannelCard(channel, { isAdmin = false } = {}) {
  const chJsonAttr = escapeHtml(JSON.stringify(channel));
  return `
    <article class="xp-card xp-card--interactive">
      <div class="xp-entity-header">
        <div class="xp-icon-box" aria-hidden="true">💬</div>
        <div class="xp-entity-title-col">
          <h3 class="xp-entity-title">${escapeHtml(channel.title)}</h3>
          <div class="xp-badge-flow">
            ${channel.pinned ? xpeachBadge("置顶频道", "primary") : ""}
            ${xpeachBadge(channel.tag_label || "频道", "peach")}
            ${
              isAdmin
                ? channel.enabled !== false
                  ? xpeachBadge(`启用 · #${channel.sort_order ?? 10}`, "success")
                  : xpeachBadge("已隐藏", "danger")
                : ""
            }
          </div>
        </div>
      </div>
      ${channel.subtitle ? `<p class="xp-entity-summary">${escapeHtml(channel.subtitle)}</p>` : ""}
      <div class="xp-well" style="margin-top: 10px;">
        <div class="xp-meta-row">
          <span>🔗 频道链接：</span>
          <code style="word-break: break-all;">${escapeHtml(channel.invite_url || "https://pd.qq.com")}</code>
        </div>
      </div>
      <div class="xp-action-bar">
        ${
          isAdmin
            ? `<div class="xp-action-group">
                <button type="button" class="xp-pill xp-pill--compact" data-edit-channel='${chJsonAttr}'>编辑</button>
                <button type="button" class="xp-pill xp-pill--compact" data-toggle-pin-channel='${chJsonAttr}'>${channel.pinned ? "取消置顶" : "置顶"}</button>
                <button type="button" class="xp-pill xp-pill--compact" data-toggle-enable-channel='${chJsonAttr}'>${channel.enabled !== false ? "隐藏" : "启用"}</button>
                <button type="button" class="xp-pill xp-pill--compact" data-delete-channel="${escapeHtml(channel.id)}">删除</button>
              </div>`
            : `<span></span>`
        }
        <a class="xp-pill xp-pill--active xp-pill--compact" href="${escapeHtml(channel.invite_url || "#")}" target="_blank" rel="noopener">进入频道</a>
      </div>
    </article>`;
}

const COMPETITION_CATEGORY_META = {
  ALGO_PROGRAMMING: { label: "算法与程序设计", icon: "💻", boxClass: "" },
  ELECTRONICS_ROBO: { label: "电子与机器人硬件", icon: "🤖", boxClass: "xp-icon-box--peach" },
  MATH_MODELING: { label: "数学建模与数据分析", icon: "📐", boxClass: "" },
  INNOVATION_ENTREPRENEURSHIP: { label: "创新创业", icon: "🚀", boxClass: "xp-icon-box--peach" },
  CYBER_SECURITY_AI: { label: "网安与人工智能", icon: "🛡️", boxClass: "xp-icon-box--success" },
  DIGITAL_MEDIA_ART: { label: "数媒创意与外语综合", icon: "🎨", boxClass: "xp-icon-box--pink" }
};

const MAJOR_TRACK_LABELS = {
  ALL_MAJORS: "全专业通用",
  CS_AI_SOFTWARE: "计算机/软件/人工智能",
  EE_AUTOMATION_IOT: "电气/自动化/通信物联",
  MECH_VEHICLE_ROBO: "机械/机电/智能制造",
  FOOD_BIO_CHEM_MAT: "粮油食品/生工/化工材料",
  ECON_MGMT_FINANCE: "经贸/管理/金融电商",
  DESIGN_MEDIA_FOREIGN: "设计艺术/新传/外语文法",
  MATH_PHYSICS_CIVIL: "数理统计/土木建筑"
};

export function xpeachCompetitionCard(comp, { isAdmin = false } = {}) {
  const catKey = String(comp.category || "INNOVATION_ENTREPRENEURSHIP").toUpperCase();
  const catMeta = COMPETITION_CATEGORY_META[catKey] || COMPETITION_CATEGORY_META.INNOVATION_ENTREPRENEURSHIP;
  const categoryLabel = cleanDisplayText(comp.category_label, catMeta.label);
  const tracks = Array.isArray(comp.recommended_major_tracks) && comp.recommended_major_tracks.length > 0
    ? comp.recommended_major_tracks
    : ["ALL_MAJORS"];
  const majorLabels = tracks.map((t) => MAJOR_TRACK_LABELS[t] || t).join(" · ");
  const tags = Array.isArray(comp.interest_tags) ? comp.interest_tags.filter(Boolean) : [];
  const compJsonAttr = escapeHtml(JSON.stringify(comp));
  const partnerClubName = cleanDisplayText(comp.partner_club_name, "");
  const partnerClubQq = cleanDisplayText(comp.partner_club_qq, "");
  const officialUrl = cleanDisplayText(comp.official_website_url, "https://cy.ncss.cn");

  return `
    <article class="xp-card xp-card--interactive" data-comp-card="${escapeHtml(comp.id)}" data-comp-category="${escapeHtml(catKey)}" data-comp-majors="${escapeHtml(tracks.join(","))}" data-comp-beginner="${comp.beginner_friendly !== false ? "true" : "false"}" data-comp-search="${escapeHtml(`${comp.title} ${comp.short_title || ""} ${comp.tier_badge || ""} ${categoryLabel} ${majorLabels} ${comp.organizer || ""} ${comp.haut_host_college || ""} ${comp.summary || ""} ${comp.skill_roadmap || ""} ${partnerClubName} ${tags.join(" ")}`.toLowerCase())}">
      <!-- Layer 1: Identity Header (Icon + Full-Width Title + Wrapping Badges) -->
      <div class="xp-entity-header">
        <div class="xp-icon-box ${catMeta.boxClass}" aria-hidden="true">${catMeta.icon}</div>
        <div class="xp-entity-title-col">
          <h3 class="xp-entity-title">${escapeHtml(comp.title)}</h3>
          <div class="xp-badge-flow">
            ${comp.pinned ? xpeachBadge("推荐", "primary") : ""}
            ${xpeachBadge(comp.tier_badge || "全国性学科竞赛", "peach")}
            ${xpeachBadge(comp.difficulty_label || (comp.beginner_friendly !== false ? "入门友好" : "进阶"), comp.beginner_friendly !== false ? "success" : "neutral")}
            ${
              isAdmin
                ? comp.enabled !== false
                  ? xpeachBadge(`启用 · #${comp.sort_order ?? 10}`, "success")
                  : xpeachBadge("已隐藏", "danger")
                : ""
            }
          </div>
        </div>
      </div>

      <!-- Layer 2: Full-Width Competition Summary -->
      ${comp.summary ? `<p class="xp-entity-summary">${escapeHtml(comp.summary)}</p>` : ""}

      <!-- Layer 3: Interest & Capability Tag Chips -->
      ${
        tags.length > 0
          ? `<div class="xp-tag-flow">
              ${tags.map((tag) => `<span class="xp-tag-chip">#${escapeHtml(tag)}</span>`).join("")}
            </div>`
          : ""
      }

      <!-- Layer 4: Recessed Major Track, Roadmap, Schedule & Partner Club Well -->
      <div class="xp-well" style="margin-top: 12px; display: flex; flex-direction: column; gap: 6px;">
        <div class="xp-meta-row">
          <span>适用专业：</span>
          <strong>${escapeHtml(majorLabels)}</strong>
        </div>
        ${
          comp.skill_roadmap
            ? `<div class="xp-meta-row" style="align-items: flex-start;">
                <span style="white-space: nowrap;">备赛要点：</span>
                <span>${escapeHtml(comp.skill_roadmap)}</span>
              </div>`
            : ""
        }
        <div class="xp-meta-row">
          <span>赛程与赛制：</span>
          <span>${escapeHtml(comp.registration_window || "关注官网")} · ${escapeHtml(comp.team_mode || "团队/个人")}</span>
        </div>
        <div class="xp-meta-row">
          <span>校内承办：</span>
          <span>${escapeHtml(comp.haut_host_college || "创新创业学院")}（${escapeHtml(comp.organizer || "全国组委会")}）</span>
        </div>
        ${
          partnerClubName && partnerClubQq
            ? `<div class="xp-meta-row">
                <span>关联社团：</span>
                <span class="xp-meta-highlight">${escapeHtml(partnerClubName)}（QQ 群：${escapeHtml(partnerClubQq)}）</span>
              </div>`
            : ""
        }
        <div class="xp-meta-row">
          <span>官方网站：</span>
          <a href="${escapeHtml(officialUrl)}" target="_blank" rel="noopener" class="xp-meta-highlight" style="text-decoration: none; word-break: break-all;">${escapeHtml(officialUrl)}</a>
        </div>
      </div>

      <!-- Layer 5: Dedicated Action Bar -->
      <div class="xp-action-bar">
        ${
          isAdmin
            ? `<div class="xp-action-group">
                <button type="button" class="xp-pill xp-pill--compact" data-edit-comp='${compJsonAttr}'>编辑</button>
                <button type="button" class="xp-pill xp-pill--compact" data-toggle-pin-comp='${compJsonAttr}'>${comp.pinned ? "取消置顶" : "置顶"}</button>
                <button type="button" class="xp-pill xp-pill--compact" data-toggle-enable-comp='${compJsonAttr}'>${comp.enabled !== false ? "隐藏" : "启用"}</button>
                <button type="button" class="xp-pill xp-pill--compact" data-delete-comp="${escapeHtml(comp.id)}">删除</button>
              </div>`
            : `<button type="button" class="xp-pill xp-pill--compact" data-copy-url="${escapeHtml(officialUrl)}" data-copy-comp-name="${escapeHtml(comp.short_title || comp.title)}">复制链接</button>`
        }
        <div class="xp-action-group">
          ${
            partnerClubName && partnerClubQq
              ? `<a class="xp-pill xp-pill--compact" href="mqqapi://card/show_pslcard?src_type=internal&version=1&uin=${encodeURIComponent(partnerClubQq)}&card_type=group&source=qrcode" data-copy-qq="${escapeHtml(partnerClubQq)}" data-copy-club-name="${escapeHtml(partnerClubName)}">加入社团群</a>`
              : ""
          }
          <a class="xp-pill xp-pill--active xp-pill--compact" href="${escapeHtml(officialUrl)}" target="_blank" rel="noopener">访问官网 ↗</a>
        </div>
      </div>
    </article>`;
}

export function xpeachJobRowCard(job, plan = {}) {
  const j = job || {};
  const p = plan || {};
  const areaLabel = cleanDisplayText(p.area_name || p.area_code || j.area_name, "图书馆自习室");
  const seats =
    Array.isArray(p.candidate_seats) && p.candidate_seats.length > 0
      ? p.candidate_seats.join(" / ")
      : "自动分配";
  const bookingDate = cleanDisplayText(j.booking_local_date || p.target_local_date, "-");
  const fireTime = cleanDisplayText(p.target_local_time || j.target_local_time, "07:00:00");
  const slotWindow = cleanDisplayText(p.slot_window, "07:30-22:00");
  const repDays = Number(p.repeat_days || j.repeat_days || 1);
  const remDays = Number(p.remaining_days ?? j.remaining_days ?? repDays);
  const planId = cleanDisplayText(p.id || j.plan_id, "");
  const planStillEnabled = p.enabled !== false && Boolean(planId);
  const extBookingId = cleanDisplayText(j.external_booking_id, "");
  const bookedSeatText = cleanDisplayText(
    j.confirmed_seat_name || j.booked_seat_alias,
    ""
  );
  const bookedRegionText = cleanDisplayText(j.confirmed_region_name, "");

  const repeatBadge =
    repDays > 1
      ? xpeachBadge(
          planStillEnabled ? `连续 ${repDays} 天 (剩 ${remDays} 天)` : `连续 ${repDays} 天 (已停续期)`,
          planStillEnabled ? "primary" : "neutral"
        )
      : xpeachBadge("单次", "neutral");

  const isConfirmedSeat =
    j.state === "CONFIRMED" || j.state === "DELEGATION_STOPPED_SCHOOL_CONFIRMED";
  const isCancelUnknown =
    j.state === "CANCEL_RESULT_UNKNOWN" || j.school_cancellation_state === "CANCEL_RESULT_UNKNOWN";
  const isResultUnknown =
    j.state === "RESULT_UNKNOWN" ||
    j.state === "DELEGATION_STOPPED_RESULT_UNKNOWN" ||
    j.external_execution_state === "RESULT_UNKNOWN";
  const isQueuedState = [
    "ARMED",
    "QUEUED",
    "PRECHECK_OK",
    "FINAL_CHECK_OK",
    "READY_TO_FIRE"
  ].includes(j.state);

  const stateBadge =
    j.state === "CONFIRMED"
      ? xpeachBadge(
          j.billing_state === "PAYMENT_DUE"
            ? "抢座已成功 (待补扣 🍑)"
            : "学校已确认预约，结算请查看账单",
          "success"
        )
      : j.state === "DELEGATION_STOPPED_SCHOOL_CONFIRMED"
        ? xpeachBadge("委托已停止 · 座位有效", "success")
        : j.state === "SCHOOL_CANCELLED"
          ? xpeachBadge("学校座位已退", "neutral")
          : isCancelUnknown
            ? xpeachBadge("退座结果待核对", "warning")
            : isResultUnknown
              ? xpeachBadge("执行结果待核对", "warning")
              : j.state === "CANCELLED"
                ? xpeachBadge("已停止委托 (未扣费)", "neutral")
                : j.state === "REVOKED"
                  ? xpeachBadge("授权已撤销 (未扣费)", "neutral")
                  : j.state === "SKIPPED_FINANCE"
                    ? xpeachBadge("余额不足跳过 (未扣费)", "warning")
                    : j.state === "SKIPPED_AUTH"
                      ? xpeachBadge("授权失效跳过 (未扣费)", "warning")
                      : j.state === "FAILED"
                        ? xpeachBadge("未抢中 (未扣费)", "danger")
                        : j.state === "EXPIRED"
                          ? xpeachBadge("已过窗口 (未扣费)", "warning")
                          : xpeachBadge("云端待准点抢座", "primary");

  const actionButtons = [];
  if (isConfirmedSeat || isCancelUnknown) {
    actionButtons.push(
      `<button type="button" class="xp-pill xp-pill--compact" data-cancel-seat-job="${escapeHtml(j.id)}">${
        isCancelUnknown ? "再次核对/退座" : "退座释放"
      }</button>`
    );
  }
  if (isQueuedState) {
    actionButtons.push(
      `<button type="button" class="xp-pill xp-pill--active xp-pill--compact" data-execute-now-job="${escapeHtml(j.id)}">立即抢座</button>`
    );
    actionButtons.push(
      `<button type="button" class="xp-pill xp-pill--compact" data-cancel-job="${escapeHtml(j.id)}" data-plan-id="${escapeHtml(planId)}">停止委托</button>`
    );
  } else if (planStillEnabled) {
    actionButtons.push(
      `<button type="button" class="xp-pill xp-pill--compact" data-stop-plan="${escapeHtml(planId)}">停止后续连抢</button>`
    );
  }
  const actionHtml =
    actionButtons.length > 0 ? `<div class="xp-action-group">${actionButtons.join("")}</div>` : "";

  const diagText = cleanDisplayText(j.status_label || j.last_error_message, "");

  return `
    <article class="xp-row-card" data-job-row="${escapeHtml(j.id)}">
      <div class="xp-row-card-main">
        <div class="xp-icon-box xp-icon-box--sm" aria-hidden="true">💺</div>
        <div class="xp-entity-title-col">
          <div class="xp-badge-flow">
            <span class="xp-row-card-title">${escapeHtml(bookedRegionText || areaLabel)}</span>
            <code class="xp-code-pill">${escapeHtml(bookedSeatText || seats)}</code>
            ${repeatBadge}
            ${stateBadge}
          </div>
          <div class="xp-row-card-meta">
            <span>日期：<strong>${escapeHtml(bookingDate)}</strong></span>
            <span>开抢时刻：<code>${escapeHtml(fireTime)}</code></span>
            <span>时段：${escapeHtml(slotWindow)}</span>
            ${extBookingId ? `<span>学校预约号：<code>${escapeHtml(extBookingId)}</code></span>` : ""}
            ${diagText ? `<span>状态说明：${escapeHtml(diagText)}</span>` : ""}
          </div>
        </div>
      </div>
      ${actionHtml ? `<div class="xp-row-card-actions">${actionHtml}</div>` : ""}
    </article>`;
}

export function xpeachParcelRowCard(parcel) {
  const p = parcel || {};
  const carrierLabel = cleanDisplayText(p.carrier_name || p.carrier_code, "校园快递");
  const trackingNo = cleanDisplayText(p.tracking_number, "-");
  const stationLabel = cleanDisplayText(p.station_name, "校内菜鸟驿站");
  const codeDisplay = p.pickup_code
    ? p.pickup_code
    : p.status === "PICKED_UP"
      ? "已签收"
      : "待出码";
  const statusBadge =
    p.status === "PICKED_UP"
      ? xpeachBadge("已取件", "neutral")
      : p.pickup_code || p.status === "READY_FOR_PICKUP"
        ? xpeachBadge("待取件", "success")
        : xpeachBadge("运输派送中", "primary");

  return `
    <article class="xp-row-card" data-parcel-row="${escapeHtml(p.id)}">
      <div class="xp-row-card-main">
        <div class="xp-icon-box xp-icon-box--sm xp-icon-box--peach" aria-hidden="true">📦</div>
        <div class="xp-entity-title-col">
          <div class="xp-badge-flow">
            <span class="pickup-code-number xp-pickup-code-inline">${escapeHtml(codeDisplay)}</span>
            ${statusBadge}
            ${xpeachBadge(`📍 ${stationLabel}`, "neutral")}
          </div>
          <div class="xp-row-card-meta">
            <span>🚚 <strong>${escapeHtml(carrierLabel)}</strong></span>
            <span>单号：<code>${escapeHtml(trackingNo)}</code></span>
            ${p.item_title ? `<span>物品：${escapeHtml(p.item_title)}</span>` : ""}
          </div>
        </div>
      </div>
      ${
        p.status !== "PICKED_UP"
          ? `<div class="xp-row-card-actions">
              <button type="button" class="xp-pill xp-pill--compact" data-pickup-parcel="${escapeHtml(p.id)}">标记已取</button>
            </div>`
          : ""
      }
    </article>`;
}

// 金额优先使用整型微桃。旧账单若缺价，不能用今天的报价补写历史。
export function reservationAmount(micro) {
  if (!Number.isSafeInteger(micro) || micro < 0) return "待核实";
  const digits = String(micro).padStart(5, "0");
  const fraction = digits.slice(-4).replace(/0+$/, "");
  return digits.slice(0, -4) + (fraction ? "." + fraction : "");
}

export function orderPriceMicropeach(order) {
  return order.price_micropeach ??
    (Number.isFinite(order.price_peach) ? Math.round(order.price_peach * MICROPEACH_PER_PEACH) : null);
}

export function refundLabel(order) {
  const refund = order.refund_amount_micropeach;
  const price = orderPriceMicropeach(order);
  if (!Number.isSafeInteger(refund) || refund <= 0 || !Number.isSafeInteger(price) || refund > price) {
    return "退还金额待核实";
  }
  return "已退还 " + reservationAmount(refund) + " 🍑" + (refund < price ? "（部分退还）" : "");
}

export function xpeachOrderRowCard(order, { isAdmin = false, pendingRefund = false } = {}) {
  const o = order || {};
  const shortId = String(o.id || "").slice(0, 12);
  const peachAmt = reservationAmount(orderPriceMicropeach(o));
  const stBadge = {
    PAID: xpeachBadge(isAdmin ? "已扣费" : "已从 XPeach 扣除", "success"),
    REFUNDED: xpeachBadge(refundLabel(o), "neutral"),
    PAYMENT_DUE: xpeachBadge("欠费待补扣", "warning"),
    DEBIT_PENDING: xpeachBadge("待扣费", "warning"),
    HELD_PENDING_REVIEW: xpeachBadge("暂停结算，待核实", "warning"),
    NOT_REQUIRED: xpeachBadge("无需扣费", "neutral")
  }[o.payment_state] || xpeachBadge("结算状态待核实", "warning");
  const timeText = cleanDisplayText((o.paid_at || o.created_at || "").replace("T", " ").slice(0, 19), "-");

  return `
    <article class="xp-row-card" data-order-row="${escapeHtml(o.id)}">
      <div class="xp-row-card-main">
        <div class="xp-icon-box xp-icon-box--sm xp-icon-box--peach" aria-hidden="true">🍑</div>
        <div class="xp-entity-title-col">
          <div class="xp-badge-flow">
            <span class="xp-row-card-title">图书馆座位自动预约</span>
            <span class="xp-meta-highlight">原价 🍑 ${escapeHtml(peachAmt)}</span>
            ${stBadge}
          </div>
          <div class="xp-row-card-meta">
            <span>🧾 账单号：<code>${escapeHtml(shortId)}</code></span>
            ${
              isAdmin
                ? `<span>👤 用户：<strong>${escapeHtml(o.username || "-")}</strong> (<code>${escapeHtml(o.sso_subject || "-")}</code>)</span>`
                : ""
            }
            <span>🕒 时间：${escapeHtml(timeText)}</span>
          </div>
        </div>
      </div>
      ${
        isAdmin && o.payment_state === "PAID"
          ? `<div class="xp-row-card-actions">
              ${pendingRefund
                ? `<span class="xp-meta-highlight">已有退还申请进行中</span>`
                : `<button type="button" class="xp-pill xp-pill--compact" data-refund-order="${escapeHtml(o.id)}">申请退还</button>`}
            </div>`
          : ""
      }
    </article>`;
}

export function xpeachSchoolControlCard(school) {
  const s = school || {};
  const isKilled = Boolean(s.kill_switch);
  return `
    <article class="xp-row-card" data-school-row="${escapeHtml(s.school_id)}">
      <div class="xp-row-card-main">
        <div class="xp-icon-box xp-icon-box--sm ${isKilled ? "xp-icon-box--peach" : "xp-icon-box--success"}" aria-hidden="true">🏫</div>
        <div class="xp-entity-title-col">
          <div class="xp-badge-flow">
            <span class="xp-row-card-title">${escapeHtml(s.display_name || "河南工业大学")}</span>
            ${isKilled ? xpeachBadge("维护暂停中", "danger") : xpeachBadge("运行正常", "success")}
          </div>
          <div class="xp-row-card-meta">
            <span>🏛️ 服务模块：莲花街校区图书馆选座系统</span>
            <span>学校标识：<code>${escapeHtml(s.school_id || "haut")}</code></span>
          </div>
        </div>
      </div>
      <div class="xp-row-card-actions">
        <button type="button" class="xp-pill xp-pill--compact" data-toggle-kill="${escapeHtml(s.school_id)}" data-current-kill="${isKilled ? "true" : "false"}">
          ${isKilled ? "恢复预约服务" : "暂停预约服务"}
        </button>
      </div>
    </article>`;
}

export function xpeachAuditRowCard(event) {
  const ev = event || {};
  const timeText = cleanDisplayText((ev.created_at || "").replace("T", " ").slice(0, 19), "-");
  const resourceLabel = `${cleanDisplayText(ev.resource_kind, "resource")}:${String(ev.resource_ref || "").slice(0, 16)}`;
  const outcomeTone = ev.outcome === "DENY" || ev.outcome === "ERROR" ? "danger" : "success";

  return `
    <article class="xp-row-card">
      <div class="xp-row-card-main">
        <div class="xp-icon-box xp-icon-box--sm" aria-hidden="true">🛡️</div>
        <div class="xp-entity-title-col">
          <div class="xp-badge-flow">
            <span class="xp-row-card-title">${escapeHtml(ev.action || "AUDIT_EVENT")}</span>
            ${xpeachBadge(ev.outcome || "ALLOW", outcomeTone)}
          </div>
          <div class="xp-row-card-meta">
            <span>🎯 目标资源：<code>${escapeHtml(resourceLabel)}</code></span>
            <span>🕒 时间：${escapeHtml(timeText)}</span>
          </div>
        </div>
      </div>
    </article>`;
}
