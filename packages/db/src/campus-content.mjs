import crypto from "node:crypto";
import { ContractError } from "../../contracts/src/index.mjs";

const CLUB_CATEGORY_LABELS = {
  TECH_INNOVATION: "科技创新",
  ACADEMIC_CULTURE: "学术文化",
  ART_PERFORMANCE: "文艺展演",
  SPORTS_FITNESS: "体育竞技",
  VOLUNTEER_ORG: "志愿与组织"
};

const COMPETITION_CATEGORY_LABELS = {
  ALGO_PROGRAMMING: "算法与程序设计",
  ELECTRONICS_ROBO: "电子与机器人硬件",
  MATH_MODELING: "数学建模与数据分析",
  INNOVATION_ENTREPRENEURSHIP: "创新创业",
  CYBER_SECURITY_AI: "网安与人工智能",
  DIGITAL_MEDIA_ART: "数媒创意与外语综合"
};

const collections = ["channels", "clubs", "competitions"];

function invalid(message) {
  throw new ContractError("BAD_REQUEST", message);
}

function instant(value) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    invalid("有效期须包含日期、时间及明确的时区");
  }
  const ms = Date.parse(value);
  const day = value.slice(0, 10);
  if (!Number.isFinite(ms) || new Date(day).toISOString().slice(0, 10) !== day) invalid("有效期不是有效日期");
  return new Date(ms).toISOString();
}

function scope(input, prev, nowMs) {
  const field = name => Object.hasOwn(input, name) ? input[name] : prev[name];
  const campus = field("campus_name") ?? "";
  const enabled = field("enabled") === undefined ? true : field("enabled");
  if (typeof campus !== "string" || campus.trim().length > 80) invalid("请核对校区名称");
  if (typeof enabled !== "boolean") invalid("发布状态无效");
  const from = instant(field("valid_from"));
  const until = instant(field("valid_until"));
  if (from && until && Date.parse(from) >= Date.parse(until)) invalid("生效时间必须早于截止时间");
  if (enabled && until && Date.parse(until) <= nowMs) invalid("内容已过期，请调整有效期后再发布");
  return { campus_name: campus.trim(), valid_from: from, valid_until: until, enabled };
}

export function publicCampusContent(catalog, nowMs, campusName = "") {
  const visible = entry => entry && entry.enabled !== false &&
    (!campusName || !entry.campus_name || entry.campus_name === campusName) &&
    (!entry.valid_from || Date.parse(entry.valid_from) <= nowMs) &&
    (!entry.valid_until || nowMs < Date.parse(entry.valid_until));
  const { updated_by, ...result } = catalog;
  for (const name of collections) result[name] = catalog[name].filter(visible);
  if (!visible(catalog.bulletin)) {
    result.bulletin = { enabled: false, title: "", content: "", tag: "", action_url: "" };
  }
  return result;
}

export function catalogETag(catalog) {
  return '"campus-' + catalog.school_id + '-' + catalog.version + '"';
}

function bulletinItem(store, input, prev) {
  return {
    title: String(input.title ?? prev.title ?? "").trim(),
    content: String(input.content ?? prev.content ?? "").trim(),
    tag: String(input.tag ?? prev.tag ?? "云端同步").trim() || "云端同步",
    action_url: store.sanitizeSafeHttpsUrl(input.action_url ?? prev.action_url)
  };
}

function channelItem(store, input, prev, id, index, nowIso) {
  const nextItem = {
    ...prev, id,
    title: String(input.title ?? prev.title ?? "").trim(),
    subtitle: String(input.subtitle ?? prev.subtitle ?? "").trim(),
    tag_label: String(input.tag_label ?? input.tagLabel ?? prev.tag_label ?? "频道").trim() || "频道",
    invite_url: store.sanitizeSafeHttpsUrl(
      input.invite_url ?? input.defaultInviteUrl ?? prev.invite_url ?? "",
      "https://pd.qq.com/s/hautcampus"
    ),
    channel_number_hint:
      String(input.channel_number_hint ?? input.channelNumberHint ?? prev.channel_number_hint ?? "点击加入").trim() ||
      "点击加入",
    pinned: input.pinned !== undefined ? Boolean(input.pinned) : Boolean(prev.pinned),
    sort_order: Number(input.sort_order ?? input.sortOrder ?? prev.sort_order ?? (index + 1) * 10) || 100,
    updated_at: nowIso
  };
  if (!nextItem.title) {
    throw new ContractError("BAD_REQUEST", "频道名称不能为空");
  }
  return nextItem;
}

