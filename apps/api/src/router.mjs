import { pluginCenterRows } from "../../console/src/plugin-center.mjs";
import { jobReport, operationSummary } from "./operations-view.mjs";
import { orderStatement } from "./order-statement.mjs";
import { accountSupport, supportViewer } from "./account-support.mjs";
import { canManageCampusContent } from "./routes/campus-content.mjs";
import { catalogETag } from "../../../packages/db/src/campus-content.mjs";
import http from "node:http";
import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import {
  REPO_ROOT,
  ContractError,
  DEFAULT_SCHOOL_ID,
  generateRequestId,
  okEnvelope,
  errorEnvelope,
  parseJsonWithNumberLiterals,
  copyJsonNumberLiteralMetadata
} from "../../../packages/contracts/src/index.mjs";
import {
  parsePluginManifestSource,
  RUNTIME_VALIDATION_CODES
} from "../../../contracts/validation/plugin-extension-v2.mjs";
import {
  renderConsoleHtml,
  renderMobileCallbackHtml,
  renderLoginRecoveryHtml,
  CONSOLE_UI_VERSION
} from "../../console/src/main.mjs";

import { auditReport, canReadAudit } from "./audit-view.mjs";
import { orderWithRefundAmount } from "./routes/me.mjs";
import { MOMENTS_CLAIM_PATH } from "./routes/moments-claim.mjs";

export function compileRoutePattern(pathTemplate) {
  const paramNames = [];
  const regexSource =
    "^" +
    pathTemplate.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name) => {
      paramNames.push(name);
      // 原有认领页读取 /claim/ 之后的完整尾部，包括空尾部。
      return pathTemplate === MOMENTS_CLAIM_PATH ? "(.*)" : "([^/]+)";
    }) +
    "$";
  return {
    regex: new RegExp(regexSource),
    paramNames
  };
}

function compileRouteTable(routeTable, label) {
  if (!Array.isArray(routeTable)) {
    throw new Error(label + " route table must be an array");
  }
  const seenKeys = new Set();
  const seenOperations = new Set();
  return routeTable.map((routeDef, index) => {
    const keys = Object.keys(routeDef || {}).sort();
    const expected = ["auth", "handler", "method", "operationId", "path"];
    if (keys.join(",") !== expected.join(",")) {
      throw new Error(label + " route " + index + " must have exactly {method,path,operationId,handler,auth}");
    }
    for (const field of ["method", "path", "operationId", "auth"]) {
      if (typeof routeDef[field] !== "string" || routeDef[field].length === 0) {
        throw new Error(label + " route " + index + " has invalid " + field);
      }
    }
    if (typeof routeDef.handler !== "function") {
      throw new Error(label + " route " + index + " handler must be a function");
    }
    const method = routeDef.method.toUpperCase();
    const key = method + " " + routeDef.path;
    if (seenKeys.has(key)) throw new Error("Duplicate " + label + " route: " + key);
    if (seenOperations.has(routeDef.operationId)) {
      throw new Error("Duplicate " + label + " operationId: " + routeDef.operationId);
    }
    seenKeys.add(key);
    seenOperations.add(routeDef.operationId);
    const { regex, paramNames } = compileRoutePattern(routeDef.path);
    return {
      method,
      path: routeDef.path,
      operationId: routeDef.operationId,
      handler: routeDef.handler,
      auth: routeDef.auth,
      strictJson: routeDef.handler.strictJson === true,
      regex,
      paramNames
    };
  });
}

function publicRoute(routeDef) {
  return {
    method: routeDef.method,
    path: routeDef.path,
    operationId: routeDef.operationId,
    auth: routeDef.auth
  };
}

function normalizeHandlerSource(handler) {
  const lines = String(handler)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/u, ""));
  const continuationIndents = lines
    .slice(1)
    .filter((line) => line.trim().length > 0)
    .map((line) => line.match(/^\s*/u)[0].length);
  const commonIndent = continuationIndents.length > 0 ? Math.min(...continuationIndents) : 0;
  return lines
    .map((line, index) => {
      if (index === 0) return line.trim();
      if (!line.trim()) return "";
      return line.slice(Math.min(commonIndent, line.length)).trimEnd();
    })
    .join("\n")
    .trim();
}

function canonicalRouteBehaviorEntry(routeDef) {
  return {
    method: routeDef.method,
    path: routeDef.path,
    operationId: routeDef.operationId,
    auth: routeDef.auth,
    handler_source: normalizeHandlerSource(routeDef.handler)
  };
}

