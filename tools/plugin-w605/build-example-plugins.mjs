#!/usr/bin/env node
// W6-05 fixture builder: creates the official repair-club example and a second-publisher
// unofficial example from an empty directory using only the public dis-plugin toolchain.
// Private keys stay in a temporary DIS_PLUGIN_HOME and are deleted before exit; only
// public keys, deterministic pack zips (base64 text), and provenance metadata are emitted.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sha256Hex } from "../../packages/crypto/src/index.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = path.join(REPO_ROOT, "packages/plugin-sdk/bin/dis-plugin.mjs");

// Content honesty contract (W6-05 review): no real club signup page is
// publicly verifiable for 计算机服务社, so the signup URL is a deliberately
// non-resolvable RFC 2606 ".example" address and every user-visible surface
// (card badges, action button label, signed datapack fields) explicitly marks
// it as a SIMULATED demo link rather than a real entry. example.cn or any
// other real, resolvable domain must never be used as a placeholder here.
export const W605_PLUGIN_SPEC = Object.freeze({
  official: Object.freeze({
    pluginId: "cn.edu.haut.repair-club",
    publisherId: "w605-official-repair-club-example",
    displayName: "计算机服务社维修预约",
    slotId: "campus.services",
    cardId: "repair-club.booking.card",
    componentId: "repair-club-booking-card",
    commandName: "open-signup",
    dataCommandName: "show-service-data",
    url: "https://repair-club.example/appointment",
    origin: "https://repair-club.example"
  }),
  unofficial: Object.freeze({
    pluginId: "org.thirdparty.study-room",
    publisherId: "w605-third-party-example-publisher",
    displayName: "第三方自习室互助卡片",
    slotId: "campus.services",
    cardId: "thirdparty.study.room.card",
    componentId: "thirdparty-study-room-card",
    commandName: "open-signup",
    dataCommandName: "show-service-data",
    url: "https://thirdparty.example/study-room",
    origin: "https://thirdparty.example"
  }),
  // Cross-end negative fixture (AC-36 alignment probe): this plugin deliberately
  // declares open_url with the weaker ui.slot.render required_permission and
  // never asks for network.request. Both hosts must still deny the invocation,
  // because open_url inherently requires the network.request grant. Signed with
  // the unofficial publisher key so the denial cannot be blamed on trust.
  weakProbe: Object.freeze({
    pluginId: "org.thirdparty.weak-open-url-probe",
    publisherId: "w605-third-party-example-publisher",
    displayName: "弱声明 open_url 反例探针",
    slotId: "campus.services",
    cardId: "thirdparty.weak.probe.card",
    componentId: "thirdparty-weak-probe-card",
    commandName: "open-signup",
    dataCommandName: "show-service-data",
    url: "https://thirdparty.example/study-room",
    origin: "https://thirdparty.example"
  })
});

function runCli(args, env) {
  const text = execFileSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env }
  }).trim();
  return text ? JSON.parse(text) : null;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", "utf8");
}

function nonExecutionArtifact(pluginId) {
  return "// Signed integrity evidence only. Hosts never evaluate plugin artifact code.\n" +
    "// W6-05 declarative behavior is resolved exclusively from manifest.json.\n" +
    "export const pluginId = '" + pluginId + "';\n";
}

