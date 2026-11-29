import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { jsonNumberLiteralAt, parseJsonWithNumberLiterals } from "./json-source.mjs";

export const PLUGIN_MANIFEST_SCHEMA_PATH = fileURLToPath(
  new URL("../schemas/plugin-extension-v2.schema.json", import.meta.url)
);

export function loadPluginManifestSchema() {
  return JSON.parse(readFileSync(PLUGIN_MANIFEST_SCHEMA_PATH, "utf8"));
}

const manifestSchema = loadPluginManifestSchema();
const { jsonSource, hostApi, legacyCloudInput } = manifestSchema["x-dis-validation"];
const legacyCloudFields = new Set(legacyCloudInput.allowedFields);

const supportedSchemaKeywords = new Set([
  "$schema", "$id", "$defs", "$ref", "title", "description", "x-dis-validation",
  "type", "required", "properties", "additionalProperties", "enum", "const",
  "minLength", "maxLength", "pattern", "minimum", "maximum", "minItems", "items"
]);

function checkSupportedSchema(schema) {
  for (const keyword of Object.keys(schema)) {
    if (!supportedSchemaKeywords.has(keyword)) throw new Error("插件 Schema 校验器未实现 " + keyword);
  }
  for (const child of Object.values(schema.properties ?? {})) checkSupportedSchema(child);
  for (const child of Object.values(schema.$defs ?? {})) checkSupportedSchema(child);
  if (schema.items) checkSupportedSchema(schema.items);
}

checkSupportedSchema(manifestSchema);

export const DEFAULT_PLUGIN_HOST_API_VERSION = hostApi.defaultVersion;

export const RUNTIME_VALIDATION_CODES = Object.freeze({
  SCHEMA_INVALID: "runtime_schema_invalid",
  FORMAT_UNSUPPORTED: "runtime_format_unsupported",
  HOST_API_RANGE_INVALID: "runtime_host_api_range_invalid",
  HOST_API_OUT_OF_RANGE: "runtime_host_api_out_of_range",
  PERMISSION_UNKNOWN: "runtime_permission_unknown",
  ORIGIN_INVALID: "runtime_origin_invalid",
  SLOT_UNKNOWN: "runtime_slot_unknown",
  PATH_UNSAFE: "runtime_path_unsafe",
  DIGEST_INVALID: "runtime_digest_invalid",
  SIGNATURE_INVALID: "runtime_signature_invalid"
});

function typeOfJson(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number" && Number.isInteger(value)) return "integer";
  return typeof value;
}

