#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { scanLines } from "./scan.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCAN = path.join(SCRIPT_DIR, "scan.mjs");

const join = (...parts) => parts.join("");
const dollar = String.fromCharCode(36);
const braceOpen = String.fromCharCode(123);
const braceClose = String.fromCharCode(125);
const template = name => dollar + braceOpen + name + braceClose;

const synthetic = {
  jsonPassword: join("json-", "secret-", "1234"),
  jsonApiKey: join("json-", "api-", "key-1234"),
  jsonApiToken: join("json-", "api-", "token-1234"),
  lowerApiToken: join("lower-", "api-", "token-123"),
  upperApiToken: join("upper-", "api-", "token-123"),
  jsonBearerToken: join("json-", "bearer-", "token-12345"),
  csrfToken: join("csrf-", "token-", "1234"),
  loginToken: join("login-", "token-", "1234"),
  privateToken: join("private-", "token-", "1234"),
  yamlListSecret: join("yaml-", "list-", "secret-1234"),
  yamlInlineSecret: join("yaml-", "inline-", "secret-1234"),
  yamlBlockSecret: join("yaml-", "block-", "secret-1234"),
  bigChunkSecret: join("big-", "chunk-", "secret-123"),
  yamlPasswordKey: join("pass", "word"),
  ipv4Sentence: join("10.9.", "8.7"),
  ipv6Compressed: join("fd", "00::"),
  yamlPassword: join("yaml-", "secret-", "1234"),
  yamlApiKey: join("yaml-", "api-", "key-1234"),
  yamlQuotedPassword: join("yaml-", "quoted-", "secret-1234"),
  lowerEnvPassword: join("lower-", "env-", "secret-123"),
  upperApiKey: join("upper-", "api-", "key-123"),
  lowerSessionToken: join("lower-", "session-", "token-123"),
  bearerToken: join("abcdef", "1234567890", "abcdef"),
  pgpHeader: join("-----BEGIN ", "PGP PRIVATE ", "KEY BLOCK-----"),
  pemHeader: join("-----BEGIN ", "PRIVATE KEY-----"),
  argExtra: join("runtime-", "arg-", "extra-value"),
  envExtra: join("runtime-", "env-", "extra-value"),
  serverBackupPath: join("/", "var", "/backups/demo/db.sql"),
  serverRootPath: join("/", "root", "/apps/demo-service"),
  serverSrvPath: join("/", "srv", "/demo-host/repos/app.git"),
  serverOptPath: join("/", "opt", "/demo-service/.data/state.json"),
  serverOptSentencePath: join("/", "opt", "/demo-service/bin"),
  serverHomebrewTraversalPath: join("/", "opt", "/homebrew/../prod-deploy/run.sh"),
  serverUnicodeOptPath: join("/", "opt", "/中文部署/app"),
  serverUrlQueryBackupPath: "https://example.com/debug?path=" + ["", "var", "backups", "leak"].join("/"),
  serverPipeOptPath: "https://example.com|" + ["", "opt", "prod-tool", "run.sh"].join("/")
};

function writeFiles(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(root, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
  }
}

function git(root, args) {
  execFileSync("git", ["-C", root, ...args], { stdio: ["ignore", "ignore", "pipe"] });
}

function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cis-secret-scan-selftest-"));
  writeFiles(root, {
    "tools/secret-scan/allowlist.txt": "",
    ...files
  });
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "selftest@localhost"]);
  git(root, ["config", "user.name", "secret-scan-selftest"]);
  git(root, ["add", "."]);
  return root;
}

function runScan(root, extraArgs, extraEnv) {
  const args = [SCAN, "--root", root, "--format", "json", ...extraArgs];
  const options = {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...extraEnv }
  };
  try {
    const stdout = execFileSync(process.execPath, args, options);
    return { rc: 0, result: JSON.parse(stdout), stderr: "" };
  } catch (error) {
    const stdout = error.stdout ? String(error.stdout) : "";
    let result = null;
    try {
      result = JSON.parse(stdout);
    } catch {
      // Keep null and report below.
    }
    return { rc: error.status ?? 2, result, stderr: error.stderr ? String(error.stderr) : "", stdout };
  }
}

function assert(condition, message) {
  if (!condition) throw new Error("SECRET_SCAN_SELFTEST_FAIL " + message);
}

function ruleCounts(result) {
  const counts = new Map();
  for (const finding of result.findings) counts.set(finding.rule, (counts.get(finding.rule) || 0) + 1);
  return counts;
}