function clubItem(store, input, prev, id, index, nowIso) {
  const rawCat = String(input.category ?? prev.category ?? "VOLUNTEER_ORG").trim().toUpperCase();
  const category = CLUB_CATEGORY_LABELS[rawCat] ? rawCat : "VOLUNTEER_ORG";
  const highlightsRaw = input.highlights !== undefined ? input.highlights : prev.highlights || [];
  const highlights = Array.isArray(highlightsRaw)
    ? highlightsRaw.map((x) => String(x).trim()).filter(Boolean)
    : String(highlightsRaw || "")
        .split(/[,，、|/]/)
        .map((x) => x.trim())
        .filter(Boolean);
  const nextItem = {
    ...prev, id,
    name: String(input.name ?? prev.name ?? "").trim(),
    category,
    category_label: CLUB_CATEGORY_LABELS[category] || "志愿与组织",
    affiliated_unit: String(input.affiliated_unit ?? input.affiliatedUnit ?? prev.affiliated_unit ?? "校团委").trim() || "校团委",
    activity_venue: String(input.activity_venue ?? input.activityVenue ?? prev.activity_venue ?? "大学生活动中心").trim() || "大学生活动中心",
    summary: String(input.summary ?? prev.summary ?? "").trim(),
    qq_group_number: String(input.qq_group_number ?? input.qqGroupNumber ?? prev.qq_group_number ?? "").trim(),
    highlights,
    pinned: input.pinned !== undefined ? Boolean(input.pinned) : Boolean(prev.pinned),
    sort_order: Number(input.sort_order ?? input.sortOrder ?? prev.sort_order ?? (index + 1) * 10) || 100,
    updated_at: nowIso
  };
  if (!nextItem.name) {
    throw new ContractError("BAD_REQUEST", "社团名称不能为空");
  }
  return nextItem;
}

function competitionItem(store, input, prev, id, index, nowIso) {
  const rawCat = String(input.category ?? prev.category ?? "INNOVATION_ENTREPRENEURSHIP").trim().toUpperCase();
  const category = COMPETITION_CATEGORY_LABELS[rawCat] ? rawCat : "INNOVATION_ENTREPRENEURSHIP";
  const tracksRaw = input.recommended_major_tracks ?? input.recommendedMajorTracks ?? prev.recommended_major_tracks ?? ["ALL_MAJORS"];
  const recommended_major_tracks = Array.isArray(tracksRaw)
    ? tracksRaw.map((x) => String(x).trim().toUpperCase()).filter(Boolean)
    : String(tracksRaw || "ALL_MAJORS")
        .split(/[,，、|/]/)
        .map((x) => x.trim().toUpperCase())
        .filter(Boolean);
  const tagsRaw = input.interest_tags ?? input.interestTags ?? prev.interest_tags ?? [];
  const interest_tags = Array.isArray(tagsRaw)
    ? tagsRaw.map((x) => String(x).trim()).filter(Boolean)
    : String(tagsRaw || "")
        .split(/[,，、|/]/)
        .map((x) => x.trim())
        .filter(Boolean);

  const title = String(input.title ?? input.name ?? prev.title ?? "").trim();
  if (!title) {
    throw new ContractError("BAD_REQUEST", "竞赛名称不能为空");
  }
  const nextItem = {
    ...prev, id,
    title,
    short_title: String(input.short_title ?? input.shortTitle ?? prev.short_title ?? title).trim() || title,
    tier_badge: String(input.tier_badge ?? input.tierBadge ?? prev.tier_badge ?? "").trim() || "级别待核实",
    category,
    category_label: COMPETITION_CATEGORY_LABELS[category] || "创新创业与双创孵化",
    recommended_major_tracks: recommended_major_tracks.length > 0 ? recommended_major_tracks : ["ALL_MAJORS"],
    interest_tags,
    organizer: String(input.organizer ?? prev.organizer ?? "").trim(),
    haut_host_college: String(input.haut_host_college ?? input.hautHostCollege ?? prev.haut_host_college ?? "").trim(),
    registration_window: String(input.registration_window ?? input.registrationWindow ?? prev.registration_window ?? "关注赛事官网通知").trim(),
    team_mode: String(input.team_mode ?? input.teamMode ?? prev.team_mode ?? "1–5人组队").trim(),
    difficulty_label: String(input.difficulty_label ?? input.difficultyLabel ?? prev.difficulty_label ?? "大一友好").trim(),
    beginner_friendly: input.beginner_friendly !== undefined ? Boolean(input.beginner_friendly) : prev.beginner_friendly !== false,
    summary: String(input.summary ?? prev.summary ?? "").trim(),
    skill_roadmap: String(input.skill_roadmap ?? input.skillRoadmap ?? prev.skill_roadmap ?? "").trim(),
    official_website_url: store.sanitizeSafeHttpsUrl(
      input.official_website_url ?? input.officialWebsiteUrl ?? prev.official_website_url ?? "",
      "https://cy.ncss.cn"
    ),
    partner_club_id: String(input.partner_club_id ?? input.partnerClubId ?? prev.partner_club_id ?? "").trim(),
    partner_club_name: String(input.partner_club_name ?? input.partnerClubName ?? prev.partner_club_name ?? "").trim(),
    partner_club_qq: String(input.partner_club_qq ?? input.partnerClubQq ?? prev.partner_club_qq ?? "").trim(),
    pinned: input.pinned !== undefined ? Boolean(input.pinned) : Boolean(prev.pinned),
    sort_order: Number(input.sort_order ?? input.sortOrder ?? prev.sort_order ?? (index + 1) * 10) || 100,
    updated_at: nowIso
  };
  return nextItem;
}


