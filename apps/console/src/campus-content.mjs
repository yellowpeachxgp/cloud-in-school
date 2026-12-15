import { escapeHtml, xpeachBadge } from "./ui-sdk.mjs";

const definitions = [
  { kind: "bulletin", prefix: "bulletin", collection: "bulletin", label: "公告", fields: [
    ["title", "title", "公告标题"], ["tag", "tag", "标签"], ["content", "content", "公告正文"],
    ["url", "action_url", "操作链接"]
  ] },
  { kind: "club", prefix: "club", collection: "clubs", label: "社团", empty: "暂无学生社团配置", fields: [
    ["name", "name", "社团名称"], ["category", "category", "社团分类", {
      TECH_INNOVATION: "科技创新", ART_PERFORMANCE: "文艺展演", ACADEMIC_CULTURE: "学术文化",
      SPORTS_FITNESS: "体育竞技", VOLUNTEER_ORG: "志愿与组织"
    }], ["unit", "affiliated_unit", "指导单位"], ["venue", "activity_venue", "活动场地"],
    ["qq", "qq_group_number", "交流群号"], ["highlights", "highlights", "亮点标签（逗号分隔）", "list"],
    ["summary", "summary", "社团介绍"]
  ] },
  { kind: "comp", prefix: "comp", collection: "competitions", label: "竞赛", empty: "暂无学科竞赛配置", fields: [
    ["title", "title", "竞赛名称"], ["short", "short_title", "简称"], ["tier", "tier_badge", "赛事级别"],
    ["category", "category", "竞赛分类", {
      ALGO_PROGRAMMING: "算法与程序设计", ELECTRONICS_ROBO: "电子与机器人硬件", MATH_MODELING: "数学建模",
      INNOVATION_ENTREPRENEURSHIP: "创新创业", CYBER_SECURITY_AI: "网安与人工智能", DIGITAL_MEDIA_ART: "数媒创意与外语综合"
    }], ["url", "official_website_url", "赛事官网"], ["majors", "recommended_major_tracks", "推荐专业（逗号分隔）", "list"],
    ["tags", "interest_tags", "兴趣标签（逗号分隔）", "list"], ["window", "registration_window", "报名时间说明"],
    ["college", "haut_host_college", "承办学院"], ["organizer", "organizer", "主办单位"],
    ["club-name", "partner_club_name", "合作社团"], ["club-qq", "partner_club_qq", "合作社团群号"],
    ["roadmap", "skill_roadmap", "技能路线"], ["summary", "summary", "赛事介绍"]
  ] },
  { kind: "channel", prefix: "ch", collection: "channels", label: "频道", empty: "当前校园频道处于置空状态", fields: [
    ["title", "title", "频道名称"], ["tag", "tag_label", "标签"], ["url", "invite_url", "邀请链接"],
    ["subtitle", "subtitle", "频道介绍"], ["hint", "channel_number_hint", "加入提示"]
  ] }
].map(definition => ({
  ...definition,
  fields: [
    ...(definition.kind === "bulletin" ? [] : [["id", "id", "编号（新增时自动生成）", "id"]]),
    ...definition.fields,
    ...(definition.kind === "bulletin" ? [] : [["sort", "sort_order", "排序权重", "number"]]),
    ["campus", "campus_name", "校区（留空全校）"],
    ["from", "valid_from", "生效时间（北京时间）", "datetime-local"],
    ["until", "valid_until", "截止时间（北京时间，不含）", "datetime-local"],
    ["enabled", "enabled", "展示方式", { true: "发布展示", false: "撤回隐藏" }]
  ]
}));

function localTime(iso) {
  return iso ? new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 23) : "";
}

function fieldControl(prefix, [suffix, key, label, type], row) {
  const id = "cc-" + prefix + "-" + suffix;
  const raw = row?.[key] ?? (key === "enabled" ? true : "");
  const value = type === "datetime-local" ? localTime(raw) : raw;
  const control = typeof type === "object"
    ? `<select class="input" id="${id}">${Object.entries(type).map(([code, name]) =>
      `<option value="${code}" ${String(value) === code ? "selected" : ""}>${name}</option>`).join("")}</select>`
    : `<input class="input" id="${id}" type="${["number", "datetime-local"].includes(type) ? type : "text"}"
        ${type === "datetime-local" ? 'step="0.001"' : ""} ${type === "id" ? "readonly" : ""} value="${escapeHtml(String(value))}">`;
  return `<div><label class="label" for="${id}">${label}</label>${control}</div>`;
}