const positiveRoot = makeRepo({
  "config.json": "{\"password\":\"" + synthetic.jsonPassword + "\",\"nested\":{\"apiKey\":\"" + synthetic.jsonApiKey + "\"},\"apiToken\":\"" + synthetic.jsonApiToken + "\",\"csrfToken\":\"" + synthetic.csrfToken + "\",\"loginToken\":\"" + synthetic.loginToken + "\",\"privateToken\":\"" + synthetic.privateToken + "\"}\n",
  "config.yaml": [
    "password: " + synthetic.yamlPassword,
    "apiKey: " + synthetic.yamlApiKey,
    "quoted_password: \"" + synthetic.yamlQuotedPassword + "\"",
    "- " + synthetic.yamlPasswordKey + ": " + synthetic.yamlListSecret,
    "- { " + synthetic.yamlPasswordKey + ": " + synthetic.yamlInlineSecret + " }",
    synthetic.yamlPasswordKey + ": |",
    "  " + synthetic.yamlBlockSecret,
    ""
  ].join("\n"),
  "shell.sh": [
    "password=" + synthetic.lowerEnvPassword,
    "API_KEY=" + synthetic.upperApiKey,
    "api_token=" + synthetic.lowerApiToken,
    "API_TOKEN=" + synthetic.upperApiToken,
    "export session_token=" + synthetic.lowerSessionToken,
    ""
  ].join("\n"),
  "http.txt": "Authorization: Bearer " + synthetic.bearerToken + "\n",
  "json-auth.json": "{\"Authorization\":\"Bearer " + synthetic.jsonBearerToken + "\"}\n",
  "network.txt": "sentence end IPv4: " + synthetic.ipv4Sentence + ".\ncompressed IPv6: " + synthetic.ipv6Compressed + "\n",
  "pgp.asc": synthetic.pgpHeader + "\n",
  "pem.key": synthetic.pemHeader + "\n",
  "extra-arg.txt": "literal=" + synthetic.argExtra + "\n",
  "extra-env.txt": "literal=" + synthetic.envExtra + "\n",
  "server-paths.txt": [
    "backup=" + synthetic.serverBackupPath,
    "root_dir=" + synthetic.serverRootPath,
    "srv_dir=" + synthetic.serverSrvPath,
    "opt_dir=" + synthetic.serverOptPath,
    "sentence end path: " + synthetic.serverOptSentencePath + ".",
    "homebrew_traversal=" + synthetic.serverHomebrewTraversalPath,
    "unicode_opt_dir=" + synthetic.serverUnicodeOptPath,
    "url_query_backup=" + synthetic.serverUrlQueryBackupPath,
    "pipe_opt_path=" + synthetic.serverPipeOptPath,
    ""
  ].join("\n")
});

const negativeRoot = makeRepo({
  "config.json": "{\"password\":\"" + template("JSON_PASSWORD") + "\"}\n",
  "config.yaml": "password: <yaml-password>\n",
  "shell.sh": [
    "password=" + dollar + "PASSWORD_VALUE",
    "api_key=" + template("API_KEY_VALUE"),
    ""
  ].join("\n"),
  "http.txt": "Authorization: Bearer " + template("TOKEN_VALUE") + "\n",
  "json-auth-negative.json": "{\"Authorization\":\"Bearer " + template("TOKEN_VALUE") + "\"}\n",
  "code.js": "const matchedToken = \"abcdef123456\";\nconst mutationToken = \"abcdef123456\";\nconst mode = hasValidClaimToken ? \"HIGH_ENTROPY_CLAIM_TOKEN\" : \"TRUSTED_UNIQUE_SSO_SUBJECT\";\n",
  ".env.example": "PASSWORD=<example-password>\n",
  "note.txt": "password and token fields are documented here without assignment. Local worktree /Volumes/example/campus-worktrees/repo/branch is allowed.\n",
  "server-paths.txt": [
    "homebrew_root=/opt/homebrew",
    "homebrew_bin=/opt/homebrew/bin/node",
    "container_data=/app/.data/cloud-state.json",
    "var_log=/var/log/demo.log",
    "api_url=https://example.test/api/v1/opt/items",
    "placeholder_doc=/var/backups/<backup-name>",
    "bare_prefix=" + join("/", "srv", "/."),
    "ipv6_opt_url=\"https://[2001:db8::1]/opt/demo\"",
    "ipv6_srv_url=\"https://[::1]/srv/status\"",
    "tilde_srv=~/srv/example",
    "home_opt=" + template("HOME") + join("/", "opt", "/demo"),
    "unicode_prefix=构建/opt/demo",
    ""
  ].join("\n")
});