const normalize = { clubs: clubItem, channels: channelItem, competitions: competitionItem };
const resource = { clubs: "club", channels: "channel", competitions: "competition" };

function checkObject(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid("内容格式无效");
}

function normalizeEntry(store, kind, input, prev, index, nowMs) {
  checkObject(input);
  const id = String(input.id ?? "").trim() || resource[kind] + "_" + crypto.randomUUID();
  if (id.length > 160 || /[\s/?#]/.test(id)) invalid("内容编号无效");
  const item = normalize[kind](store, input, prev, id, index, new Date(nowMs).toISOString());
  return { ...item, ...scope(input, prev, nowMs) };
}

// 只留每项的上一版供运营恢复。历史内容不会进入公开目录、移动同步或后台接口的普通条目。
export function writeCampusContent(store, schoolId, { collection, payload, deleteId, actorRef, nowMs }) {
  store.assertStorageWritable();
  const next = store.getCampusContent(schoolId, { includeDisabled: true, nowMs });
  const key = next.school_id;
  const previous = store.campusContent.get(key);
  const history = { ...previous.previous_content };
  let changedId;
  if (collection) {
    const rows = next[collection];
    if (deleteId === undefined) checkObject(payload);
    const id = String(deleteId ?? payload?.id ?? "").trim();
    const index = rows.findIndex(item => item.id === id);
    const old = rows[index];
    if (deleteId !== undefined) {
      if (!old) throw new ContractError("NOT_FOUND", "该条目已删除，请刷新目录");
      rows.splice(index, 1);
      history[collection] = (history[collection] || []).filter(item => item.id !== id);
      changedId = id;
    } else {
      const entry = normalizeEntry(store, collection, payload, old || {}, old ? index : rows.length, nowMs);
      changedId = entry.id;
      if (!old) rows.push(entry);
      else {
        history[collection] = [...(history[collection] || []).filter(item => item.id !== id), old];
        rows[index] = entry;
      }
    }
  } else {
    checkObject(payload);
    if (!["bulletin", ...collections].some(name => Object.hasOwn(payload, name))) invalid("未提供需要更新的内容");
    if (Object.hasOwn(payload, "bulletin")) {
      const input = payload.bulletin;
      checkObject(input);
      const old = next.bulletin;
      next.bulletin = { ...bulletinItem(store, input, old), ...scope(input, old, nowMs) };
      if (next.bulletin.enabled && (!next.bulletin.title || !next.bulletin.content)) invalid("请填写公告标题和正文");
      history.bulletin = old;
    }
    for (const kind of collections) {
      if (!Object.hasOwn(payload, kind)) continue;
      if (!Array.isArray(payload[kind])) invalid("内容列表格式无效");
      const old = new Map(next[kind].map(item => [item.id, item]));
      const seen = new Set();
      next[kind] = payload[kind].map((input, index) => {
        const id = String(input?.id ?? "").trim();
        if (id && seen.has(id)) invalid("同一列表中存在重复编号");
        seen.add(id);
        return normalizeEntry(store, kind, input, old.get(id) || {}, index, nowMs);
      });
      history[kind] = [...old.values()].filter(item => seen.has(item.id));
    }
  }
  next.version++;
  next.updated_at = new Date(nowMs).toISOString();
  next.updated_by = actorRef;
  const audits = store.auditEvents.slice();
  const kind = collection ? "campus_" + resource[collection] : "campus_content";
  const action = !collection ? "UPDATE_CAMPUS_CONTENT" : (deleteId === undefined ? "UPSERT_" : "DELETE_") + kind.toUpperCase();
  try {
    store.campusContent.set(key, { ...next, previous_content: history });
    store.recordAudit({ actor_kind: "ADMIN", actor_ref: actorRef, action, resource_kind: kind,
      resource_ref: changedId || key, outcome: "SUCCESS", detail: { school_id: key, version: next.version } });
    store.flushSnapshotStrictSync();
  } catch (error) {
    if (!error.commitPublished && error.code !== "STORAGE_COMMIT_UNKNOWN") {
      store.campusContent.set(key, previous);
      store.auditEvents.splice(0, store.auditEvents.length, ...audits);
    }
    throw error;
  }
  return store.getCampusContent(key, { includeDisabled: true, nowMs });
}