function typeMatches(value, expected) {
  if (expected === "integer") return typeof value === "number" && Number.isInteger(value);
  if (expected === "number") return typeof value === "number" && Number.isFinite(value);
  if (expected === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
  if (expected === "array") return Array.isArray(value);
  return typeof value === expected;
}

function issue(path, keyword, message, extra = {}) {
  return { path, keyword, message, ...extra };
}

function validateJsonSchemaValue(value, schema, currentPath = "$", issues = []) {
  if (schema.$ref) {
    const prefix = "#/$defs/";
    const name = schema.$ref.slice(prefix.length);
    if (!schema.$ref.startsWith(prefix) || !Object.hasOwn(manifestSchema.$defs, name)) {
      throw new Error("插件 Schema 包含无效的本地引用 " + schema.$ref);
    }
    return validateJsonSchemaValue(value, manifestSchema.$defs[name], currentPath, issues);
  }

  // 先判定类型，再按枚举或模式归类，保证结构错误和领域错误的错误码可区分。
  if (schema.type && !typeMatches(value, schema.type)) {
    issues.push(
      issue(
        currentPath,
        "type",
        `${currentPath} must be ${schema.type}, got ${typeOfJson(value)}`
      )
    );
    return issues;
  }
  if (schema.const !== undefined && value !== schema.const) {
    issues.push(issue(currentPath, "const", `${currentPath} must equal ${JSON.stringify(schema.const)}`));
    return issues;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    issues.push(issue(currentPath, "enum", `${currentPath} must be one of ${schema.enum.join(", ")}`));
    return issues;
  }

  if (schema.type === "string" && typeof value === "string") {
    const length = Array.from(value).length;
    if (schema.minLength !== undefined && length < schema.minLength) {
      issues.push(issue(currentPath, "minLength", `${currentPath} is shorter than ${schema.minLength} characters`));
    }
    if (schema.maxLength !== undefined && length > schema.maxLength) {
      issues.push(issue(currentPath, "maxLength", `${currentPath} is longer than ${schema.maxLength} characters`));
    }
    if (schema.pattern && !(new RegExp(schema.pattern, "u").test(value))) {
      issues.push(issue(currentPath, "pattern", `${currentPath} does not match required pattern`));
    }
  }

  if ((schema.type === "integer" || schema.type === "number") && typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push(issue(currentPath, "minimum", `${currentPath} must be >= ${schema.minimum}`));
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push(issue(currentPath, "maximum", `${currentPath} must be <= ${schema.maximum}`));
    }
  }

  if (schema.type === "array" && Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push(issue(currentPath, "minItems", `${currentPath} must contain at least ${schema.minItems} items`));
    }
    if (schema.items) {
      value.forEach((item, index) => {
        validateJsonSchemaValue(item, schema.items, `${currentPath}[${index}]`, issues);
      });
    }
  }

  if (schema.type === "object" && value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const requiredKey of schema.required || []) {
      if (!Object.hasOwn(value, requiredKey)) {
        issues.push(
          issue(currentPath, "required", `${currentPath} is missing required property ${requiredKey}`, {
            missingProperty: requiredKey
          })
        );
      }
    }
    const properties = schema.properties || {};
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(properties, key)) {
          issues.push(
            issue(`${currentPath}.${key}`, "additionalProperties", `${currentPath}.${key} is not an allowed property`, {
              additionalProperty: key
            })
          );
        }
      }
    }
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (Object.hasOwn(value, key)) {
        validateJsonSchemaValue(value[key], propertySchema, `${currentPath}.${key}`, issues);
      }
    }
  }
  return issues;
}

/** 只校验已解析 JSON 值的结构。 */
export function validateBarePluginManifestSchema(value) {
  return validateJsonSchemaValue(value, manifestSchema);
}

/** 保留源数字记号，拒绝重复键及超过契约长度的数字记号。 */
export function parsePluginManifestSource(source) {
  if (typeof source !== "string") throw new TypeError("插件清单输入必须是原始 JSON 文本");
  return parseJsonWithNumberLiterals(source, jsonSource);
}

/** 云端 v1 投影前的字段检查。纯 v1 清单由宿主自己的兼容适配器处理。 */
export function legacyCloudProjectionIssue(value) {
  if (!value || !Object.hasOwn(value, "schema_version") ||
      value.schema_version !== legacyCloudInput.schemaVersion) return null;
  const field = Object.keys(value).find((key) => !legacyCloudFields.has(key));
  return field === undefined ? null : issue(
    "$." + field,
    "additionalProperties",
    "旧版云端清单包含未声明字段 " + field
  );
}

function integerLiteralIssues(value) {
  if (!value || typeof value !== "object") return [];
  const { root, arrayItems } = jsonSource.integerLiteralFields;
  const paths = root.map((key) => "$." + key);
  for (const [arrayKey, fields] of Object.entries(arrayItems)) {
    if (!Object.hasOwn(value, arrayKey) || !Array.isArray(value[arrayKey])) continue;
    value[arrayKey].forEach((entry, index) => {
      for (const field of fields) paths.push("$." + arrayKey + "[" + index + "]." + field);
    });
  }

  const issues = [];
  for (const path of paths) {
    const literal = jsonNumberLiteralAt(value, path);
    if (literal !== null && !/^-?[0-9]+$/.test(literal)) {
      issues.push(issue(path, "integerLiteral", "字段必须使用 JSON 整数字面量"));
    }
  }
  return issues;
}

/** SDK 已解析值的结构诊断，按需利用解析器保留的数字记号。 */
export function validatePluginManifestStructure(value) {
  return [...validateBarePluginManifestSchema(value), ...integerLiteralIssues(value)];
}