{
  const bigPath = path.join(positiveRoot, "big-chunked.txt");
  const filler = "safe filler line for chunked scanning\n";
  const fillerBlock = filler.repeat(1024);
  const targetBytes = 20 * 1024 * 1024 + 4096;
  let written = 0;
  while (written < targetBytes) {
    fs.appendFileSync(bigPath, fillerBlock);
    written += Buffer.byteLength(fillerBlock);
  }
  fs.appendFileSync(bigPath, "password=" + synthetic.bigChunkSecret + "\n");
  git(positiveRoot, ["add", "big-chunked.txt"]);
}

try {
  const positive = runScan(positiveRoot, ["--extra-literal", synthetic.argExtra], {
    CIS_SECRET_SCAN_EXTRA_LITERALS: synthetic.envExtra,
    CIS_CAMPUS_ROOT: positiveRoot
  });
  assert(positive.rc === 1 && positive.result, "positive fixture should exit 1 with JSON findings; rc=" + positive.rc + " stderr=" + positive.stderr);
  assert(positive.result.root === "<campus-root>", "JSON root should redact CIS_CAMPUS_ROOT; got " + positive.result.root);
  const counts = ruleCounts(positive.result);
  assert((counts.get("sensitive-assignment") || 0) >= 18, "quoted/unquoted JSON/YAML/list/block/inline, token suffix variants, lowercase/uppercase env, and chunked assignments not fully detected; got " + (counts.get("sensitive-assignment") || 0));
  assert((counts.get("authorization-bearer") || 0) === 2, "plain and JSON Authorization Bearer values not detected; got " + (counts.get("authorization-bearer") || 0));
  assert((counts.get("ip-literal") || 0) === 1, "sentence-ending IPv4 not detected");
  assert((counts.get("ip-literal-v6") || 0) === 1, "compressed single-hextet IPv6 not detected");
  assert((counts.get("pgp-private-key-header") || 0) === 1, "PGP private key header not detected");
  assert((counts.get("private-key-header") || 0) === 1, "PEM private key header not detected");
  assert((counts.get("extra-literal") || 0) === 2, "argument and environment supplied extra literals not detected; got " + (counts.get("extra-literal") || 0));
  assert((counts.get("server-physical-path") || 0) === 9, "server physical paths not fully detected; got " + (counts.get("server-physical-path") || 0));
  assert(positive.result.findings.length === 35, "unexpected positive finding count; got " + positive.result.findings.length);

  const login = "orchard";
  const loginRoot = makeRepo({
    "业务.txt": "orchardBalance = 2\n--xp-orchard: red\nconst orchard = 3\n",
    "账号.txt": [
      login, "用户名：" + login, "ssh " + login + "@example.invalid",
      "dir=" + ["", "home", login, "work"].join("/"), "user = '" + login + "'",
      "orchardBalance; login: " + login
    ].join("\n")
  });
  try {
    const local = runScan(loginRoot, [], { CIS_SCAN_LOCAL_LOGIN: login });
    assert(local.rc === 1 && ruleCounts(local.result).get("local-login") === 6, "账号上下文识别不正确");
    const strict = runScan(loginRoot, ["--extra-literal", login], { CIS_SCAN_LOCAL_LOGIN: login });
    assert(ruleCounts(strict.result).get("extra-literal") === 9, "显式字面量仍应检查全部出现行");
  } finally {
    fs.rmSync(loginRoot, { recursive: true, force: true });
  }
  const negative = runScan(negativeRoot, [], {});
  assert(negative.rc === 0 && negative.result, "negative fixture should exit 0 with JSON result; rc=" + negative.rc + " stderr=" + negative.stderr);
  assert(negative.result.findings.length === 0, "negative fixture should have zero findings, got " + negative.result.findings.length);

  const redosLine = ["", "opt", ".".repeat(100000) + "a"].join("/");
  const redosFindings = [];
  const redosStart = performance.now();
  scanLines([redosLine], 1, {
    findings: redosFindings,
    seen: new Set(),
    file: "redos-regression.txt",
    allowlist: [],
    runtimeNeedles: [],
    yamlState: { pending: false, indent: 0 }
  });
  const redosElapsedMs = performance.now() - redosStart;
  assert(redosElapsedMs < 2000, "server-physical-path scanLines should run in linear time (<2000ms); got " + redosElapsedMs.toFixed(1) + "ms");
  assert(
    redosFindings.length === 1 && redosFindings[0].rule === "server-physical-path" && redosFindings[0].line === 1,
    "server-physical-path ReDoS regression should produce exactly 1 server-physical-path finding; got " + JSON.stringify(redosFindings)
  );

  console.log("SECRET_SCAN_SELFTEST_PASS positiveFindings=" + positive.result.findings.length + " negativeFindings=0");
} finally {
  fs.rmSync(positiveRoot, { recursive: true, force: true });
  fs.rmSync(negativeRoot, { recursive: true, force: true });
}
