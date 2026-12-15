import { escapeHtml } from "./ui-sdk.mjs";

const escape = value => escapeHtml(String(value ?? ""));
const labels = new Map([
  ["ENABLED", "已启用"], ["DISABLED", "已暂停"], ["PENDING_PERMISSION_REVIEW", "升级待复核"],
  ["QUARANTINED", "已隔离"]
]);

export function pluginCenterRows(store, broker, viewerId) {
  store.assertStorageWritable?.();
  const own = Array.from(store.pluginInstallations.values()).filter(r => (r.cloud_user_id || r.user_id) === viewerId);
  return broker.listAvailablePlugins().map(plugin => {
    const id = plugin.plugin_id;
    const runtime = store.pluginRuntimeStates.get(id);
    const versions = plugin.available_versions.map(version => {
      const entry = store.pluginVersions.get(id + "@" + version);
      return { version, publisher: entry?.publisher_id, security: entry?.security_state,
        permissions: entry?.manifest?.permissions || [] };
    });
    return { id, name: plugin.name, latest: plugin.latest_version, versions,
      pendingIsolation: broker.pendingGlobalDisables.has(id),
      disabled: Boolean(runtime?.kill_switch || runtime?.auto_disabled),
      installations: own.filter(r => r.plugin_id === id).map(r => ({
        school: r.school_id, current: r.active_version, previous: r.previous_version,
        pending: r.pending_version, status: r.status, granted: r.granted_permissions || [],
        etag: broker.installationETag(r),
        target: versions.find(v => v.version === (r.pending_version || r.active_version))?.permissions
      })) };
  });
}

export function renderPluginCenter(rows) {
  function action(id, label, body, etag) {
    const condition = etag ? ` data-if-match="${escape(etag)}"` : "";
    return `<button type="button" data-extension="${escape(id)}" data-command="${escape(JSON.stringify(body))}"${condition}>${escape(label)}</button>`;
  }
  return `<section id="extension-center" class="xp-card">
    <h2>签名扩展包</h2>
    <p>选择包含清单和资源的安装请求文件。提交后，服务端核验发布者、签名和资源摘要。新版本会进入公共目录，并安装到当前账号。</p>
    <label>安装请求文件 <input type="file" id="extension-file" accept=".json,application/json"></label>
    <p id="extension-preview" role="status"></p>
    <button id="extension-submit" type="button" disabled>核验并提交</button>
    <p role="status" id="extension-result" aria-live="polite"></p>
    <p>版本切换、暂停和撤权仅影响本人在对应学校的安装。全站停用会影响所有账号。</p>
    ${rows.map(row => `<article class="xp-card">
      <h2>${escape(row.name)} · ${escape(row.id)}</h2>
      <p>目录版本 ${escape(row.latest)} · ${row.pendingIsolation ? "运行期已隔离，全站停用待持久化，请重试" : row.disabled ? "全站已停用" : "未触发全站停用"}</p>
      ${row.versions.map(v => `<p>版本 ${escape(v.version)} · 发布者 ${escape(v.publisher || "待核实")} · 权限 ${escape(v.permissions.join("、") || "无")} · ${v.security === "TRUSTED" ? "登记时已验签" : "需核对完整性"}</p>`).join("")}
      ${row.disabled && !row.pendingIsolation ? "" : action(row.id, row.pendingIsolation ? "重试保存全站停用" : "全站停用", { action: "DISABLE", scope: "global" })}
      ${row.installations.map(inst => {
        const base = { school_id: inst.school, scope: "installation" };
        const reviewing = inst.status === "PENDING_PERMISSION_REVIEW";
        const enableLabel = reviewing ? "确认新版本权限" : inst.pending ? "恢复权限复核" : "恢复我的安装";
        const target = inst.target ? inst.target.join("、") || "无" : "无法核实";
        return `<section><h3>我的安装 · ${escape(inst.school)}</h3>
          <p>当前版本 ${escape(inst.current)} · ${escape(labels.get(inst.status) || "状态待核实")}
            ${inst.pending ? " · 待确认版本 " + escape(inst.pending) : ""}</p>
          <p>当前授权 ${escape(inst.granted.join("、") || "无")} · 目标版本 ${escape(inst.pending || inst.current)} · 目标权限 ${escape(target)}</p>
          ${row.pendingIsolation || row.disabled || !labels.has(inst.status) || inst.status === "QUARANTINED" ? "" : [
            inst.status === "ENABLED" ? action(row.id, "暂停我的安装", { ...base, action: "DISABLE" }) :
              inst.target ? action(row.id, enableLabel, { ...base, action: "ENABLE" }, inst.etag) : "",
            inst.previous ? action(row.id, "回到版本 " + inst.previous, { ...base, action: "ROLLBACK", target_version: inst.previous }, inst.etag) : "",
            ...inst.granted.map(permission => action(row.id, "撤回 " + permission, { ...base, action: "REVOKE_PERMISSION", permission }))
          ].join(" ")}
        </section>`;
      }).join("") || "<p>当前账号尚未安装</p>"}
    </article>`).join("") || "<p>目录中暂无扩展</p>"}
  </section>`;
}

