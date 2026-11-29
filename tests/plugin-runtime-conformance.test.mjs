import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { REPO_ROOT, loadHostApiMatrix } from "../packages/contracts/src/index.mjs";
import {
  validateBarePluginManifestSchema,
  validatePluginManifestContract
} from "../contracts/validation/plugin-extension-v2.mjs";
import { parsePluginHostApiV2 } from "../tools/contract-ci/contract-utils.mjs";
import {
  SUPPORTED_UI_SLOTS,
  parsePluginManifestJson,
  validatePluginManifest
} from "../packages/plugin-sdk/src/index.mjs";
import {
  RUNTIME_VALIDATION_CODES,
  runtimeHostApiEntry,
  validatePluginRuntimeSchema
} from "../packages/plugin-sdk/src/runtime-contract.mjs";
import { PLUGIN_INIT_TEMPLATES } from "../packages/plugin-sdk/src/templates.mjs";

const FIXTURE_ROOT = path.join(REPO_ROOT, "contracts/fixtures/plugins");
const FIXTURE_GROUPS = ["valid", "invalid"];

function fixtureExpectation(fileName) {
  if (fileName.startsWith("valid-")) return { valid: true, code: null };
  const match = fileName.match(/^invalid-(runtime_[a-z_]+)-/);
  assert.ok(match, `fixture name does not encode a runtime validation code: ${fileName}`);
  return { valid: false, code: match[1] };
}

function fixtureFiles() {
  return FIXTURE_GROUPS.flatMap((group) =>
    fs
      .readdirSync(path.join(FIXTURE_ROOT, group))
      .filter((name) => name.endsWith(".json"))
      .map((name) => ({ group, name }))
  ).sort((a, b) => a.name.localeCompare(b.name));
}

function readFixtureText(fileName) {
  for (const group of FIXTURE_GROUPS) {
    const candidate = path.join(FIXTURE_ROOT, group, fileName);
    if (fs.existsSync(candidate)) return fs.readFileSync(candidate, "utf8");
  }
  throw new Error("shared contract fixture is missing: " + fileName);
}

test("W6 契约：全部共享夹具逐件对照正式入口和 SDK 错误码", () => {
  const files = fixtureFiles();
  assert.ok(files.length >= 72, "共享夹具缺失：" + files.length);
  assert.ok(files.some((file) => file.group === "valid"), "缺少正例");
  assert.ok(files.some((file) => file.group === "invalid"), "缺少反例");

  for (const { group, name } of files) {
    const expected = fixtureExpectation(name);
    assert.equal(group, expected.valid ? "valid" : "invalid", name);
    const manifestText = fs.readFileSync(path.join(FIXTURE_ROOT, group, name), "utf8");
    const verdict = validatePluginManifestContract(manifestText);
    assert.deepEqual({ valid: verdict.valid, code: verdict.code }, expected, name);
    if (verdict.valid) {
      assert.equal(validatePluginManifest(manifestText).plugin_id, "org.example.runtime-fixture", name);
    } else {
      assert.throws(
        () => validatePluginManifest(manifestText),
        (error) => error.detail?.runtime_validation_code === verdict.code,
        name
      );
    }
  }
});

test("W6 契约：源词法和宿主版本由正式入口判定", () => {
  const sources = [
    "duplicate-top-level-key",
    "decimal-integer-min-host-api",
    "exponent-integer-min-host-api",
    "overlong-number-literal",
    "overlong-number-token-in-range"
  ];
  for (const file of sources) {
    const text = readFixtureText("invalid-runtime_schema_invalid-" + file + ".json");
    const verdict = validatePluginManifestContract(text);
    assert.equal(verdict.phase, "json_source", file);
  }
  const text = readFixtureText("invalid-runtime_host_api_out_of_range-host-api-out-of-range.json");
  const parsed = JSON.parse(text);
  assert.deepEqual(validateBarePluginManifestSchema(parsed), []);
  assert.equal(validatePluginManifestContract(text).phase, "host_api");
  const options = { hostApiVersion: parsed.min_host_api };
  assert.equal(validatePluginManifestContract(text, options).valid, true);
  assert.equal(validatePluginManifest(text, options).plugin_id, "org.example.runtime-fixture");
});

