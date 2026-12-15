import { route } from "./route-table.mjs";
import { ContractError } from "../../../../packages/contracts/src/index.mjs";
import { RUNTIME_VALIDATION_CODES } from "../../../../contracts/validation/plugin-extension-v2.mjs";

export function createPluginsRoutes(ctx) {
  const {
    parcelHub,
    pluginBroker,
    referencePluginLoadStatus = []
  } = ctx;

  return [
  route("GET", "/api/v1/plugins/registry", "listRegisteredPlugins", "public", async () => ({
    status: 200,
    code: "PLUGIN_REGISTRY_OK",
    data: { plugins: pluginBroker.listAvailablePlugins() }
  })),

  route("POST", "/api/v1/plugins/install", "installSignedPlugin", "bearer", async ({ auth, body }) => {
    const suppliedPublicKeyBase64 = body?.public_key_base64;
    let registration = null;
    if (suppliedPublicKeyBase64 !== undefined && typeof suppliedPublicKeyBase64 !== "string") {
      throw new ContractError("BAD_REQUEST", "public_key_base64 must be a base64 Ed25519 SPKI string when supplied");
    }
    if (Object.hasOwn(body ?? {}, "manifest")) {
      const { manifest } = body;
      if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
        throw new ContractError("BAD_REQUEST", "插件安装清单必须是 JSON 对象", {
          runtime_validation_code: RUNTIME_VALIDATION_CODES.SCHEMA_INVALID
        });
      }
      const canOverridePublicKey =
        Array.isArray(auth?.roles) &&
        (auth.roles.includes("PLATFORM_OWNER") || auth.roles.includes("ADMIN"));
      // W6-01a trust-root rule: production accepts only the explicit
      // publisher-id → public-key trust root configured on the host. Admin
      // roles never bypass that root; the broker performs the authoritative
      // fail-closed check for every caller.
      // A client-supplied public key is only a consistency proof for the
      // current contract-transitional install shape. The broker compares it
      // with the host-configured publisher trust root (or the non-production
      // pinning rule); it never becomes trust input by itself.
      if ((body.plugin_id && body.plugin_id !== manifest.plugin_id) ||
          (body.version && body.version !== manifest.version)) {
        throw new ContractError("BAD_REQUEST", "安装对象与签名清单不一致");
      }
      registration = {
        manifest,
        artifactMap: body.artifact_map || body.artifact_payloads || {},
        publicKeyBase64: suppliedPublicKeyBase64 ?? null,
        actorUserId: auth.cloudUserId,
        isAdmin: canOverridePublicKey
      };
    }
    const pluginId = body?.plugin_id || body?.manifest?.plugin_id;
    const inst = pluginBroker.installPluginForUser(auth.cloudUserId, pluginId, {
      registration,
      version: body?.version || body?.manifest?.version,
      schoolId: body?.school_id || undefined,
      publicKeyBase64: suppliedPublicKeyBase64 ?? null
    });
    return { status: 201, code: "PLUGIN_INSTALLED", headers: { etag: pluginBroker.installationETag(inst) }, data: inst };
  }),

  route(
    "GET",
    "/api/v1/plugins/{pluginId}/installation",
    "getMyPluginInstallation",
    "bearer",
    async ({ auth, params, query }) => {
      const schools = query.getAll("school_id");
      if (schools.length !== 1 || !schools[0].trim()) {
        throw new ContractError("BAD_REQUEST", "请指定唯一的学校编号");
      }
      const data = pluginBroker.getMyPluginInstallation(auth.cloudUserId, params.pluginId, schools[0]);
      return {
        status: 200,
        code: "PLUGIN_INSTALLATION_OK",
        headers: { etag: pluginBroker.installationETag(data), "cache-control": "private, no-store" },
        data
      };
    }
  ),

  route(
    "POST",
    "/api/v1/plugins/{pluginId}/lifecycle",
    "transitionPluginLifecycle",
    "bearer",
    async ({ auth, params, body, headers }) => {
      // Mirror the conditional constraints published in PluginLifecycleRequest:
      // revocation must name its permission, and the global/admin kill-switch
      // form exists only for DISABLE. Validate before any installation lookup so
      // malformed contract shapes fail as BAD_REQUEST instead of being silently
      // narrowed to an installation-scoped action.
      if (
        body?.action === "REVOKE_PERMISSION" &&
        (typeof body?.permission !== "string" || body.permission.trim().length === 0)
      ) {
        throw new ContractError("BAD_REQUEST", "REVOKE_PERMISSION requires a permission field");
      }
      if (body?.scope !== undefined && body?.scope !== "installation" && body?.scope !== "global") {
        throw new ContractError("BAD_REQUEST", "lifecycle scope must be installation or global");
      }
      if (body?.admin_kill_switch !== undefined && typeof body?.admin_kill_switch !== "boolean") {
        throw new ContractError("BAD_REQUEST", "admin_kill_switch must be a boolean when supplied");
      }
      if (body?.scope === "global" && body?.action !== "DISABLE") {
        throw new ContractError("BAD_REQUEST", "scope=global is only valid for lifecycle action DISABLE");
      }
      if (body?.admin_kill_switch === true && body?.action !== "DISABLE") {
        throw new ContractError("BAD_REQUEST", "admin_kill_switch is only valid for lifecycle action DISABLE");
      }
      const wantsGlobalKillSwitch =
        body?.action === "DISABLE" &&
        (body?.scope === "global" || body?.admin_kill_switch === true);
      if (wantsGlobalKillSwitch) {
        if (!ctx.store.getUserRoles(auth.cloudUserId).some(role =>
          role === "OPERATIONS_ADMIN" || role === "PLATFORM_OWNER")) {
          throw new ContractError("FORBIDDEN", "全站停用需要扩展运营权限");
        }
        if (!ctx.store.installedPlugins.has(params.pluginId)) {
          throw new ContractError("NOT_FOUND", "未找到对应的扩展");
        }
        const killed = pluginBroker.adminDisablePlugin(params.pluginId, {
          actorUserId: auth.cloudUserId,
          reason: body?.reason || null
        });
        return { status: 200, code: "PLUGIN_LIFECYCLE_OK", data: killed };
      }
      const conditions = Object.entries(headers).filter(([key]) => key.toLowerCase() === "if-match");
      if (body?.action === "ENABLE" || conditions.length) {
        pluginBroker.requireInstallationMatch(auth.cloudUserId, params.pluginId, body?.school_id,
          conditions.length > 1 ? null : conditions[0]?.[1]);
      }
      const res = pluginBroker.transitionUserPlugin(auth.cloudUserId, params.pluginId, {
        action: body?.action,
        targetVersion: body?.target_version,
        permission: body?.permission,
        schoolId: body?.school_id,
        actorIsAdmin: Boolean(ctx.isAdminOrOperatorAuth?.(auth)),
        reason: body?.reason
      });
      return { status: 200, code: "PLUGIN_LIFECYCLE_OK", data: res,
        headers: res.installation_id ? { etag: pluginBroker.installationETag(res) } : {} };
    }
  ),

  route(
    "POST",
    "/api/v1/plugins/{pluginId}/commands/{commandId}/invoke",
    "invokePluginCommand",
    "bearer",
    async ({ auth, params, body }) => {
      const res = await pluginBroker.invokePluginCommand({
        userId: auth.cloudUserId,
        pluginId: params.pluginId,
        commandName: params.commandId,
        payload: body?.payload || body?.input || {},
        requestedOrigin: body?.requested_origin || null,
        schoolId: body?.school_id || null
      });
      return { status: 200, code: "PLUGIN_COMMAND_EXECUTED", data: res };
    }
  ),

  route("GET", "/api/v1/features", "listHostFeatures", "public", async () => {
    const loadedCount = referencePluginLoadStatus.filter((plugin) => plugin.status === "LOADED").length;
    const failedCount = referencePluginLoadStatus.filter((plugin) => plugin.status === "FAILED").length;
    return {
      status: 200,
      code: "FEATURES_OK",
      data: {
        host_api_version: 2,
        supported_plugin_schemas: ["dis-extension/v2", "dis-plugin/v2", "dis-campus-plugin/v1"],
        dual_engine_booking: ["LOCAL_DEVICE", "CLOUD_HOSTED", "MANUAL_REMINDER"],
        parcel_providers: parcelHub.listProviders(),
        reference_plugins: {
          status: failedCount === 0 ? "OK" : "DEGRADED",
          expected_count: referencePluginLoadStatus.length,
          loaded_count: loadedCount,
          failed_count: failedCount,
          plugins: referencePluginLoadStatus
        }
      }
    };
  })
  ];
}