function description(row, now) {
  const status = row.enabled === false ? "已隐藏" : row.valid_until && Date.parse(row.valid_until) <= now ? "已过期" :
    row.valid_from && now < Date.parse(row.valid_from) ? "待生效" : "展示中";
  const span = [localTime(row.valid_from) || "不限", localTime(row.valid_until) || "不限"]
    .map(item => item.replace("T", " ").replace(/\.000$/, "")).join(" 至 ");
  return `${xpeachBadge(status, status === "展示中" ? "success" : "neutral")}
    <p>${escapeHtml(row.campus_name || "全校")} · 北京时间 ${escapeHtml(span)}</p>`;
}

function button(key, value, text) {
  return `<button type="button" class="xp-pill xp-pill--compact" ${key}="${escapeHtml(value)}">${escapeHtml(text)}</button>`;
}

export function renderCampusContent(ctx) {
  const catalog = ctx.campusContent;
  if (!ctx.canEditContent || !catalog || !ctx.contentETag) return "<p>当前无法读取内容，请重新核对运营权限。</p>";
  const now = Date.parse(ctx.nowIso);
  const previous = ctx.previousContent || {};
  const metadata = encodeURIComponent(JSON.stringify({ definitions, catalog, previous }));
  return `<section class="xp-card" id="section-campus-content-admin" data-catalog="${escapeHtml(metadata)}"
      data-etag="${escapeHtml(ctx.contentETag)}">
    <header class="xp-entity-header">
      <div class="xp-entity-title-col">
        <h2 class="xp-entity-title" id="cc-version">校园内容 · ${escapeHtml(catalog.school_id)} · 版本 ${catalog.version}</h2>
        <p class="xp-entity-summary" id="cc-updated">更新时间（北京时间） ${escapeHtml(localTime(catalog.updated_at).replace("T", " "))}</p>
      </div>
    </header>
    <p>预览只在本页显示。有效期留空表示不限。撤回后公开目录不再展示，恢复上版会生成新版本。</p>
    <p id="cc-result" role="status" aria-live="polite"></p>
    <a href="/console/content?school_id=${encodeURIComponent(catalog.school_id)}">重新读取目录</a>
    ${definitions.map(({ kind, prefix, collection, label, fields, empty }) => {
      const single = kind === "bulletin";
      const rows = single ? [catalog.bulletin] : catalog[collection];
      const cards = rows.map(row => {
        const id = row.id || "bulletin";
        const prior = single ? previous.bulletin : previous[collection]?.find(item => item.id === id);
        return `<article class="xp-card" id="cc-card-${kind}-${escapeHtml(id)}">
          <h4>${escapeHtml(row.name || row.title || "未发布公告")}</h4>
          ${single ? (row.enabled === false ? "当前已隐藏" : "当前公告") : ""}
          ${description(row, now)}
          <p>${escapeHtml(row.content || row.summary || row.subtitle || "")}</p>
          <div class="xp-pill-bar">
            ${button("data-edit-" + kind, id, "编辑")}
            ${button("data-toggle-enable-" + kind, id, row.enabled === false ? "重新发布" : "撤回（隐藏）")}
            ${prior ? button("data-restore-" + kind, id, "恢复上版") : ""}
            ${single ? "" : button("data-toggle-pin-" + kind, id, row.pinned ? "取消置顶" : "置顶") + button("data-delete-" + kind, id, "删除")}
          </div>
        </article>`;
      }).join("");
      return `<section class="xp-card">
        <h3>${label}维护</h3>
        <div class="xp-card-grid">${cards || "<p>" + empty + "</p>"}</div>
        <h4 id="cc-mode-${kind}">${single ? "编辑公告" : "新增" + label}</h4>
        <div class="xp-card-grid">${fields.map(field => fieldControl(prefix, field, single ? catalog.bulletin : null)).join("")}</div>
        <div class="xp-pill-bar">
          ${single ? "" : button("data-new-" + kind, kind, "清空并新增")}
          <button type="button" class="xp-pill" id="btn-preview-${kind}">预览${label}</button>
          <button type="button" class="xp-pill xp-pill--active" id="btn-save-${kind}">确认发布或撤回</button>
        </div>
        <p class="xp-entity-summary" style="white-space:pre-wrap" id="cc-preview-${kind}" aria-live="polite"></p>
      </section>`;
    }).join("")}
  </section>`;
}