test("W6 契约：继承属性不能满足 SDK 的必填字段", () => {
  const value = JSON.parse(readFixtureText("valid-minimal.json"));
  const { plugin_id: pluginId, ...otherFields } = value;
  const inherited = Object.assign(Object.create({ plugin_id: pluginId }), otherFields);
  assert.throws(
    () => validatePluginManifest(inherited),
    (error) => error.detail?.runtime_validation_code === RUNTIME_VALIDATION_CODES.SCHEMA_INVALID &&
      error.detail?.missingProperty === "plugin_id"
  );
});

test("W6-00 parity gaps: legacy enum, ECMAScript whitespace, integer caps, and strict lexical JSON", () => {
  const legacy = validatePluginManifest(readFixtureText("valid-legacy-schema-version.json"));
  assert.equal(legacy.legacy_schema_version, "dis-campus-plugin/v1");

  const padded = validatePluginManifest(readFixtureText("valid-display-strings-padded-nonblank.json"));
  assert.equal(padded.name, "  Runtime Fixture Plugin  ");
  assert.equal(padded.ui_slots[0].title, "  Runtime Fixture Card  ");

  const controlWhitespaceName = validatePluginManifest(readFixtureText("valid-ecma-whitespace-u001e-name.json"));
  assert.equal(controlWhitespaceName.name, "\u001e");
  const hostBoundary = validatePluginManifest(readFixtureText("valid-host-api-int32-max.json"));
  assert.equal(hostBoundary.max_host_api, 2147483647);
  const sizeBoundary = validatePluginManifest(readFixtureText("valid-size-bytes-int32-max.json"));
  assert.equal(sizeBoundary.entry_artifacts[0].size_bytes, 2147483647);

  for (const fileName of [
    "invalid-runtime_schema_invalid-invalid-legacy-schema-version.json",
    "invalid-runtime_schema_invalid-blank-name.json",
    "invalid-runtime_schema_invalid-blank-ui-slot-title.json",
    "invalid-runtime_schema_invalid-decimal-integer-min-host-api.json",
    "invalid-runtime_schema_invalid-ecma-whitespace-feff-name.json",
    "invalid-runtime_schema_invalid-host-api-int32-overflow.json",
    "invalid-runtime_schema_invalid-size-bytes-int32-overflow.json",
    "invalid-runtime_schema_invalid-duplicate-top-level-key.json",
    "invalid-runtime_schema_invalid-overlong-number-literal.json",
    "invalid-runtime_schema_invalid-unknown-top-level-field.json",
    "invalid-runtime_schema_invalid-ui-slot-extra-field.json",
    "invalid-runtime_schema_invalid-command-extra-field.json"
  ]) {
    assert.throws(
      () => validatePluginManifest(readFixtureText(fileName)),
      (error) => error?.detail?.runtime_validation_code === "runtime_schema_invalid",
      fileName + " must fail with runtime_schema_invalid"
    );
  }

  assert.throws(
    () => validatePluginManifest(readFixtureText("invalid-runtime_signature_invalid-signature-extra-field.json")),
    (error) => error?.detail?.runtime_validation_code === "runtime_signature_invalid",
    "unknown signature fields must fail closed with runtime_signature_invalid"
  );
});

test("W6 契约：SDK 六个槽位及保留槽位逐项匹配权威矩阵", () => {
  const contract = parsePluginHostApiV2(loadHostApiMatrix());
  const runtime = runtimeHostApiEntry(2);
  assert.ok(runtime, "运行时资源缺少 host_api 2");
  assert.equal(runtime.format, "dis-extension/v2");
  assert.equal(runtime.dynamic_code_loading_allowed, contract.dynamicCodeLoadingAllowed);
  assert.deepEqual([...SUPPORTED_UI_SLOTS], contract.supportedUiSlots);
  assert.deepEqual(runtime.supported_ui_slots, contract.supportedUiSlots);
  assert.deepEqual(runtime.reserved_ui_slots, contract.reservedUiSlots);
});