export function createCampusRouter(ctx, { coreRoutes: coreRouteTable = [], extensionRoutes: extensionRouteTable = [], reservedRoutes: reservedRouteTable = [] } = {}) {
  const {
    store,
    financeBridge,
    financeService,
    identity,
    redisBuffer,
    trustProxyHeaders,
    extractBearer,
    isAdminOrOperatorAuth,
    syncE2ee
  } = ctx;
  const routes = compileRouteTable(coreRouteTable, "core");
  const pluginInstallRoute = routes.find((route) => route.operationId === "installSignedPlugin");
  const extensionRoutes = compileRouteTable(extensionRouteTable, "extension");
  const claimRoute = extensionRoutes.find((route) => route.path === MOMENTS_CLAIM_PATH && route.method === "GET");
  const reservedRoutes = compileRouteTable(reservedRouteTable, "reserved");
  const reservedRouteSet = new Set(reservedRoutes);

  const SECURITY_HEADERS = {
    "strict-transport-security": "max-age=31536000; includeSubDomains",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer"
  };

  // Console page perf: never block page render on the SSO finance-matrix call.
  // This cache is intentionally created inside createCampusRouter so every app
  // instance receives independent mutable state.
  const financeMatrixCache = { atMs: 0, data: null, inFlight: null };
  const FINANCE_MATRIX_TTL_MS = 60_000;
  function getFinanceMatrixCached(nowMs = Date.now()) {
    const fresh =
      financeMatrixCache.data !== null && nowMs - financeMatrixCache.atMs < FINANCE_MATRIX_TTL_MS;
    if (!fresh && !financeMatrixCache.inFlight) {
      financeMatrixCache.inFlight = financeBridge
        .getSiteFinanceMatrix()
        .then((d) => {
          if (d && typeof d === "object") {
            financeMatrixCache.data = d;
            financeMatrixCache.atMs = Date.now();
          }
        })
        .catch(() => {})
        .finally(() => {
          financeMatrixCache.inFlight = null;
        });
    }
    return financeMatrixCache.data;
  }

  // Short-lived per-view payload memo and static asset cache are per-app router state.
  const consoleViewDataMemo = new Map();
  const CONSOLE_VIEW_MEMO_MS = 1_500;
  const staticAssetCache = new Map();

  function setDraining(value) {
    ctx.drainState.isDraining = Boolean(value);
  }

  // Unified task lifecycle registry (S1): EVERY kind of in-flight work is
  // registered — HTTP mutations, scheduler scans, finance retry batches —
  // so graceful shutdown can actually wait for the real work, not just the
  // HTTP subset.
  function isDraining() {
    return Boolean(ctx.drainState?.isDraining);
  }
  const lifecycleTasks = new Map(); // kind -> Set<taskId>
  let lifecycleSeq = 0;
  function registerLifecycleTask(kind) {
    const id = ++lifecycleSeq;
    const k = String(kind || "task");
    if (!lifecycleTasks.has(k)) lifecycleTasks.set(k, new Set());
    lifecycleTasks.get(k).add(id);
    return { kind: k, id };
  }
  function unregisterLifecycleTask(token) {
    const set = lifecycleTasks.get(token?.kind);
    if (set) {
      set.delete(token.id);
      if (set.size === 0) lifecycleTasks.delete(token.kind);
    }
  }
  function lifecycleTaskCounts() {
    const counts = {};
    for (const [kind, set] of lifecycleTasks) counts[kind] = set.size;
    return counts;
  }

  function estimateInjectBodyBytes(value) {
    if (value === undefined || value === null) return 0;
    try {
      return Buffer.byteLength(JSON.stringify(value), "utf8");
    } catch {
      return 1;
    }
  }

  function protocolBodyErrorResponse(status, code, message, requestId) {
    return {
      status,
      headers: {
        ...SECURITY_HEADERS,
        "content-type": "application/json; charset=utf-8",
        "x-request-id": requestId
      },
      body: {
        ok: false,
        code,
        request_id: requestId,
        error: { code, message }
      }
    };
  }

  async function inject({
    method = "GET",
    url = "/healthz",
    headers = {},
    body = undefined,
    rawPluginInstallBody = undefined,
    bodyBytes = null,
    bodyParseError = null,
    bodyTooLarge = false,
    bodyTooLargeLimitBytes = MAX_HTTP_BODY_BYTES,
    nowMs = undefined,
    remoteAddr = null
  }) {
    const enteredAt = Date.now();
    nowMs ??= enteredAt;
    const effectiveBodyBytes = Number.isSafeInteger(bodyBytes) && bodyBytes >= 0
      ? bodyBytes
      : estimateInjectBodyBytes(body);
    const requestId = generateRequestId(headers["x-request-id"] || headers["X-Request-Id"]);
    const upperMethodEarly = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
    // Graceful shutdown fence: once draining, refuse new mutating work with a
    // retryable 503 — clients see an honest state, never a half-applied write.
    if (isDraining() && upperMethodEarly !== "GET") {
      return {
        status: 503,
        headers: { "retry-after": "2" },
        body: {
          ok: false,
          code: "SERVER_DRAINING",
          request_id: requestId,
          error: { code: "SERVER_DRAINING", message: "服务正在停机维护，请稍后重试" }
        }
      };
    }
    let httpTask = null;
    let requestPathname = null;
    if (upperMethodEarly !== "GET") httpTask = registerLifecycleTask("http");
    try {
      store.recoverDurabilitySync?.();
      store.assertStorageWritable?.();
      const parsedUrl = new URL(url, "http://localhost");
      const pathname = parsedUrl.pathname;
      requestPathname = pathname;
      const upperMethod = upperMethodEarly;

      // Static assets copied 1:1 from xpeach-sso (/static/app.css, /static/app.js, /static/xpeach-logo.png)
      // In-memory buffer cache (5s stat freshness) + weak ETag so repeat loads
      // skip disk I/O and unchanged assets answer 304 instead of re-downloading.
      if (upperMethod === "GET" && (pathname.startsWith("/static/") || pathname === "/favicon.ico")) {
        const staticDir = path.join(REPO_ROOT, "apps/console/public/static");
        const fileName =
          pathname === "/favicon.ico"
            ? "xpeach-logo.png"
            : path.basename(pathname);
        const filePath = path.join(staticDir, fileName);
        let asset = staticAssetCache.get(filePath);
        if (!asset || nowMs - asset.atMs > 5_000) {
          const st = fs.statSync(filePath, { throwIfNoEntry: false });
          if (!st?.isFile()) {
            staticAssetCache.delete(filePath);
            asset = null;
          } else {
            const ext = path.extname(fileName).toLowerCase();
            asset = {
              buf: fs.readFileSync(filePath),
              etag: `W/"${st.size}-${Math.trunc(st.mtimeMs)}"`,
              mime:
                ext === ".css"
                  ? "text/css; charset=utf-8"
                  : ext === ".js"
                    ? "application/javascript; charset=utf-8"
                    : ext === ".png"
                      ? "image/png"
                      : "application/octet-stream",
              atMs: nowMs
            };
            staticAssetCache.set(filePath, asset);
          }
        }
        if (asset) {
          if (
            headers?.["if-none-match"] === asset.etag ||
            headers?.["If-None-Match"] === asset.etag
          ) {
            return {
              status: 304,
              headers: { etag: asset.etag, "cache-control": "public, max-age=3600" },
              rawBody: "",
              body: okEnvelope("STATIC_ASSET_NOT_MODIFIED", { file: fileName }, requestId)
            };
          }
          return {
            status: 200,
            headers: {
              "content-type": asset.mime,
              etag: asset.etag,
              "cache-control": "public, max-age=3600",
              "x-request-id": requestId
            },
            rawBody: asset.buf,
            body: okEnvelope("STATIC_ASSET_OK", { file: fileName }, requestId)
          };
        }
      }

      const webConsoleRoutes = new Map([
        ["/", "reservations"],
        ["/reservations", "reservations"],
        ["/console", "console"],
        ["/console/users", "users"],
        ["/console/jobs", "jobs"],
        ["/console/orders", "orders"],
        ["/console/audit", "audit"],
        ["/console/schools", "schools"],
        ["/console/plugins", "plugins"],
        ["/console/content", "content"]
      ]);
      const retiredConsoleRoutes = new Set(["/community", "/parcels"]);
      const portalAliasRoutes = new Set(["/portal", "/orders"]);

      const consolePathname =
        pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;

      if (upperMethod === "GET" && portalAliasRoutes.has(consolePathname)) {
        return {
          status: 302,
          headers: { Location: "/reservations", "cache-control": "no-store", "x-request-id": requestId },
          rawBody: "",
          body: okEnvelope("PORTAL_ROUTE_REDIRECT", { to: "/reservations" }, requestId)
        };
      }

      if (upperMethod === "GET" && retiredConsoleRoutes.has(consolePathname)) {
        return {
          status: 302,
          headers: { Location: "/console", "cache-control": "no-store", "x-request-id": requestId },
          rawBody: "",
          body: okEnvelope("CONSOLE_ROUTE_RETIRED", { to: "/console" }, requestId)
        };
      }

      if (upperMethod === "GET" && webConsoleRoutes.has(consolePathname)) {
        const activeNav = webConsoleRoutes.get(consolePathname);
        const isPortalRoute = activeNav === "reservations";
        // Stage-nav version handshake: a cached page holding an older
        // UI_ASSET_VERSION must full-reload instead of partial-swapping
        // markup built for a different JS/CSS bundle.
        const stageNavVersion = headers?.["x-stage-nav"] || headers?.["X-Stage-Nav"];
        if (stageNavVersion && stageNavVersion !== CONSOLE_UI_VERSION) {
          return {
            status: 200,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store",
              "x-request-id": requestId
            },
            rawBody: JSON.stringify({
              ok: false,
              code: "UI_VERSION_STALE",
              reload: true,
              version: CONSOLE_UI_VERSION
            }),
            body: okEnvelope("UI_VERSION_STALE", { reload: true }, requestId)
          };
        }
        const rawCookieAuth = identity.verifyWebSessionCookie(
          headers?.cookie || headers?.Cookie || "",
          nowMs
        );
        const viewer = supportViewer(store, identity, rawCookieAuth, nowMs);
        const support = activeNav === "users" && viewer
          ? accountSupport(store, syncE2ee, viewer, parsedUrl.searchParams, nowMs) : null;
        if (activeNav === "users" && rawCookieAuth && !support) {
          // 同一拒绝响应覆盖无角色、目标未授权及不存在，避免泄露账号是否存在。
          const denied = errorEnvelope(new ContractError("FORBIDDEN", "当前账号无权查看此支持记录"), requestId);
          return {
            status: denied.httpStatus,
            headers: { ...SECURITY_HEADERS, "content-type": "text/html; charset=utf-8",
              "cache-control": "no-store", "referrer-policy": "no-referrer", "x-request-id": requestId },
            rawBody: '<!doctype html><html lang="zh-CN"><title>无权访问</title><main>当前账号无权查看此支持记录。<a href="/reservations">返回工作台</a></main></html>',
            body: denied.body
          };
        }
        const isCookieAdmin = Boolean(
          rawCookieAuth && store.hasAdminAccess?.(rawCookieAuth.cloudUserId)
        );
        const canOperatePlugins = isCookieAdmin && store.getUserRoles(rawCookieAuth.cloudUserId)
          .some(role => role === "PLATFORM_OWNER" || role === "OPERATIONS_ADMIN");
        if (activeNav === "plugins" && isCookieAdmin && !canOperatePlugins) {
          return {
            status: 403,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
            rawBody: "当前账号没有扩展运营权限。",
            body: errorEnvelope(new ContractError("FORBIDDEN", "当前账号没有扩展运营权限。"), requestId)
          };
        }
        const canViewFinance = isCookieAdmin && store.getUserRoles(rawCookieAuth.cloudUserId)
          .some(role => role === "PLATFORM_OWNER" || role === "FINANCE_OPERATOR");
        const canEditContent = isCookieAdmin && canManageCampusContent(store, rawCookieAuth.cloudUserId);
        if (activeNav === "content" && isCookieAdmin && !canEditContent) {
          throw new ContractError("FORBIDDEN", "内容维护需要运营权限");
        }
        const financeDenied = activeNav === "orders" && !canViewFinance;
        const cookieAuth = isPortalRoute
          ? rawCookieAuth
          : isCookieAdmin && !financeDenied
            ? rawCookieAuth
            : null;
        const canViewAudit = isCookieAdmin && canReadAudit(store.getUserRoles(rawCookieAuth.cloudUserId));
        if (activeNav === "audit" && isCookieAdmin && !canViewAudit) {
          const denied = errorEnvelope(new ContractError("FORBIDDEN", "当前账号没有审计查看权限"), requestId);
          return {
            status: denied.httpStatus, body: denied.body,
            headers: { ...SECURITY_HEADERS, "cache-control": "no-store", "content-type": "text/html; charset=utf-8" },
            rawBody: '<!doctype html><html lang="zh-CN"><title>无权访问</title><main>当前账号没有审计查看权限。<a href="/console">返回总览</a></main></html>'
          };
        }
        const referer = String(headers?.referer || headers?.Referer || "");
        let isTrustedSsoReferer = false;
        if (referer) {
          try {
            const parsedRef = new URL(referer);
            isTrustedSsoReferer =
              parsedRef.protocol === "https:" && parsedRef.hostname === "sso.xpeach.codes";
          } catch {
            isTrustedSsoReferer = false;
          }
        }
        if (
          !cookieAuth &&
          !(rawCookieAuth && !isPortalRoute) &&
          isTrustedSsoReferer &&
          !parsedUrl.searchParams.has("web_ticket") &&
          !parsedUrl.searchParams.has("code")
        ) {
          const webTxn = identity.startWebTransaction(
            {
              returnTo: isPortalRoute ? "/reservations" : pathname,
              flowKind: isPortalRoute ? "WEB_PORTAL" : "WEB_CONSOLE"
            },
            nowMs
          );
          return {
            status: 302,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "x-request-id": requestId,
              Location: webTxn.redirect_url
            },
            rawBody: "",
            body: okEnvelope("WEB_OIDC_AUTO_REDIRECT", webTxn, requestId)
          };
        }

        let consoleCtx = {
          activeNav,
          authLandingMode: isPortalRoute ? "portal" : "console",
          financeDenied: isCookieAdmin && financeDenied,
          nonAdminBlocked: Boolean(!isPortalRoute && rawCookieAuth && (!isCookieAdmin || financeDenied)),
          pricingMicropeach: store.pricingMicropeach,
          campusContent: store.getCampusContent(DEFAULT_SCHOOL_ID, { nowMs })
        };
        if (support) {
          // 仅具有支持角色时可经本人工作台进入，不提升为通用管理员，不进入共享缓存。
          const roles = store.getUserRoles(viewer.id);
          consoleCtx = {
            user: { id: viewer.id, username: viewer.username, display_name: viewer.display_name },
            roles: isCookieAdmin ? roles : roles.filter(role => role === "SUPPORT_OPERATOR" || role === "SUPPORT"),
            activeNav, support, nowIso: new Date(nowMs).toISOString()
          };
        } else if (cookieAuth) {
          if (isPortalRoute) {
            const wallet = await financeService.getWalletSnapshot(cookieAuth.cloudUserId);
            const userBindings = store.recordsForUser("schoolBindings", cookieAuth.cloudUserId);
            const userPlans = store.recordsForUser("reservationPlans", cookieAuth.cloudUserId);
            const userJobs = store
              .recordsForUser("reservationJobs", cookieAuth.cloudUserId)
              .map((j) => {
                store.syncJobDisplayStatus?.(j);
                return j;
              });
            const userOrders = store.recordsForUser("reservationOrders", cookieAuth.cloudUserId)
              .map(order => orderWithRefundAmount(store, order));
            consoleCtx = {
              user: cookieAuth.user,
              roles: cookieAuth.roles,
              activeNav,
              nowIso: new Date(nowMs).toISOString(),
              pricingMicropeach: store.pricingMicropeach,
              accessToken: cookieAuth.accessToken,
              wallet,
              userBindings,
              userPlans,
              userJobs,
              userOrders
            };
          } else {
            const fresh = activeNav === "orders" || activeNav === "jobs" || activeNav === "console" || activeNav === "audit";
            const memoEntry = !fresh && consoleViewDataMemo.get(activeNav);
            let viewData =
              memoEntry && nowMs - memoEntry.atMs < CONSOLE_VIEW_MEMO_MS ? memoEntry.data : null;
            if (!viewData || activeNav === "console") {
              viewData = {};
              if (activeNav === "console") {
                viewData.adminStats = {
                  users_count: store.users.size,
                  orders_count: store.reservationOrders.size,
                  parcels_count: store.parcels.size
                };
                try {
                  Object.assign(viewData.adminStats, operationSummary(store, parsedUrl.searchParams, nowMs));
                } catch {
                  viewData.adminStats.unavailable = true;
                }
                viewData.schools = Array.from(store.schoolIntegrations.values());
              } else if (activeNav === "jobs") {
                try {
                  viewData = jobReport(store, parsedUrl.searchParams);
                } catch {
                  viewData.jobReportUnavailable = true;
                }
              } else if (activeNav === "orders") {
                viewData.statement = orderStatement(store, parsedUrl.searchParams);
                viewData.allOrders = viewData.statement.rows;
                // Dual-person refund workflow visibility: pending requests +
                // the legacy reconcile queue must be visible to finance staff.
                viewData.refundRequests = Array.from(store.refundRequests.values());
                viewData.legacyRefundOps = Array.from(store.financeOperations.values()).filter(
                  (op) => op.kind === "REFUND" && op.legacy_reconcile_required
                );
              } else if (activeNav === "schools") {
                viewData.schools = Array.from(store.schoolIntegrations.values());
              }
              if (!fresh) consoleViewDataMemo.set(activeNav, { atMs: nowMs, data: viewData });
            }
            if (activeNav === "content" && canEditContent) {
              const campusContent = store.getCampusContent(parsedUrl.searchParams.get("school_id") || DEFAULT_SCHOOL_ID,
                { includeDisabled: true, nowMs });
              viewData = { campusContent, contentETag: catalogETag(campusContent),
                previousContent: store.campusContent.get(campusContent.school_id)?.previous_content };
            }
            consoleCtx = {
              user: cookieAuth.user,
              roles: cookieAuth.roles,
              activeNav,
              nowIso: new Date(nowMs).toISOString(),
              pricingMicropeach: store.pricingMicropeach,
              accessToken: cookieAuth.accessToken,
              canOperatePlugins,
              pluginRows: activeNav === "plugins" && canOperatePlugins
                ? pluginCenterRows(store, ctx.pluginBroker, cookieAuth.cloudUserId) : [],
              ...viewData,
              auditReport: canViewAudit && (activeNav === "console" || activeNav === "audit")
                ? auditReport(store, rawCookieAuth, parsedUrl.searchParams, activeNav === "console") : null,
              canViewFinance,
              // 共享页面缓存不能决定当前访问者的财务权限。
              financeMatrix: canViewFinance && (activeNav === "console" || activeNav === "orders")
                ? getFinanceMatrixCached(nowMs) : null
            };
          }
        }

        // 角色、财务范围、筛选条件和关联详情逐次读取，均不写入共享页面缓存。
        consoleCtx.canViewAudit = canViewAudit;
        if (activeNav === "audit") delete consoleCtx.accessToken;
        return {
          status: 200,
          headers: {
            ...SECURITY_HEADERS,
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store, no-cache, must-revalidate",
            "x-request-id": requestId,
            "x-response-time": `${Date.now() - nowMs}ms`,
            "server-timing": `app;dur=${Date.now() - nowMs}`
          },
          rawBody: renderConsoleHtml({ ...consoleCtx, canViewSupport: Boolean(viewer), canViewFinance, canEditContent }),
          body: okEnvelope("CONSOLE_PORTAL_OK", { portal: "cloud-in-school-console" }, requestId)
        };
      }

      // 认领页沿用原有的 HTML 响应和请求体处理，路径由契约路由表提供。
      const claimMatch = claimRoute?.method === upperMethod ? claimRoute.regex.exec(pathname) : null;
      if (claimMatch) {
        return claimRoute.handler({
          params: { tagCode: decodeURIComponent(claimMatch[1]) },
          requestId
        });
      }

      if (upperMethod === "GET" && pathname === "/app-link/auth/callback") {
        const ticket = parsedUrl.searchParams.get("ticket") || "";
        const txn = parsedUrl.searchParams.get("txn") || "";
        return {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "x-request-id": requestId
          },
          rawBody: renderMobileCallbackHtml({ ticket, txn }),
          body: okEnvelope("MOBILE_CALLBACK_OK", { ticket, txn }, requestId)
        };
      }

      let matchedRoute = null;
      let params = {};
      const allRoutes = [...routes, ...extensionRoutes, ...reservedRoutes];
      for (const route of allRoutes) {
        if (route.method !== upperMethod) continue;
        const m = pathname.match(route.regex);
        if (m) {
          matchedRoute = route;
          route.paramNames.forEach((name, idx) => {
            try {
              params[name] = decodeURIComponent(m[idx + 1]);
            } catch {
              throw new ContractError("BAD_REQUEST", "Malformed path parameter encoding");
            }
          });
          break;
        }
      }

      if (!matchedRoute) {
        throw new ContractError("NOT_FOUND", `Route not found: ${upperMethod} ${pathname}`);
      }

      const hasProtocolBodyError = Boolean(bodyParseError) || bodyTooLarge === true;
      // CT-05 reserved stubs are side-effect free and contractually uniform: even malformed,
      // oversized, or otherwise arbitrary request bodies must receive the same 501 envelope.
      // They still stay behind the HTTP parser byte cap and the global draining fence.
      if (!reservedRouteSet.has(matchedRoute) && hasProtocolBodyError && matchedRoute.operationId !== "putSyncBlob") {
        return bodyTooLarge
          ? protocolBodyErrorResponse(413, "PAYLOAD_TOO_LARGE", "Request body exceeds the " + (Math.round((bodyTooLargeLimitBytes / 1048576) * 10) / 10) + " MiB protocol limit", requestId)
          : protocolBodyErrorResponse(400, "BAD_REQUEST", "Malformed JSON request body", requestId);
      }

      let auth = null;
      if (
        matchedRoute.auth === "anonymous_rate_limited" ||
        matchedRoute.auth === "login_txn" ||
        matchedRoute.auth === "single_use_ticket" ||
        matchedRoute.auth === "oidc_state_nonce"
      ) {
        const clientIp =
          (trustProxyHeaders
            ? String(headers?.["x-forwarded-for"] || "").split(",")[0].trim()
            : "") ||
          remoteAddr ||
          "anon_default";
        const rl = await redisBuffer.checkRateLimit(
          `${matchedRoute.operationId}:${clientIp}`,
          60,
          60,
          nowMs
        );
        if (!rl.allowed) {
          throw new ContractError(
            "RATE_LIMITED",
            `Too many requests for ${matchedRoute.operationId}; limit ${rl.limit}/60s`
          );
        }
      }
      if (
        matchedRoute.auth === "bearer" ||
        matchedRoute.auth === "bearer_rbac" ||
        matchedRoute.auth === "bearer_admin"
      ) {
        auth = extractBearer(headers, nowMs, upperMethod);
        if (matchedRoute.auth === "bearer_admin" && !isAdminOrOperatorAuth(auth)) {
          throw new ContractError("FORBIDDEN", "需要管理员或运营权限");
        }
      }

      if (matchedRoute.operationId === "putSyncBlob") {
        // CT-07 bandwidth accounting is an HTTP-boundary property: every
        // authenticated PUT attempt is measured exactly once before malformed-JSON,
        // size-cap, envelope, consent, device, or vector validation can reject it.
        syncE2ee.recordIngressAttempt(auth.cloudUserId, Math.max(1, effectiveBodyBytes), nowMs);
        if (hasProtocolBodyError) {
          return bodyTooLarge
            ? protocolBodyErrorResponse(413, "PAYLOAD_TOO_LARGE", "Request body exceeds the 1.5 MiB protocol limit", requestId)
            : protocolBodyErrorResponse(400, "BAD_REQUEST", "Malformed JSON request body", requestId);
        }
      }

      if (matchedRoute === pluginInstallRoute && rawPluginInstallBody?.trim()) {
        body = parsePluginInstallBody(rawPluginInstallBody);
      }

      store.assertStorageWritable?.();
      const result = await matchedRoute.handler({
        method: upperMethod,
        pathname,
        query: parsedUrl.searchParams,
        params,
        headers,
        body,
        bodyBytes: effectiveBodyBytes,
        auth,
        // 恢复快照和解析请求耗时计入退款有效期。锁内另计实际排队时间。
        nowMs: ["approveRefundRequest", "executeRefundRequest", "createRefundRequest",
          "quickRefundAdminOrder", "refundAdminOrder"].includes(matchedRoute.operationId)
          ? nowMs + Math.max(0, Date.now() - enteredAt) : nowMs,
        requestId
      });

      const status = result.status || 200;
      // 写入后立即刷新不能继续看到操作前的账单、学校或内容快照。
      if (consoleViewDataMemo.size && !["GET", "HEAD"].includes(upperMethod) && status < 400) {
        consoleViewDataMemo.clear();
      }
      const envelope = okEnvelope(result.code || "OK", result.data, requestId, result.nextCursor || null);
      if (result.meta && typeof result.meta === "object") Object.assign(envelope.meta, result.meta);
      return {
        status,
        headers: {
          ...SECURITY_HEADERS,
          "content-type": "application/json; charset=utf-8",
          "x-request-id": requestId,
          ...(result.headers || {})
        },
        ...(result.rawBody !== undefined ? { rawBody: result.rawBody } : {}),
        body: envelope
      };
    } catch (err) {
      const errEnv = errorEnvelope(err, requestId);
      const accept = String(headers?.accept || headers?.Accept || "");
      if (requestPathname === "/api/v1/auth/oidc/callback" && err?.code === "CLOUD_AUTH_REQUIRED" &&
          accept.includes("text/html") && !accept.includes("application/json")) {
        // 旧回调仍拒绝重放；已有独立有效会话时回到工作台，不重新签发票据。
        let currentSession = null;
        try { currentSession = identity.verifyWebSessionCookie(headers?.cookie || headers?.Cookie || "", nowMs); } catch {}
        return {
          status: currentSession ? 303 : errEnv.httpStatus,
          headers: {
            ...SECURITY_HEADERS,
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
            "x-request-id": requestId,
            ...(currentSession ? { Location: "/reservations" } : {})
          },
          rawBody: currentSession ? "" : renderLoginRecoveryHtml(),
          body: errEnv.body
        };
      }
      return {
        status: errEnv.httpStatus,
        headers: {
          ...SECURITY_HEADERS,
          "content-type": "application/json; charset=utf-8",
          "x-request-id": requestId
        },
        body: errEnv.body
      };
    } finally {
      if (httpTask) unregisterLifecycleTask(httpTask);
    }
  }

  // CT-07 fixed-bucket ciphertext is at most 1 MiB decoded, which is larger
  // than 1 MiB after canonical base64 and vector/envelope JSON overhead.  Keep a
  // tight protocol-sized cap instead of an unbounded body parser.
  const MAX_HTTP_BODY_BYTES = 1536 * 1024;
  const CONTENT_PACK_SUBMISSION_MAX_HTTP_BODY_BYTES = 24 * 1024 * 1024;

  function httpBodyPolicyForRequest(method, rawUrl) {
    try {
      const { pathname } = new URL(rawUrl || "/", "http://localhost");
      const upperMethod = String(method || "").toUpperCase();
      return {
        maxBodyBytes: upperMethod === "POST" && pathname === "/api/v1/content-pack-submissions"
          ? CONTENT_PACK_SUBMISSION_MAX_HTTP_BODY_BYTES
          : MAX_HTTP_BODY_BYTES,
        strictJson: routes.some(r => r.strictJson && r.method === upperMethod && r.regex.test(pathname)),
        keepPluginInstallSource: upperMethod === pluginInstallRoute?.method && pluginInstallRoute.regex.test(pathname)
      };
    } catch {
      return { maxBodyBytes: MAX_HTTP_BODY_BYTES, keepPluginInstallSource: false };
    }
  }

  function sanitizeParsedJson(val, strict = false) {
    if (!val || typeof val !== "object") return val;
    if (Array.isArray(val)) {
      const arr = val.map(item => sanitizeParsedJson(item, strict));
      return copyJsonNumberLiteralMetadata(val, arr);
    }
    const out = {};
    copyJsonNumberLiteralMetadata(val, out);
    for (const [k, v] of Object.entries(val)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") {
        if (strict) throw new SyntaxError("请求字段无效");
        continue;
      }
      out[k] = sanitizeParsedJson(v, strict);
    }
    return out;
  }

  function parsePluginInstallBody(source) {
    let parsed;
    try {
      parsed = parsePluginManifestSource(source);
    } catch {
      throw new ContractError("BAD_REQUEST", "插件安装请求 JSON 无效", {
        runtime_validation_code: RUNTIME_VALIDATION_CODES.SCHEMA_INVALID
      });
    }

    if (!Object.hasOwn(parsed ?? {}, "manifest")) return sanitizeParsedJson(parsed);
    // 安装 Broker 校验清单的原始字段和数字记号。外层请求仍按通用规则清理。
    const { manifest, ...envelope } = parsed;
    return { ...sanitizeParsedJson(envelope), manifest };
  }

  function createHttpServer() {
    return http.createServer(async (req, res) => {
      try {
        const chunks = [];
        const { maxBodyBytes, keepPluginInstallSource, strictJson } = httpBodyPolicyForRequest(req.method, req.url);
        let totalBytes = 0;
        let bodyTooLarge = false;
        // destroyOnReturn:false is load-bearing: breaking the default request
        // iterator would destroy the incoming stream AND its socket, resetting
        // the connection before the 413 response can be written.  With the
        // socket preserved, the over-limit rejection reaches the client as a
        // proper HTTP response; Connection: close then drops the unread body
        // bytes without turning the parser into an unbounded memory sink.
        const requestChunks = typeof req.iterator === "function" ? req.iterator({ destroyOnReturn: false }) : req;
        for await (const chunk of requestChunks) {
          totalBytes += chunk.length;
          if (totalBytes > maxBodyBytes) {
            bodyTooLarge = true;
            chunks.length = 0;
            break;
          }
          chunks.push(chunk);
        }
        const rawBodyBuffer = Buffer.concat(chunks);
        const rawBodyByteLength = bodyTooLarge ? totalBytes : rawBodyBuffer.length;
        const rawBody = bodyTooLarge ? "" : rawBodyBuffer.toString("utf8");
        let parsedBody = undefined;
        let bodyParseError = null;
        if (!keepPluginInstallSource && rawBody && rawBody.trim().length > 0) {
          try {
            // 由领域路由显式选择，防止重复字段改变已核对的命令或版本。
            const parsed = parseJsonWithNumberLiterals(rawBody, { rejectDuplicateKeys: strictJson });
            parsedBody = sanitizeParsedJson(parsed, strictJson);
          } catch (err) {
            bodyParseError = err;
          }
        }
        const response = await inject({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: parsedBody,
          rawPluginInstallBody: keepPluginInstallSource ? rawBody : undefined,
          bodyBytes: rawBodyByteLength,
          bodyParseError,
          bodyTooLarge,
          bodyTooLargeLimitBytes: maxBodyBytes,
          remoteAddr: req.socket?.remoteAddress || null
        });
        res.writeHead(response.status, {
          ...SECURITY_HEADERS,
          // Over-limit uploads stop being consumed at the cap, so keep-alive
          // framing can no longer be trusted; close is the only honest answer.
          ...(bodyTooLarge ? { connection: "close" } : {}),
          ...(response.headers || {})
        });
        if (typeof response.rawBody === "string" || Buffer.isBuffer(response.rawBody)) {
          res.end(response.rawBody);
        } else {
          res.end(JSON.stringify(response.body));
        }
      } catch (err) {
        // 停机强制关闭未读完的请求会抛 ECONNRESET，必须由 HTTP 边界消化。
        if (!res.destroyed) res.destroy(err);
      }
    });
  }

  function getRegisteredCoreRoutes() {
    return routes.map(publicRoute);
  }

  function getRegisteredExtensionRoutes() {
    return extensionRoutes.map(publicRoute);
  }

  function getRegisteredReservedRoutes() {
    return reservedRoutes.map(publicRoute);
  }

  function getRegisteredRoutes() {
    return [...getRegisteredCoreRoutes(), ...getRegisteredExtensionRoutes(), ...getRegisteredReservedRoutes()];
  }

  function getRouteBehaviorFingerprint(operationIds) {
    const requested = Array.isArray(operationIds) ? operationIds : [];
    const selected = [];
    const missing = [];
    for (const operationId of requested) {
      const found = routes.find((routeDef) => routeDef.operationId === operationId);
      if (found) selected.push(found);
      else missing.push(operationId);
    }
    if (missing.length > 0) {
      throw new Error("Unknown core operationId for route behavior fingerprint: " + missing.join(","));
    }
    const canonical = {
      fingerprint_version: "canonical-route-handler/v1",
      entries: selected.map(canonicalRouteBehaviorEntry)
    };
    return crypto.createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
  }

  return {
    inject,
    createHttpServer,
    getRegisteredRoutes,
    getRegisteredCoreRoutes,
    getRegisteredExtensionRoutes,
    getRegisteredReservedRoutes,
    getRouteBehaviorFingerprint,
    setDraining,
    isDraining,
    registerLifecycleTask,
    unregisterLifecycleTask,
    getInFlightTasks: () => lifecycleTaskCounts(),
    getInFlightWrites: () => lifecycleTasks.get("http")?.size || 0
  };
}