export function bindPluginCenter(apiFetch) {
  const panel = document.getElementById("extension-center");
  if (!panel || panel.dataset.bound) return;
  panel.dataset.bound = "1";
  const input = panel.querySelector("#extension-file");
  const preview = panel.querySelector("#extension-preview");
  const submit = panel.querySelector("#extension-submit");
  const message = panel.querySelector("#extension-result");
  let busy = false;
  let source;
  input.onchange = async () => {
    source = null;
    submit.disabled = true;
    preview.textContent = "";
    const current = input.files[0];
    if (!current || busy) return;
    try {
      if (current.size > 1536 * 1024) throw new Error();
      const raw = await current.text();
      if (current !== input.files[0]) return;
      const { manifest, plugin_id, version, school_id } = JSON.parse(raw);
      if (!manifest?.plugin_id || !manifest.version || !Array.isArray(manifest.permissions) ||
          (plugin_id && plugin_id !== manifest.plugin_id) || (version && version !== manifest.version)) throw new Error();
      preview.textContent = [manifest.plugin_id, manifest.version, school_id || "默认学校",
        "申请权限 " + (manifest.permissions.join("、") || "无")].join(" · ");
      source = raw;
      submit.disabled = false;
    } catch {
      if (current === input.files[0]) preview.textContent = "请检查安装请求的清单、版本和权限，文件应不超过 1.5 MB。";
    }
  };
  async function run(url, body, question, etag) {
    if (busy || !body || !window.confirm(question)) return;
    busy = true;
    panel.querySelectorAll("input,button").forEach(el => { el.disabled = true; });
    message.textContent = "正在处理，请勿重复提交。";
    try {
      const headers = etag ? { "If-Match": etag } : {};
      const response = await apiFetch(url, { method: "POST", body, headers });
      if (!response.ok || !response.data) throw new Error();
      message.textContent = "已收到服务端回执，正在重新读取目录和安装状态。";
      window.location.reload();
    } catch (error) {
      if (error.details?.runtime_isolated && error.details?.persistence_pending) {
        message.textContent = "运行期已隔离，全站停用待持久化。请刷新页面后重试保存。";
      } else if (error.status === 412 || error.status === 428) {
        message.textContent = "安装状态或权限已变化。请刷新页面，重新核对版本和权限。";
      } else {
        message.textContent = "未确认操作结果。请刷新查询目录和安装状态，核实后再操作。";
      }
    }
  }
  submit.onclick = () => run("/api/v1/plugins/install", source, "确认登记并安装以下扩展？" + preview.textContent);
  for (const button of panel.querySelectorAll("[data-extension]")) {
    button.onclick = () => {
      const command = JSON.parse(button.dataset.command);
      if (command.scope === "global") {
        const reason = window.prompt("请填写全站停用原因。停用后不能在此页面重新开放。")?.trim();
        if (!reason) return;
        command.reason = reason;
      }
      return run("/api/v1/plugins/" + encodeURIComponent(button.dataset.extension) + "/lifecycle",
        JSON.stringify(command), "确认对 " + button.dataset.extension + " 执行“" + button.textContent + "”？", button.dataset.ifMatch);
    };
  }
}
