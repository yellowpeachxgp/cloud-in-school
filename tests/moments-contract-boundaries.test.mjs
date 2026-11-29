import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";
import { REPO_ROOT, loadOpenApiText } from "../packages/contracts/src/index.mjs";
import {
  openApiOperationLines,
  parseEndpointInventory,
  parseOpenApiOperations,
  parseOperationSecurity,
  routeKey
} from "../tools/contract-ci/contract-utils.mjs";

const momentsPrefix = "/api/v1/moments";
const postPath = momentsPrefix + "/posts/mp_contract_demo";
const bookPath = momentsPrefix + "/books/mb_contract_demo";

const optionalOperations = new Set([
  "getMomentsSnapshot",
  "addMomentsPostComment",
  "mutateMomentsPost",
  "mutateMomentsBookListing"
]);

const requiredOperations = new Set([
  "createMomentsPost",
  "createMomentsContactRequest",
  "listMomentsContactRequests",
  "handleMomentsContactRequestAction",
  "createMomentsBookListing",
  "upsertAntiLostTag"
]);

test("C28：标准 security 分别声明匿名、Bearer 和网页会话", () => {
  const openApi = loadOpenApiText();
  const lines = openApi.split(/\r?\n/);
  const operations = parseOpenApiOperations(openApi).filter(({ path }) =>
    path.startsWith(momentsPrefix + "/") || path === "/claim/{tagCode}");
  const inventory = parseEndpointInventory(fs.readFileSync(
    path.join(REPO_ROOT, "contracts/endpoints/endpoint-inventory.yaml"), "utf8"));
  const inventoryByKey = new Map(inventory.map((endpoint) => [routeKey(endpoint), endpoint]));

  assert.equal(operations.length, 13);
  assert.equal(operations.filter((operation) => optionalOperations.has(operation.operationId)).length, 4);
  assert.equal(operations.filter((operation) => requiredOperations.has(operation.operationId)).length, 6);
  assert.doesNotMatch(openApi, /x-dis-optional-security/);
  assert.match(openApi, /^    bearerAuth:\n      type: http\n      scheme: bearer$/m);
  assert.match(openApi, /^    webSessionCookie:\n      type: apiKey\n      in: cookie\n      name: dis_web_session$/m);

  for (const operation of operations) {
    const key = routeKey(operation);
    const sessionAuth = inventoryByKey.get(key).sessionAuth;
    const security = parseOperationSecurity(lines, operation);
    assert.ok(security, key);
    const alternatives = security.alternatives.map((requirement) => Object.keys(requirement)[0] ?? "").sort();
    if (optionalOperations.has(operation.operationId)) {
      assert.equal(sessionAuth, "optional", key);
      assert.deepEqual(alternatives, ["", "bearerAuth", "webSessionCookie"], key);
    } else if (requiredOperations.has(operation.operationId)) {
      assert.equal(sessionAuth, "required", key);
      assert.deepEqual(alternatives, ["bearerAuth", "webSessionCookie"], key);
    } else {
      assert.equal(sessionAuth, "none", key);
      assert.deepEqual(alternatives, [], key);
    }
  }
});