// 作为控制台内联脚本运行，仅依赖当前页面的字段和两个宿主回调。
export function bindCampusContent(apiFetch, showToast) {
  const byId = id => document.getElementById(id);
  const panel = byId("section-campus-content-admin");
  if (!panel || panel.dataset.bound) return;
  panel.dataset.bound = "1";
  const { definitions, catalog, previous } = JSON.parse(decodeURIComponent(panel.getAttribute("data-catalog")));
  let tag = panel.getAttribute("data-etag");
  const school = catalog.school_id;
  const path = "/api/v1/admin/campus-content";
  let busy = false;
  const drafts = new Set();
  function notify(text, error = false) {
    byId("cc-result").textContent = text;
    showToast(text, error);
  }
  function local(iso) {
    return iso ? new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 23) : "";
  }
  function dateValue(text) {
    if (!text) return null;
    const date = new Date(text + "+08:00");
    if (!Number.isFinite(date.getTime()) || !local(date.toISOString()).startsWith(text)) throw new Error("请填写有效的北京时间");
    return date.toISOString();
  }
  function on(action, callback) {
    document.querySelectorAll("[" + action + "]").forEach(button => {
      button.addEventListener("click", () => busy ? notify("正在提交，请稍候。") : callback(button.getAttribute(action)));
    });
  }
  for (const { kind, prefix, collection, label, fields } of definitions) {
    const single = kind === "bulletin";
    const url = single ? path : path + "/" + collection;
    const lookup = (source, id) => single ? source.bulletin : source[collection]?.find(row => row.id === id);
    const control = suffix => byId("cc-" + prefix + "-" + suffix);
    const preview = byId("cc-preview-" + kind);
    for (const [suffix] of fields) {
      control(suffix).addEventListener("input", () => {
        drafts.add(kind);
        preview.textContent = "";
      });
    }
    function edit(row, focus = true) {
      if (drafts.has(kind) && !window.confirm("当前草稿尚未提交，确认替换输入内容？")) return;
      drafts.delete(kind);
      for (const [suffix, key, , type] of fields) {
        const value = row?.[key] ?? (typeof type === "object" ? Object.keys(type)[0] : "");
        control(suffix).value = type === "datetime-local" ? local(value) :
          Array.isArray(value) ? value.join("、") : String(value);
      }
      preview.textContent = "";
      byId("cc-mode-" + kind).textContent = row ? "编辑" + label + " · " + (row.name || row.title) : "新增" + label;
      if (focus) control(kind === "club" ? "name" : "title").focus?.();
    }
    function readDraft() {
      const item = {};
      for (const [suffix, key, , type] of fields) {
        const value = control(suffix).value.trim();
        if ((type === "id" || type === "number") && !value) continue;
        if (key.endsWith("_url") && value && !/^https:\/\/[^\s/]+/i.test(value)) throw new Error("链接仅支持 HTTPS");
        item[key] = type === "datetime-local" ? dateValue(value) : type === "number" ? Number(value) :
          type === "list" ? value.split(/[,，、]/).map(word => word.trim()).filter(Boolean) :
          key === "enabled" ? value === "true" : value;
      }
      if (!(item.title || item.name) || (single && !item.content)) throw new Error("请填写名称，公告还需填写正文");
      if (item.valid_from && item.valid_until && item.valid_from >= item.valid_until) throw new Error("生效时间必须早于截止时间");
      return item;
    }
    function describe(row) {
      const lines = [label + "预览 · " + school + " · 基于版本 " + catalog.version,
        (row.enabled === false ? "撤回隐藏" : "发布展示") + " · " + (row.campus_name || "全校"),
        "北京时间 " + (local(row.valid_from) || "不限") + " 至 " + (local(row.valid_until) || "不限")];
      for (const [, key, name, type] of fields) {
        if (["valid_from", "valid_until", "enabled", "campus_name", "id"].includes(key) || !row[key]) continue;
        const value = typeof type === "object" ? type[row[key]] : row[key];
        lines.push(name + "　" + (Array.isArray(value) ? value.join("、") : value));
      }
      return lines.join("\n");
    }
    async function submit(row, message, remove = false, fromForm = false) {
      if (busy) return notify("正在提交，请稍候。");
      if (!row) return;
      const affectsForm = fromForm || single || control("id").value === row.id;
      if (!fromForm && affectsForm && drafts.has(kind)) {
        return notify("本条内容还有未提交的输入，请先保存草稿或重新编辑后再操作。", true);
      }
      const info = describe(row);
      preview.textContent = info;
      if (!window.confirm((remove ? "确认永久删除此条内容？" : "确认按以下内容提交？") + "\n" + info)) return;
      busy = true;
      if (fromForm) drafts.delete(kind);
      if (!fromForm && affectsForm) for (const [suffix] of fields) control(suffix).disabled = true;
      const endpoint = remove ? url + "/" + encodeURIComponent(row.id) + "?school_id=" + encodeURIComponent(school) : url;
      const payload = single ? { school_id: school, bulletin: row } : { ...row, school_id: school };
      try {
        const { data, etag } = await apiFetch(endpoint, { method: remove ? "DELETE" : single ? "PUT" : "POST",
          headers: { "If-Match": tag }, body: JSON.stringify(remove ? {} : payload) },
          (reply, headers) => ({ data: reply.data, etag: headers.get("etag") }));
        if (data?.school_id !== school || data.version !== catalog.version + 1 || !etag || etag === tag) {
          throw new Error("版本回执不一致");
        }
        let saved = lookup(data, row.id);
        if (!single && !row.id) {
          const known = new Set(catalog[collection].map(item => item.id));
          const added = data[collection].filter(item => !known.has(item.id));
          if (added.length !== 1 || !added[0].id) throw new Error("新增编号不明确");
          saved = added[0];
        }
        if (remove ? saved : !saved) throw new Error("条目回执不一致");

        // 只推进本次确认的目录版本，不自动读取并覆盖其他维护者的变更。
        tag = etag;
        panel.dataset.etag = tag;
        Object.assign(catalog, data);
        byId("cc-version").textContent = "校园内容 · " + school + " · 版本 " + data.version;
        byId("cc-updated").textContent = "更新时间（北京时间） " + local(data.updated_at).replace("T", " ");
        const card = byId("cc-card-" + kind + "-" + (single ? "bulletin" : row.id || saved.id));
        if (card) card.textContent = (row.name || row.title) + " · " + message + "，刷新后显示最新操作。";
        if (affectsForm && !drafts.has(kind)) edit(saved, false);
        // 在途输入继续保留，新增时只补回编号，后续保存仍然编辑同一条。
        else if (fromForm && !single) {
          control("id").value = saved.id;
          byId("cc-mode-" + kind).textContent = "编辑" + label + " · " + (saved.name || saved.title);
        }
        notify(message + " · 已提交版本 " + data.version + (drafts.size ? "。其他草稿已保留，可继续保存。" : "。"));
        setTimeout(() => {
          if (!busy && !drafts.size && catalog.version === data.version) window.location.reload();
        }, 650);
      } catch (error) {
        if (fromForm) drafts.add(kind);
        const conflict = error.status === 412 || error.status === 428;
        const reason = conflict ? "版本已变化，请保留草稿并重新读取目录后核对。" :
          error.code === "SERVER_DRAINING" ? "服务正在停机维护，请稍后重试。" :
          error.status ? error.message : "未收到可靠回执，请先核实目录版本，勿重复提交。";
        notify(reason + " 当前输入已保留。", true);
      } finally {
        if (!fromForm && affectsForm) for (const [suffix] of fields) control(suffix).disabled = false;
        busy = false;
      }
    }
    function showDraft(save) {
      try {
        const draft = readDraft();
        preview.textContent = describe(draft);
        if (save) return submit(draft, single ? "横幅公告已更新" : label + "已保存", false, true);
      } catch (error) {
        preview.textContent = error.message;
        notify(error.message, true);
      }
    }
    byId("btn-preview-" + kind).addEventListener("click", () => showDraft(false));
    byId("btn-save-" + kind).addEventListener("click", () => showDraft(true));
    on("data-new-" + kind, () => edit(null));
    on("data-edit-" + kind, id => edit(lookup(catalog, id)));
    on("data-toggle-enable-" + kind, id => {
      const row = lookup(catalog, id);
      const enabled = row.enabled === false;
      return submit({ ...row, enabled }, label + (enabled ? "已重新发布" : "已隐藏"));
    });
    on("data-restore-" + kind, id => {
      const prior = lookup(previous, id);
      if (!prior) return;
      // 旧目录省略的范围表示全校、永久。恢复时显式清除后来增加的限制，普通编辑仍可局部更新。
      return submit({ campus_name: "", valid_from: null, valid_until: null, enabled: true, ...prior },
        label + "已恢复上版");
    });
    on("data-toggle-pin-" + kind, id => {
      const row = lookup(catalog, id);
      return submit({ ...row, pinned: !row.pinned }, label + (row.pinned ? "已取消置顶" : "已置顶"));
    });
    on("data-delete-" + kind, id => submit(lookup(catalog, id), label + "已删除", true));
  }
}