function featureUiCard(spec, version) {
  const isRepair = spec.pluginId === W605_PLUGIN_SPEC.official.pluginId;
  return {
    slot: spec.slotId,
    component_id: spec.componentId,
    template: "metric-card/v1",
    title: spec.displayName,
    accessibility_label: spec.displayName + "声明式卡片",
    // campus.services has maxNodes=6. Keep every actionable card within that
    // budget and put ActionButton last-but-visible; otherwise the slot policy
    // truncates the open_url control and the end-to-end flow dead-ends.
    nodes: isRepair ? [
      { kind: "Text", label: "服务时间", value: version === "1.0.0" ? "工作日 18:30–21:00" : "工作日 18:30–21:30" },
      { kind: "KeyValue", label: "服务地点", value: "莲花街校区 学生宿舍F01 W111" },
      { kind: "Metric", label: "当前排队", value: version === "1.0.0" ? "3 人" : "2 人" },
      { kind: "Badge", label: "数据核验", value: "UNVERIFIED" },
      { kind: "Badge", label: "演示标记", value: "SIMULATED" },
      { kind: "ActionButton", label: "打开报名页（演示·非真实入口）", command: spec.commandName, value: "SIMULATED 演示用示例链接，非真实报名入口" }
    ] : [
      { kind: "Text", label: "互助时间", value: "周六 14:00–18:00" },
      { kind: "KeyValue", label: "地点", value: "示例第三方空间" },
      { kind: "Metric", label: "今日空位", value: version === "1.0.0" ? "6" : "8" },
      { kind: "Badge", label: "数据核验", value: "UNVERIFIED" },
      { kind: "Badge", label: "演示标记", value: "SIMULATED" },
      { kind: "ActionButton", label: "打开互助页（演示·非真实入口）", command: spec.commandName, value: "SIMULATED 演示用示例链接，非真实入口" }
    ]
  };
}

function dataPack(spec, version) {
  const official = spec.pluginId === W605_PLUGIN_SPEC.official.pluginId;
  return {
    data_provenance: official ? "SIMULATED_OFFICIAL_EXAMPLE" : "SIMULATED_THIRD_PARTY_EXAMPLE",
    verification: "UNVERIFIED",
    note: "W6-05 签名数据包示例；价格与排队提示不是校方或社团实时承诺。报名链接为演示用示例链接（非真实入口），不指向任何真实报名页。",
    signup_link_status: "SIMULATED_DEMO_LINK_NOT_REAL_ENTRY",
    pack_version: version,
    service: official ? {
      name: "计算机服务社维修预约",
      campus: "莲花街校区",
      location: "学生宿舍F01 W111",
      hours: version === "1.0.0" ? "工作日 18:30–21:00" : "工作日 18:30–21:30",
      queue_hint: version === "1.0.0" ? "当前约 3 人排队" : "当前约 2 人排队",
      signup_url: spec.url,
      items: [
        { id: "cleaning", name: "清灰保养", price_text: "20 元（示例未核验）" },
        { id: "reinstall", name: "系统重装", price_text: "30 元（示例未核验）" },
        { id: "diagnosis", name: "硬件检测", price_text: "0 元（示例未核验）" }
      ],
      sources: [
        {
          title: "day-in-school README 计算机服务社公开目录条目",
          url: "https://github.com/yellowpeachxgp/day-in-school",
          retrievedAt: "2026-11-28"
        }
      ]
    } : {
      name: "第三方自习室互助卡片",
      campus: "示例校区",
      location: "第三方维护空间",
      hours: "周六 14:00–18:00",
      queue_hint: "空位提示为模拟数据",
      signup_url: spec.url,
      items: [
        { id: "seat", name: "自习座位互助", price_text: "0 元（示例未核验）" },
        { id: "print", name: "资料打印协助", price_text: "按第三方公示（示例未核验）" }
      ],
      sources: [
        {
          title: "W6-05 synthetic third-party fixture（合成演示数据，无公开来源）",
          url: "https://github.com/yellowpeachxgp/cloud-in-school",
          retrievedAt: "2026-11-28"
        }
      ]
    }
  };
}

function isWeakProbe(spec) {
  return spec.pluginId === W605_PLUGIN_SPEC.weakProbe.pluginId;
}

