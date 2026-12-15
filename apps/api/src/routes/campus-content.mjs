import { route } from "./route-table.mjs";
import { ContractError, DEFAULT_SCHOOL_ID } from "../../../../packages/contracts/src/index.mjs";
import { catalogETag } from "../../../../packages/db/src/campus-content.mjs";

export function canManageCampusContent(store, userId) {
  return store.getUserRoles(userId).some(role => role === "PLATFORM_OWNER" || role === "OPERATIONS_ADMIN");
}

// 到达同一目录中任意条目的生效或截止边界即切换缓存，不能只依赖固定过期秒数。
function publicCacheKey(catalog, nowMs) {
  let boundary = 0;
  for (const rows of [[catalog.bulletin], catalog.clubs, catalog.competitions, catalog.channels]) {
    for (const row of rows || []) {
      for (const value of [row?.valid_from, row?.valid_until]) {
        if (!value) continue;
        const instant = Date.parse(value);
        if (instant <= nowMs && instant > boundary) boundary = instant;
      }
    }
  }
  return [catalog.school_id, catalog.version, catalog.updated_at, boundary].join(":");
}

export function createCampusContentRoutes({ store, redisBuffer }) {
  const baseHeaders = { "cache-control": "no-store, no-cache, must-revalidate" };

  function adminCatalog({ auth, query, body, nowMs }) {
    if (!canManageCampusContent(store, auth.cloudUserId)) throw new ContractError("FORBIDDEN", "内容维护需要运营权限");
    const selected = query.get("school_id");
    const school = String(selected || body?.school_id || DEFAULT_SCHOOL_ID).trim().toLowerCase();
    if (!school) throw new ContractError("BAD_REQUEST", "学校标识不能为空");
    if (body?.school_id != null && school !== String(body.school_id).trim().toLowerCase()) {
      throw new ContractError("BAD_REQUEST", "学校范围不一致，请重新选择");
    }
    return store.getCampusContent(school, { includeDisabled: true, nowMs });
  }

  function reply(code, data) {
    return { status: 200, code, headers: { ...baseHeaders, etag: catalogETag(data) }, data };
  }

  // 从核对原版本到严格提交之间不等待缓存或网络。无条件请求仅兼容新增，不允许覆盖。
  async function write(request, code, method, collection, deleteId) {
    const { auth, body, headers, nowMs } = request;
    const before = adminCatalog(request);
    const id = String(body?.id ?? "").trim();
    const creates = collection && deleteId === undefined && !before[collection].some(item => item.id === id);
    const tags = Object.entries(headers).filter(([name]) => name.toLowerCase() === "if-match");
    if (!tags.length && !creates) throw new ContractError("BAD_REQUEST", "请先读取当前内容版本", undefined, 428);
    if (tags.length && (tags.length !== 1 || tags[0][1] !== catalogETag(before))) {
      throw new ContractError("CONFLICT", "内容已有新版本，请保留草稿并刷新核对", undefined, 412);
    }
    const updated = store[method](before.school_id, deleteId ?? body, auth.cloudUserId, nowMs);
    // 严格提交已完成，缓存故障不改变提交结果。读取端还要检查版本和有效期。
    try {
      await redisBuffer.invalidate("campus_content", publicCacheKey(before, nowMs));
      store.assertStorageWritable();
      const current = store.getCampusContent(before.school_id, { nowMs });
      const key = publicCacheKey(store.campusContent.get(before.school_id), nowMs);
      await redisBuffer.setAndWarm("campus_content", key, current, 120);
    } catch {
      // 读取时以持久目录为准。
    }
    return reply(code, updated);
  }

  return [
    route("GET", "/api/v1/campus-content", "getCampusContent", "public", async ({ query, nowMs }) => {
      const school = (query.get("school_id") || DEFAULT_SCHOOL_ID).trim().toLowerCase();
      const campusName = (query.get("campus_name") || "").trim();
      const read = () => {
        store.assertStorageWritable();
        return store.getCampusContent(school, { nowMs, campusName });
      };
      if (!school) throw new ContractError("BAD_REQUEST", "学校标识不能为空");
      // 校区投影不能共用全校的缓存。未登记的学校先由存储层核实，不为任意参数创建缓存。
      const source = store.campusContent.get(school);
      if (!campusName && source && Array.isArray(source.competitions)) {
        try {
          const key = publicCacheKey(source, nowMs);
          const { value, cacheStatus } = await redisBuffer.getOrCompute("campus_content", key, 120, async () => read());
          store.assertStorageWritable();
          if (source === store.campusContent.get(school) && value?.school_id === school && value.version === source.version) {
            return { status: 200, code: "CAMPUS_CONTENT_OK", data: value,
              headers: { ...baseHeaders, "x-cache": cacheStatus } };
          }
        } catch (error) {
          if (error instanceof ContractError) throw error;
        }
      }
      return { status: 200, code: "CAMPUS_CONTENT_OK", data: read(), headers: { ...baseHeaders, "x-cache": "BYPASS" } };
    }),
    route("GET", "/api/v1/admin/campus-content", "getAdminCampusContent", "bearer_admin", async request =>
      reply("ADMIN_CAMPUS_CONTENT_OK", adminCatalog(request))),
    route("PUT", "/api/v1/admin/campus-content", "updateAdminCampusContent", "bearer_admin", async request =>
      write(request, "CAMPUS_CONTENT_UPDATED", "updateCampusContent")),
    route("POST", "/api/v1/admin/campus-content/channels", "upsertAdminCampusChannel", "bearer_admin", async request =>
      write(request, "CAMPUS_CHANNEL_UPSERTED", "upsertCampusChannel", "channels")),
    route("DELETE", "/api/v1/admin/campus-content/channels/{channelId}", "deleteAdminCampusChannel", "bearer_admin", async request =>
      write(request, "CAMPUS_CHANNEL_DELETED", "deleteCampusChannel", "channels", request.params.channelId)),
    route("POST", "/api/v1/admin/campus-content/clubs", "upsertAdminCampusClub", "bearer_admin", async request =>
      write(request, "CAMPUS_CLUB_UPSERTED", "upsertCampusClub", "clubs")),
    route("DELETE", "/api/v1/admin/campus-content/clubs/{clubId}", "deleteAdminCampusClub", "bearer_admin", async request =>
      write(request, "CAMPUS_CLUB_DELETED", "deleteCampusClub", "clubs", request.params.clubId)),
    route("POST", "/api/v1/admin/campus-content/competitions", "upsertAdminCampusCompetition", "bearer_admin", async request =>
      write(request, "CAMPUS_COMPETITION_UPSERTED", "upsertCampusCompetition", "competitions")),
    route("DELETE", "/api/v1/admin/campus-content/competitions/{competitionId}", "deleteAdminCampusCompetition", "bearer_admin", async request =>
      write(request, "CAMPUS_COMPETITION_DELETED", "deleteCampusCompetition", "competitions", request.params.competitionId))
  ];
}