test("W6 契约：旧版 SDK 清单适配后满足 v2 Schema", () => {
  const fromHostApiFixture = JSON.parse(readFixtureText(
    "invalid-runtime_schema_invalid-cloud-v1-with-draft-hostapi.json"
  ));
  const { hostApi, ...pureV1 } = fromHostApiFixture;
  assert.ok(hostApi);
  const legacy = validatePluginManifest(JSON.stringify(pureV1));
  assert.equal(legacy.schema_version, "dis-extension/v2");
  assert.equal(legacy.legacy_schema_version, "dis-campus-plugin/v1");
  assert.equal(legacy.plugin_id, "org.example.legacy-fixture");
  assert.deepEqual(validatePluginRuntimeSchema(legacy), []);
});

test("W6 契约债务台账保留生命周期和 AUTO-022 的结项证据", () => {
  const registryPath = path.join(REPO_ROOT, "packages/plugin-sdk/runtime/contract-debt.json");
  const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
  assert.match(registry.authority_notice, /not a contract/);
  assert.match(registry.authority_notice, /cloud-in-school\/contracts/);
  const byId = new Map((registry.debts || []).map((debt) => [debt.id, debt]));
  const expectedStatuses = new Map([
    ["PLUGIN_RUNTIME_SCHEMA_TRANSITION", "CLOSED_BY_W6_CONTRACT_SURFACE"],
    ["PLUGIN_RUNTIME_HOST_MATRIX_TRANSITION", "CLOSED_BY_W6_CONTRACT_SURFACE"],
    ["PLUGIN_RUNTIME_FIXTURES_OUTSIDE_CONTRACTS", "CLOSED_BY_W6_CONTRACT_SURFACE"],
    ["PLUGIN_INSTALL_REQUEST_CONTRACT_DRIFT", "CLOSED_BY_W6_CONTRACT_LIFECYCLE"],
    ["PLUGIN_LIFECYCLE_SECURITY_RUNTIME_EXTENSION", "CLOSED_BY_W6_CONTRACT_LIFECYCLE"],
    ["PLUGIN_COMMAND_INVOKE_CONTRACT_DRIFT", "CLOSED_BY_W6_CONTRACT_LIFECYCLE"]
  ]);
  for (const [id, expectedStatus] of expectedStatuses) {
    assert.ok(byId.has(id), "missing contract debt entry " + id);
    assert.equal(byId.get(id).status, expectedStatus);
    assert.ok(
      fs.existsSync(path.join(REPO_ROOT, byId.get(id).runtime_fact_source)),
      "runtime fact source must exist for " + id
    );
  }
  for (const id of [
    "PLUGIN_RUNTIME_SCHEMA_TRANSITION",
    "PLUGIN_RUNTIME_HOST_MATRIX_TRANSITION",
    "PLUGIN_RUNTIME_FIXTURES_OUTSIDE_CONTRACTS"
  ]) {
    assert.match(byId.get(id).resolution_evidence || "", /AUTO-022/, id + " 必须保留 AUTO-022 的结项证据");
  }
  for (const id of [
    "PLUGIN_INSTALL_REQUEST_CONTRACT_DRIFT",
    "PLUGIN_LIFECYCLE_SECURITY_RUNTIME_EXTENSION",
    "PLUGIN_COMMAND_INVOKE_CONTRACT_DRIFT"
  ]) {
    assert.ok(Array.isArray(byId.get(id).resolved_contract_fields), id + " must retain closed contract field evidence");
    assert.match(byId.get(id).resolution_evidence || "", /Plugin/, id + " must retain closure evidence");
  }
  assert.deepEqual(
    byId.get("PLUGIN_RUNTIME_SCHEMA_TRANSITION").resolved_contract_fields,
    ["type", "route", "url", "artifact_path"],
    "结项证据必须列出登记后的声明式命令字段"
  );
  assert.deepEqual(
    byId.get("PLUGIN_INSTALL_REQUEST_CONTRACT_DRIFT").unregistered_runtime_fields,
    ["artifact_map", "version", "school_id"],
    "install runtime-only fields must be itemized"
  );
  assert.ok(
    byId.get("PLUGIN_INSTALL_REQUEST_CONTRACT_DRIFT").contradictory_contract_fields.some((item) => item.startsWith("public_key_base64:")),
    "the install public_key_base64 trust-root contradiction must be explicit"
  );
  assert.deepEqual(
    byId.get("PLUGIN_LIFECYCLE_SECURITY_RUNTIME_EXTENSION").unregistered_runtime_fields,
    ["REVOKE_PERMISSION", "target_version", "permission", "scope", "admin_kill_switch", "school_id", "kill_switch_reason", "QUARANTINED", "pre_quarantine_status", "quarantine_reason", "quarantined_at"],
    "lifecycle runtime security extensions must be itemized completely"
  );
  assert.deepEqual(
    byId.get("PLUGIN_COMMAND_INVOKE_CONTRACT_DRIFT").unregistered_runtime_fields,
    ["payload", "requested_origin", "school_id"],
    "invoke runtime-only fields must be itemized"
  );
});