export function runtimeValidationCodeForSchemaIssue(item) {
  const pathText = item?.path || "";
  const missing = item?.missingProperty || "";
  if (pathText === "$.schema_version" || missing === "schema_version") {
    return item.keyword === "enum" ? RUNTIME_VALIDATION_CODES.FORMAT_UNSUPPORTED : RUNTIME_VALIDATION_CODES.SCHEMA_INVALID;
  }
  if (pathText.startsWith("$.allowed_origins[")) {
    return item.keyword === "pattern" ? RUNTIME_VALIDATION_CODES.ORIGIN_INVALID : RUNTIME_VALIDATION_CODES.SCHEMA_INVALID;
  }
  if (pathText.startsWith("$.permissions") || pathText.includes("required_permission")) {
    return item.keyword === "enum" ? RUNTIME_VALIDATION_CODES.PERMISSION_UNKNOWN : RUNTIME_VALIDATION_CODES.SCHEMA_INVALID;
  }
  if (pathText.startsWith("$.ui_slots") && pathText.endsWith(".slot_id")) {
    return item.keyword === "enum" ? RUNTIME_VALIDATION_CODES.SLOT_UNKNOWN : RUNTIME_VALIDATION_CODES.SCHEMA_INVALID;
  }
  if (pathText.startsWith("$.entry_artifacts") && pathText.endsWith(".sha256")) {
    return item.keyword === "pattern" ? RUNTIME_VALIDATION_CODES.DIGEST_INVALID : RUNTIME_VALIDATION_CODES.SCHEMA_INVALID;
  }
  if (item?.keyword === "pattern" &&
      /^\$\.(?:entry_artifacts\[\d+\]\.path|commands\[\d+\]\.artifact_path)$/.test(pathText)) {
    return RUNTIME_VALIDATION_CODES.PATH_UNSAFE;
  }
  if (pathText === "$.signature" || pathText.startsWith("$.signature.")) {
    return RUNTIME_VALIDATION_CODES.SIGNATURE_INVALID;
  }
  return RUNTIME_VALIDATION_CODES.SCHEMA_INVALID;
}

function rejection(code, phase, issues) {
  return { valid: false, code, phase, issues };
}

/** 校验已解析的 v2 值。数字记号检查需要 parsePluginManifestSource 保留的来源信息。 */
export function validatePluginManifestValue(value, { hostApiVersion = DEFAULT_PLUGIN_HOST_API_VERSION } = {}) {
  const legacyIssue = legacyCloudProjectionIssue(value);
  if (legacyIssue) {
    return rejection(RUNTIME_VALIDATION_CODES.SCHEMA_INVALID, "legacy_projection", [legacyIssue]);
  }
  const schemaIssues = validateBarePluginManifestSchema(value);
  if (schemaIssues.length > 0) {
    return rejection(runtimeValidationCodeForSchemaIssue(schemaIssues[0]), "schema", schemaIssues);
  }
  const literalIssues = integerLiteralIssues(value);
  if (literalIssues.length > 0) {
    return rejection(RUNTIME_VALIDATION_CODES.SCHEMA_INVALID, "json_source", literalIssues);
  }

  const minHostApi = value[hostApi.minimumField];
  const maxHostApi = value[hostApi.maximumField];
  const range = { min_host_api: minHostApi, max_host_api: maxHostApi };
  if (hostApi.requireOrderedRange && minHostApi > maxHostApi) {
    return rejection(RUNTIME_VALIDATION_CODES.HOST_API_RANGE_INVALID, "host_api", [
      issue("$", "orderedHostApiRange", "宿主 API 区间倒置", range)
    ]);
  }
  if (hostApi.requireCurrentInRange && (hostApiVersion < minHostApi || hostApiVersion > maxHostApi)) {
    return rejection(RUNTIME_VALIDATION_CODES.HOST_API_OUT_OF_RANGE, "host_api", [
      issue("$", "currentHostApiInRange", "宿主 API 版本不在清单范围内", {
        ...range,
        current_host_api: hostApiVersion
      })
    ]);
  }
  return { valid: true, code: null, phase: null, issues: [] };
}

/** 正式契约入口。输入原始 JSON 文本，返回统一错误码和判定阶段。 */
export function validatePluginManifestContract(source, options) {
  let value;
  try {
    value = parsePluginManifestSource(source);
  } catch (error) {
    return rejection(RUNTIME_VALIDATION_CODES.SCHEMA_INVALID, "json_source", [
      issue("$", "jsonSource", error.message)
    ]);
  }
  return validatePluginManifestValue(value, options);
}
