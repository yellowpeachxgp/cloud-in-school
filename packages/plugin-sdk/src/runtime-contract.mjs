import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ContractError } from "../../contracts/src/index.mjs";
import { RUNTIME_VALIDATION_CODES, validatePluginManifestValue } from "../../../contracts/validation/plugin-extension-v2.mjs";

export {
  PLUGIN_MANIFEST_SCHEMA_PATH as RUNTIME_PLUGIN_SCHEMA_PATH,
  loadPluginManifestSchema as loadRuntimePluginManifestSchema,
  runtimeValidationCodeForSchemaIssue,
  validatePluginManifestStructure as validatePluginRuntimeSchema
} from "../../../contracts/validation/plugin-extension-v2.mjs";
export { RUNTIME_VALIDATION_CODES };

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const RUNTIME_HOST_API_MATRIX_PATH = path.resolve(
  __dirname,
  "../runtime/host-api-matrix.json"
);

export function loadRuntimeHostApiMatrix() {
  return JSON.parse(fs.readFileSync(RUNTIME_HOST_API_MATRIX_PATH, "utf8"));
}

export function runtimeHostApiEntry(hostApiVersion = 2) {
  const matrix = loadRuntimeHostApiMatrix();
  return (matrix.host_api_versions || []).find((entry) => entry.host_api === hostApiVersion) || null;
}

export function runtimeSupportedUiSlots(hostApiVersion = 2) {
  return Object.freeze([...(runtimeHostApiEntry(hostApiVersion)?.supported_ui_slots || [])]);
}

export const RUNTIME_UI_SLOTS = runtimeSupportedUiSlots(2);

function contractErrorCodeForRuntimeValidation(runtimeCode) {
  if (runtimeCode === RUNTIME_VALIDATION_CODES.PERMISSION_UNKNOWN) return "PLUGIN_PERMISSION_DENIED";
  if (
    runtimeCode === RUNTIME_VALIDATION_CODES.DIGEST_INVALID ||
    runtimeCode === RUNTIME_VALIDATION_CODES.SIGNATURE_INVALID
  ) {
    return "PLUGIN_SIGNATURE_INVALID";
  }
  return "BAD_REQUEST";
}

export function pluginManifestValidationError(runtimeCode, message, detail = {}) {
  return new ContractError(contractErrorCodeForRuntimeValidation(runtimeCode), message, {
    runtime_validation_code: runtimeCode,
    ...detail
  });
}

export function assertPluginRuntimeContract(manifest, hostApiVersion) {
  const verdict = validatePluginManifestValue(manifest, { hostApiVersion });
  if (verdict.valid) return;
  const { path, keyword, message, ...detail } = verdict.issues[0];
  throw pluginManifestValidationError(verdict.code, message, {
    ...detail,
    schema_path: path,
    schema_keyword: keyword,
    issue_count: verdict.issues.length
  });
}