test("C28：匿名分支维持公开投影，Bearer 与 Cookie 单独成立，受保护分支仍拒绝匿名", async () => {
  const app = createCampusCloudApp({ requireAdminAccess: false });
  const user = app.store.findOrCreateCloudUser({
    issuer: "https://example.test",
    subject: "c28-contract-demo-owner",
    username: "合成帖主",
    role: "user"
  });
  const session = app.identity.issueDeviceSession(user, "C28 合成设备");
  const bearerHeaders = { authorization: "Bearer " + session.access_token };
  const cookieValue = app.identity.signWebSessionCookie({
    cloudUserId: user.id,
    accessToken: session.access_token,
    refreshToken: session.refresh_token
  });
  const cookieHeaders = { cookie: "dis_web_session=" + encodeURIComponent(cookieValue) };
  const post = { id: "mp_contract_demo", title: "合成水壶", contact: "合成联系占位", contact_visibility: "ON_REQUEST" };
  const book = { id: "mb_contract_demo", title: "合成教材" };
  const tag = { tag_code: "HAUT-TAG-C28DEMO", item_name: "合成卡套" };
  const createPost = await app.inject({ method: "POST", url: momentsPrefix + "/posts", headers: bearerHeaders, body: post });
  const createBook = await app.inject({ method: "POST", url: momentsPrefix + "/books", headers: bearerHeaders, body: book });
  const upsertTag = await app.inject({ method: "POST", url: momentsPrefix + "/anti-lost-tags", headers: cookieHeaders, body: tag });
  assert.equal(createPost.status, 201);
  assert.equal(createBook.status, 201);
  assert.equal(upsertTag.status, 200);

  const guest = await app.inject({ url: momentsPrefix + "/snapshot" });
  assert.equal(guest.status, 200);
  assert.equal(guest.body.data.posts[0].viewer_role, "GUEST");
  assert.notEqual(guest.body.data.posts[0].contact, post.contact);
  assert.deepEqual(guest.body.data.anti_lost_tags, []);
  for (const headers of [bearerHeaders, cookieHeaders]) {
    const owned = await app.inject({ url: momentsPrefix + "/snapshot", headers });
    assert.equal(owned.status, 200);
    assert.equal(owned.body.data.posts[0].viewer_role, "OWNER");
    assert.equal(owned.body.data.posts[0].contact, post.contact);
    assert.equal(owned.body.data.anti_lost_tags[0].tag_code, tag.tag_code);
  }

  const comments = postPath + "/comments";
  const postAction = postPath + "/action";
  const bookAction = bookPath + "/action";
  const contactRequests = postPath + "/contact-requests";
  const anonymousCases = [
    { method: "POST", url: comments, body: { content: "合成公开留言" }, status: 201 },
    { method: "POST", url: postAction, body: { action: "LIKE" }, status: 200 },
    { method: "POST", url: bookAction, body: { action: "LIKE" }, status: 200 },
    { method: "POST", url: comments, body: { content: "合成私密留言", is_private_to_initiator: true }, status: 401 },
    { method: "POST", url: postAction, body: { action: "RESOLVE" }, status: 401 },
    { method: "POST", url: bookAction, body: { action: "MARK_SOLD" }, status: 401 },
    { method: "POST", url: momentsPrefix + "/posts", body: { title: "合成新帖" }, status: 401 },
    { method: "POST", url: contactRequests, body: { message: "合成认领说明" }, status: 401 },
    { method: "GET", url: contactRequests, status: 401 },
    { method: "POST", url: contactRequests + "/request_demo/action", body: { action: "REPORT" }, status: 401 },
    { method: "POST", url: momentsPrefix + "/books", body: { title: "合成新挂单" }, status: 401 },
    { method: "POST", url: momentsPrefix + "/anti-lost-tags", body: tag, status: 401 }
  ];
  for (const { method, url, body, status } of anonymousCases) {
    const response = await app.inject({ method, url, body });
    assert.equal(response.status, status, method + " " + url);
    if (status === 401) assert.equal(response.body.code, "CLOUD_AUTH_REQUIRED");
  }
});

function assertProtocolError(body, requestId, code) {
  assert.equal(typeof body.error?.message, "string");
  assert.ok(body.error.message.length > 0);
  assert.deepEqual(body, {
    ok: false,
    code,
    request_id: requestId,
    error: { code, message: body.error.message }
  });
}