function assertManifestSchema(manifestPath) {
  const manifest = parsePluginManifestJson(fs.readFileSync(manifestPath, "utf8"));
  assert.deepEqual(validatePluginRuntimeSchema(manifest), [], manifestPath);
  const normalized = validatePluginManifest(manifest);
  assert.equal(normalized.schema_version, "dis-extension/v2");

  const missingPluginId = { ...manifest };
  delete missingPluginId.plugin_id;
  const issues = validatePluginRuntimeSchema(missingPluginId);
  assert.ok(issues.some((issue) => issue.keyword === "required" && issue.missingProperty === "plugin_id"), manifestPath);
  assert.throws(
    () => validatePluginManifest(missingPluginId),
    (error) => error.detail?.runtime_validation_code === RUNTIME_VALIDATION_CODES.SCHEMA_INVALID,
    manifestPath
  );
  return normalized;
}

test("W6 契约：两份签名示例通过正式 Schema，移除必填字段后拒绝", () => {
  for (const dirName of ["hello-campus-plugin", "parcel-station-plugin"]) {
    assertManifestSchema(path.join(REPO_ROOT, "examples", dirName, "manifest.json"));
  }
});

test("W6-00 honest guide: documented CLI, slots, permissions, and boundaries match runtime facts", () => {
  const scriptPath = path.join(REPO_ROOT, "tools/plugin-sdk/check-guide-consistency.mjs");
  const output = execFileSync("node", [scriptPath], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.match(output, /PLUGIN-GUIDE PASS/);
});

test("W6 契约：CLI init 四种输出通过正式 Schema，移除必填字段后拒绝", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cis-w6-cli-init-"));
  try {
    const cliPath = path.join(REPO_ROOT, "packages/plugin-sdk/bin/dis-plugin.mjs");
    const keyHome = path.join(tmpDir, "keyring");
    for (const template of PLUGIN_INIT_TEMPLATES) {
      const pluginDir = path.join(tmpDir, template);
      const pluginId = "org.example.w600-" + template;
      const args = [cliPath, "init", pluginDir, "--id", pluginId];
      if (template !== "legacy") args.push("--template", template);
      execFileSync(process.execPath, args, {
        stdio: "pipe",
        env: { ...process.env, DIS_PLUGIN_KEY_HOME: keyHome }
      });
      assert.equal(assertManifestSchema(path.join(pluginDir, "manifest.json")).plugin_id, pluginId);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