function customizeProject(dir, spec, version) {
  const manifestPath = path.join(dir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  // The weak probe deliberately under-declares: it asks only for ui.slot.render
  // and its open_url command requires only ui.slot.render, so hosts can prove
  // they enforce the inherent network.request requirement for open_url.
  const permissions = isWeakProbe(spec)
    ? ["ui.slot.render"]
    : version === "1.0.0"
      ? ["ui.slot.render", "network.request"]
      : ["ui.slot.render", "network.request", "storage.scoped"];
  const artifacts = {
    "dist/index.mjs": nonExecutionArtifact(spec.pluginId),
    ["cards/" + spec.componentId + ".json"]: JSON.stringify(featureUiCard(spec, version), null, 2) + "\n",
    "assets/service-data.json": JSON.stringify(dataPack(spec, version), null, 2) + "\n"
  };
  for (const [artifactPath, text] of Object.entries(artifacts)) {
    const full = path.join(dir, artifactPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, "utf8");
  }
  const next = {
    ...manifest,
    name: spec.displayName,
    version,
    permissions,
    allowed_origins: [spec.origin],
    ui_slots: [
      {
        slot_id: spec.slotId,
        card_id: spec.cardId,
        title: spec.displayName,
        subtitle: version === "1.0.0" ? "W111 · 排队提示" : "W111 · 升级后排队提示",
        action_command: spec.commandName
      }
    ],
    commands: [
      {
        name: spec.commandName,
        description: "Open the declared HTTPS signup page without executing plugin code",
        required_permission: isWeakProbe(spec) ? "ui.slot.render" : "network.request",
        type: "open_url",
        url: spec.url
      },
      {
        name: spec.dataCommandName,
        description: "Show signed service item and price data shipped in this package",
        required_permission: "ui.slot.render",
        type: "show_data",
        artifact_path: "assets/service-data.json"
      },
      ...(spec.pluginId === W605_PLUGIN_SPEC.unofficial.pluginId ? [
        {
          name: "unsupportedProbe",
          description: "Negative fixture: an unknown declarative command type that hosts must reject fail-closed",
          required_permission: "ui.slot.render",
          type: "load_remote_code"
        },
        {
          name: "probe-fragment-url",
          description: "Negative fixture: open_url carrying a fragment must be rejected on both ends",
          required_permission: "network.request",
          type: "open_url",
          url: "https://thirdparty.example/study-room#section"
        },
        {
          name: "probe-userinfo-url",
          description: "Negative fixture: open_url carrying userinfo credentials must be rejected on both ends",
          required_permission: "network.request",
          type: "open_url",
          url: "https://user:pass@thirdparty.example/study-room"
        }
      ] : [])
    ],
    // sign recomputes digests and sizes for exactly these three declared artifacts.
    entry_artifacts: Object.keys(artifacts).sort().map((artifactPath) => ({
      path: artifactPath,
      sha256: "0".repeat(64),
      size_bytes: 0
    }))
  };
  delete next.signature;
  writeJson(manifestPath, next);
}

function buildOne({ spec, workDir, outDir, env }) {
  const pluginRoot = path.join(workDir, spec.pluginId);
  const v1Dir = path.join(pluginRoot, "v1");
  const v11Dir = path.join(pluginRoot, "v1.1");
  runCli(["init", v1Dir, "--id", spec.pluginId, "--template", "datapack", "--keyring", "--key-id", spec.publisherId], env);
  customizeProject(v1Dir, spec, "1.0.0");
  runCli(["sign", v1Dir, "--key-id", spec.publisherId], env);
  const v1Zip = path.join(outDir, spec.pluginId + "-1.0.0.zip");
  const packV1 = runCli(["pack", v1Dir, "--out", v1Zip], env);

  fs.cpSync(v1Dir, v11Dir, { recursive: true });
  for (const entry of fs.readdirSync(v11Dir)) {
    if (entry.endsWith(".zip")) fs.rmSync(path.join(v11Dir, entry), { force: true });
  }
  customizeProject(v11Dir, spec, "1.1.0");
  runCli(["sign", v11Dir, "--key-id", spec.publisherId], env);
  const v11Zip = path.join(outDir, spec.pluginId + "-1.1.0.zip");
  const packV11 = runCli(["pack", v11Dir, "--out", v11Zip], env);

  for (const zip of [v1Zip, v11Zip]) {
    runCli(["verify", zip], env);
    runCli(["validate", zip], env);
    runCli(["simulate", zip], env);
    runCli(["doctor", zip], env);
  }

  const publicKey = fs.readFileSync(path.join(v1Dir, "plugin-signing-public.key"), "utf8").trim();
  const result = {
    plugin_id: spec.pluginId,
    publisher_id: spec.publisherId,
    public_key_base64: publicKey,
    versions: {}
  };
  for (const [version, zip, pack] of [["1.0.0", v1Zip, packV1], ["1.1.0", v11Zip, packV11]]) {
    const bytes = fs.readFileSync(zip);
    const base64Name = spec.pluginId + "-" + version + ".zip.base64";
    fs.writeFileSync(path.join(outDir, base64Name), bytes.toString("base64") + "\n", "utf8");
    result.versions[version] = {
      zip_base64_file: base64Name,
      zip_sha256: sha256Hex(bytes),
      size_bytes: bytes.length,
      pack_report_sha256: pack?.zip_sha256 || null
    };
  }
  return result;
}

export function buildW605ExamplePlugins(outDir) {
  const resolvedOut = path.resolve(outDir);
  fs.mkdirSync(resolvedOut, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "dis-w605-example-build-"));
  const keyHome = fs.mkdtempSync(path.join(os.tmpdir(), "dis-w605-keyring-"));
  const env = { DIS_PLUGIN_HOME: keyHome };
  try {
    const official = buildOne({ spec: W605_PLUGIN_SPEC.official, workDir, outDir: resolvedOut, env });
    const unofficial = buildOne({ spec: W605_PLUGIN_SPEC.unofficial, workDir, outDir: resolvedOut, env });
    // The weak probe is a second plugin by the SAME third-party publisher, so it
    // must be signed with the identical keypair. The keyring indexes keys by
    // plugin id; copying the unofficial keyring entry first makes init reuse it
    // (keyring-existing) instead of generating a mismatched fresh keypair.
    const keyringKeysDir = path.join(keyHome, "keys");
    for (const suffix of [".private.key", ".public.key"]) {
      fs.copyFileSync(
        path.join(keyringKeysDir, W605_PLUGIN_SPEC.unofficial.pluginId + suffix),
        path.join(keyringKeysDir, W605_PLUGIN_SPEC.weakProbe.pluginId + suffix)
      );
    }
    const weakProbe = buildOne({ spec: W605_PLUGIN_SPEC.weakProbe, workDir, outDir: resolvedOut, env });
    const keys = {
      format: "dis-w605-publisher-keys/v1",
      note: "Public publisher keys only. The ephemeral private keys used by this fixture build were deleted and must never be committed.",
      publishers: {
        [official.publisher_id]: official.public_key_base64,
        [unofficial.publisher_id]: unofficial.public_key_base64
      }
    };
    writeJson(path.join(resolvedOut, "publisher-keys.json"), keys);
    const manifest = {
      format: "dis-w605-example-fixtures/v1",
      generated_by: "tools/plugin-w605/build-example-plugins.mjs",
      zero_host_change: "plugins are installed only through signed-package install APIs; no host source or binary is edited",
      content_honesty: "signup links are SIMULATED demo links on the reserved .example TLD, never real entries; card-visible badges carry UNVERIFIED/SIMULATED",
      official,
      unofficial,
      weak_probe: weakProbe
    };
    writeJson(path.join(resolvedOut, "fixture-manifest.json"), manifest);
    return manifest;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(keyHome, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outIndex = process.argv.indexOf("--out");
  const outDir = outIndex >= 0 ? process.argv[outIndex + 1] : path.join(REPO_ROOT, "build/w605-plugin-fixtures");
  const manifest = buildW605ExamplePlugins(outDir);
  process.stdout.write(JSON.stringify({ ok: true, out_dir: path.resolve(outDir), manifest }, null, 2) + "\n");
}