test("C28：413 与排空 503 的机器码、响应引用和运行时范围相符", async () => {
  const openApi = loadOpenApiText();
  const lines = openApi.split(/\r?\n/);
  const operations = new Map(parseOpenApiOperations(openApi).map((operation) => [routeKey(operation), operation]));
  const catalog = fs.readFileSync(path.join(REPO_ROOT, "contracts/errors/error-catalog.yaml"), "utf8");
  assert.match(catalog, /^  - code: PAYLOAD_TOO_LARGE\n    http_status: 413\n    retryable: false$/m);
  assert.match(catalog, /^  - code: SERVER_DRAINING\n    http_status: 503\n    retryable: true$/m);

  const app = createCampusCloudApp({ requireAdminAccess: false });
  const routes = app.getRegisteredExtensionRoutes();
  for (const route of routes) {
    const key = routeKey(route);
    const operation = operations.get(key);
    assert.ok(operation, key);
    const block = openApiOperationLines(lines, operation).join("\n");
    const usesBodyLimit = route.path !== "/claim/{tagCode}";
    const write = route.method === "POST";
    assert.equal(operation.errorCodes.includes("PAYLOAD_TOO_LARGE"), usesBodyLimit, key);
    assert.equal(operation.errorCodes.includes("SERVER_DRAINING"), write, key);
    assert.equal(block.includes("        '413':\n          $ref: '#/components/responses/MomentsRequestTooLarge'"), usesBodyLimit, key);
    const unavailableResponse = write ? "MomentsWriteUnavailable" : "MomentsUnavailable";
    assert.ok(block.includes("        '503':\n          $ref: '#/components/responses/" + unavailableResponse + "'"), key);
  }

  const headers = { "x-request-id": "req_c28_boundary" };
  for (const route of routes) {
    const url = route.path.replace(/\{[^}]+\}/g, "DEMO-C28");
    const oversized = await app.inject({ method: route.method, url, headers, bodyTooLarge: true });
    if (route.path === "/claim/{tagCode}") {
      assert.equal(oversized.status, 404);
      assert.match(oversized.headers["content-type"], /^text\/html/);
    } else {
      assert.equal(oversized.status, 413, routeKey(route));
      assertProtocolError(oversized.body, headers["x-request-id"], "PAYLOAD_TOO_LARGE");
    }
  }

  app.setDraining(true);
  for (const route of routes) {
    const url = route.path.replace(/\{[^}]+\}/g, "DEMO-C28");
    const write = route.method === "POST";
    const response = await app.inject({ method: route.method, url, headers, bodyTooLarge: write });
    if (write) {
      assert.equal(response.status, 503, routeKey(route));
      assert.equal(response.headers["retry-after"], "2");
      assertProtocolError(response.body, headers["x-request-id"], "SERVER_DRAINING");
    } else {
      assert.notEqual(response.body.code, "SERVER_DRAINING", routeKey(route));
    }
  }
});

test("C28：真实 HTTP 边界返回可解析并符合声明形状的合成错误响应", async (t) => {
  const openApi = loadOpenApiText();
  const requestTooLarge = openApi.split("\n    MomentsRequestTooLarge:\n")[1].split("\n    MomentsUnavailable:")[0];
  const writeUnavailable = openApi.split("\n    MomentsWriteUnavailable:\n")[1].split("\n    BadRequest:")[0];
  const errorEnvelope = openApi.split("\n    MomentsErrorEnvelope:\n")[1].split("\n    MomentsStorageErrorEnvelope:")[0];
  for (const [response, code] of [[requestTooLarge, "PAYLOAD_TOO_LARGE"], [writeUnavailable, "SERVER_DRAINING"]]) {
    assert.match(response, /application\/json:\n {10}schema:/);
    assert.ok(response.includes("#/components/schemas/MomentsErrorEnvelope"));
    assert.equal(response.split("const: " + code).length - 1, 2);
  }
  assert.match(errorEnvelope, /required: \[ok, code, request_id, error\]/);
  assert.match(errorEnvelope, /ok:\n {10}const: false/);
  assert.match(errorEnvelope, /request_id:\n {10}type: string/);
  assert.match(errorEnvelope, /required: \[code, message\]/);
  assert.match(errorEnvelope, /message:\n {14}type: string/);
  assert.match(writeUnavailable, /Retry-After:[\s\S]*?schema:\n {12}type: integer\n {12}const: 2/);

  const app = createCampusCloudApp({ requireAdminAccess: false });
  const server = app.createHttpServer();
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const url = "http://127.0.0.1:" + server.address().port + momentsPrefix + "/posts";
  const requestId = "req_c28_loopback";
  const request = {
    method: "POST",
    headers: { "x-request-id": requestId, "content-type": "application/json" },
    signal: AbortSignal.timeout(10000)
  };
  const oversized = await fetch(url, { ...request, body: JSON.stringify({ description: "x".repeat(1536 * 1024) }) });
  assert.equal(oversized.status, 413);
  assert.match(oversized.headers.get("content-type"), /^application\/json/);
  assertProtocolError(await oversized.json(), requestId, "PAYLOAD_TOO_LARGE");

  app.setDraining(true);
  const draining = await fetch(url, { ...request, body: "{}" });
  assert.equal(draining.status, 503);
  assert.equal(draining.headers.get("retry-after"), "2");
  assertProtocolError(await draining.json(), requestId, "SERVER_DRAINING");
});
