import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";
import { bindCampusContent } from "../apps/console/src/campus-content.mjs";
import { consoleFixture, one } from "./helpers/console-page.mjs";
import { SnapshotFs } from "./helpers/snapshot-fs.mjs";

const adminPath = "/api/v1/admin/campus-content";
const publicPath = "/api/v1/campus-content?school_id=haut";
const kinds = [
  ["bulletin", "bulletin", "bulletin", "title"],
  ["club", "clubs", "club", "name"],
  ["comp", "competitions", "comp", "title"],
  ["channel", "channels", "ch", "title"]
];

function session(app, user, flow = "WEB_CONSOLE") {
  const issued = app.identity.issueDeviceSession(user, "内容维护隔离回归", null, 1, Date.now(), flow);
  return { authorization: "Bearer " + issued.access_token };
}

function client(app, headers) {
  return (url, { method = "GET", body, tag, nowMs } = {}) => app.inject({
    method, url, nowMs, body, headers: tag === undefined ? headers : { ...headers, "If-Match": tag }
  });
}

// 只绑定服务端实际输出的可见节点，预览必须零请求，发布走与手机共用的真实路由。
async function editor(admin, request) {
  const { main, html } = await admin.open("content");
  assert.ok(html.includes(bindCampusContent.toString()));
  for (const node of main.nodes) {
    node.dataset = {};
    node.events = {};
    node.getAttribute = name => node.attrs[name]?.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");
    node.value = node.getAttribute("value") || node.nodes.find(n => n.tag === "option" && "selected" in n.attrs)?.attrs.value || "";
    node.addEventListener = (type, action) => { node.events[type] = action; };
  }
  const calls = [];
  const timers = [];
  let reloads = 0;
  const document = {
    getElementById: id => main.nodes.find(node => node.attrs.id === id),
    querySelectorAll: selector => main.nodes.filter(node => selector.slice(1, -1) in node.attrs)
  };
  const bind = vm.runInNewContext("(" + bindCampusContent.toString() + ")", {
    document, window: { confirm: () => true, location: { reload() { reloads++; } } },
    setTimeout(callback) { timers.push(callback); }
  });
  bind(async (url, options, readSuccess) => {
    const result = await request(url, { method: options.method, body: JSON.parse(options.body), tag: options.headers["If-Match"] });
    calls.push(result.status);
    if (!result.body.ok) throw Object.assign(new Error(result.body.error.message), { status: result.status });
    return readSuccess(result.body, { get: name => result.headers[name.toLowerCase()] });
  }, () => {});
  return { calls, field: document.getElementById,
    input(id, value) {
      const field = document.getElementById(id);
      field.value = value;
      field.events.input();
    },
    flushTimers() {
      for (const callback of timers.splice(0)) callback();
      return reloads;
    },
    click: (key, value) => one(main, "button", key, value).events.click(),
    message: () => document.getElementById("cc-result").textContent };
}

for (const [kind, table, prefix, title] of kinds) {
  test("H05 内容维护从入口编辑、预览、发布、拒绝旧页覆盖、恢复与撤回 " + table, async () => {
    const { app, admin } = consoleFixture();
    const request = client(app, session(app, admin.user));
    const catalog = app.store.campusContent.get("haut");
    const original = { id: kind, [title]: "初始版本", enabled: true, content: "原公告" };
    if (kind === "bulletin") catalog.bulletin = { title: original.title, content: original.content, enabled: true };
    else catalog[table] = [original];
    const prior = catalog.version;
    const edit = async () => {
      const page = await editor(admin, request);
      await page.click("data-edit-" + kind, kind);
      assert.equal(page.field("cc-" + prefix + "-" + title).value, "初始版本");
      return page;
    };
    const first = await edit();
    const stale = await edit();
    const name = "cc-" + prefix + "-" + title;
    first.field(name).value = "新的展示内容";
    first.field("cc-" + prefix + "-campus").value = "北校区";
    first.field("cc-" + prefix + "-from").value = "2020-10-03T10:00";
    first.field("cc-" + prefix + "-until").value = "2099-10-03T10:00";
    await first.click("id", "btn-preview-" + kind);
    assert.deepEqual(first.calls, []);
    const preview = first.field("cc-preview-" + kind).textContent;
    assert.match(preview, /北校区.*\n.*2099-10-03.*\n[\s\S]*新的展示内容/);
    assert.equal(app.store.campusContent.get("haut").version, prior);
    await first.click("id", "btn-save-" + kind);
    assert.deepEqual(first.calls, [200]);
    const read = async () => (await request(publicPath)).body.data;
    const select = data => kind === "bulletin" ? data.bulletin : data[table][0];
    const published = await read();
    assert.equal(published.version, prior + 1);
    assert.equal(select(published)[title], "新的展示内容");
    assert.equal(select(published).campus_name, "北校区");
    assert.equal(select(published).valid_from, "2020-10-03T02:00:00.000Z");
    assert.equal(select(published).valid_until, "2099-10-03T02:00:00.000Z");
    stale.field(name).value = "本地未提交草稿";
    await stale.click("id", "btn-save-" + kind);
    assert.deepEqual(stale.calls, [412]);
    assert.match(stale.message(), /版本已变化.*已保留/);
    assert.equal(stale.field(name).value, "本地未提交草稿");
    assert.equal(select(await read())[title], "新的展示内容");
    const restore = await editor(admin, request);
    await restore.click("data-restore-" + kind, kind);
    assert.deepEqual(restore.calls, [200]);
    const restored = await read();
    assert.equal(restored.version, prior + 2);
    assert.equal(select(restored)[title], "初始版本");
    assert.equal(select(restored).campus_name, "");
    assert.equal(select(restored).valid_from, null);
    assert.equal(select(restored).valid_until, null);
    const south = await request(publicPath + "&campus_name=" + encodeURIComponent("南校区"));
    assert.equal(select(south.body.data)[title], "初始版本");
    const restoreLimited = await editor(admin, request);
    await restoreLimited.click("data-restore-" + kind, kind);
    const limited = select(await read());
    for (const key of [title, "campus_name", "valid_from", "valid_until"]) {
      assert.equal(limited[key], select(published)[key]);
    }
    const withdraw = await editor(admin, request);
    await withdraw.click("data-toggle-enable-" + kind, kind);
    assert.deepEqual(withdraw.calls, [200]);
    const removed = await read();
    assert.equal(removed.version, prior + 4);
    if (kind === "bulletin") assert.equal(removed.bulletin.enabled, false);
    else assert.deepEqual(removed[table], []);
    assert.doesNotMatch(JSON.stringify(removed), /初始版本|新的展示内容|原公告|previous_content/);
  });
}

function scenario(t) {
  const snapshotFs = new SnapshotFs();
  const options = { redisEnabled: false, requireAdminAccess: true,
    storeOptions: { snapshotFs, snapshotPath: "/cis-content/catalog.json", requireDurableSnapshot: true } };
  function open() {
    const app = createCampusCloudApp(options);
    t.after(() => clearTimeout(app.store._snapshotFlushTimer));
    return app;
  }
  const app = open();
  const user = role => app.store.findOrCreateCloudUser({ issuer: app.identity.expectedIssuer, subject: "catalog-" + role, role });
  const operator = user("admin");
  const admin = client(app, session(app, operator));
  const reader = client(app, session(app, user("member"), "MOBILE_APP"));
  app.store.flushSnapshotStrictSync();
  const restart = () => {
    clearTimeout(app.store._snapshotFlushTimer);
    snapshotFs.crash();
    return open();
  };
  return { app, operator, admin, reader, restart };
}

test("H05 安卓公开目录及同步快照回读同版本、校区和有效期，到期即使缓存命中也下架", async t => {
  const { admin, reader } = scenario(t);
  const from = Date.now() + 5_000;
  const until = from + 5_000;
  const timed = { enabled: true, campus_name: "南校区", valid_from: new Date(from).toISOString(),
    valid_until: new Date(until).toISOString() };
  const body = {
    bulletin: { ...timed, title: "限时公告", content: "仅在有效时段公开" },
    channels: [{ ...timed, id: "timed-channel", title: "限时频道" }, { id: "common", title: "全校频道" }],
    clubs: [{ ...timed, id: "timed-club", name: "限时社团" }],
    competitions: [{ ...timed, id: "timed-comp", title: "限时竞赛" }]
  };
  const before = await admin(adminPath);
  const saved = await admin(adminPath, { method: "PUT", tag: before.headers.etag, body });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.version, before.body.data.version + 1);
  assert.notEqual(saved.headers.etag, before.headers.etag);
  for (const at of [from - 1, from, until - 1, until]) {
    const active = at >= from && at < until;
    const published = (await reader(publicPath, { nowMs: at })).body.data;
    const snapshot = await reader("/api/v1/sync/snapshot", { nowMs: at });
    assert.equal(snapshot.status, 200);
    assert.deepEqual(snapshot.body.data.campus_content, published);
    assert.equal(published.version, saved.body.data.version);
    assert.equal(published.updated_at, saved.body.data.updated_at);
    assert.equal(published.bulletin.enabled, active);
    assert.equal(published.channels.length, active ? 2 : 1);
    assert.equal(published.clubs.length, active ? 1 : 0);
    assert.equal(published.competitions.length, active ? 1 : 0);
    if (active) {
      for (const row of [published.bulletin, published.channels.find(item => item.id === "timed-channel"),
        published.clubs[0], published.competitions[0]]) {
        assert.equal(row.campus_name, timed.campus_name);
        assert.equal(row.valid_from, timed.valid_from);
        assert.equal(row.valid_until, timed.valid_until);
      }
    } else assert.doesNotMatch(JSON.stringify(published), /限时|仅在有效时段公开/);
    const north = (await reader(publicPath + "&campus_name=" + encodeURIComponent("北校区"), { nowMs: at })).body.data;
    assert.doesNotMatch(JSON.stringify(north), /限时|仅在有效时段公开/);
    assert.deepEqual(north.channels.map(row => row.id), ["common"]);
  }
});

test("H05 两名维护者从同版本并发提交，仅一次生效，过期和无版本写入不得覆盖", async t => {
  const { app, admin, reader } = scenario(t);
  assert.equal((await reader(adminPath)).status, 403);
  const peer = client(app, session(app, app.store.findOrCreateCloudUser({
    issuer: app.identity.expectedIssuer, subject: "catalog-peer", role: "admin"
  })));
  const path = adminPath + "/clubs";
  const tag = (await admin(adminPath)).headers.etag;
  const body = { id: "review", name: "先到内容" };
  const [first, second] = await Promise.all([
    admin(path, { method: "POST", tag, body }),
    peer(path, { method: "POST", tag, body: { ...body, name: "后到草稿" } })
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 412]);
  const published = await admin(adminPath);
  const active = published.body.data.clubs.find(row => row.id === body.id);
  assert.equal(active.name, first.status === 200 ? body.name : "后到草稿");
  const current = published.headers.etag;
  for (const [url, method, payload] of [
    [path, "POST", body], [path + "/review", "DELETE", {}], [adminPath, "PUT", { clubs: [] }]
  ]) {
    assert.equal((await peer(url, { method, body: payload })).status, 428);
    for (const stale of [tag, "*", "W/" + current]) {
      assert.equal((await peer(url, { method, body: payload, tag: stale })).status, 412);
    }
    assert.equal((await reader(url, { method, body: payload, tag: current })).status, 403);
  }
  const nowMs = Date.now();
  for (const patch of [
    { valid_until: new Date(nowMs).toISOString() },
    { valid_from: "2099-02-30T12:00:00Z" }, { valid_from: "2099-01-01T09:00:00" },
    { valid_from: "2099-10-02T08:00:00+08:00", valid_until: "2099-10-02T00:00:00Z" }
  ]) {
    const bad = await peer(path, { method: "POST", body: { ...body, ...patch }, tag: current, nowMs });
    assert.equal(bad.status, 400);
  }
  assert.equal((await admin(adminPath)).headers.etag, current);
  const deleted = await admin(path + "/review", { method: "DELETE", tag: current });
  assert.equal(deleted.status, 200);
  assert.equal((await peer(path, { method: "POST", tag: current, body })).status, 412);
  assert.ok(!(await reader(publicPath)).body.data.clubs.some(row => row.id === body.id));
});

for (const [, table, , title] of kinds.slice(1)) {
  test("H05 " + table + " 仅无编号新增兼容旧版，删除后拒绝原编号无条件写回", async t => {
    const { admin, reader } = scenario(t);
    const url = adminPath + "/" + table;
    const post = (body, tag) => admin(url, { method: "POST", body, tag });
    const item = { id: "operator-id", [title]: "自定义编号" };
    const initial = await admin(adminPath);
    assert.equal((await post(item)).status, 428);
    const created = await post(item, initial.headers.etag);
    assert.equal(created.status, 200);
    const removed = await admin(url + "/" + item.id, { method: "DELETE", tag: created.headers.etag });
    assert.equal(removed.status, 200);
    assert.equal((await post(item)).status, 428);
    assert.equal((await post(item, created.headers.etag)).status, 412);
    assert.equal((await admin(adminPath)).headers.etag, removed.headers.etag);
    assert.ok(!(await reader(publicPath)).body.data[table].some(row => row.id === item.id));

    const legacy = await post({ [title]: "旧版新增" });
    assert.equal(legacy.status, 200);
    const added = legacy.body.data[table].find(row => row[title] === "旧版新增");
    assert.ok(added.id && added.id !== item.id);
    assert.equal((await post({ ...added, [title]: "无条件覆盖" })).status, 428);
    assert.equal((await post({ ...added, [title]: "版本确认后修改" }, legacy.headers.etag)).status, 200);
  });
}

test("H05 并行草稿与提交期间的新输入保留，同一条新增回填编号，最后一份保存后才刷新", async () => {
  const { app, admin } = consoleFixture();
  const request = client(app, session(app, admin.user));
  const page = await editor(admin, request);
  page.input("cc-club-name", "待保存社团");
  page.input("cc-ch-title", "频道第一版");
  const first = page.click("id", "btn-save-channel");
  page.input("cc-ch-title", "频道第二版");
  await first;
  assert.deepEqual(page.calls, [200]);
  assert.equal(page.flushTimers(), 0);
  assert.equal(page.field("cc-ch-title").value, "频道第二版");
  const channelId = page.field("cc-ch-id").value;
  assert.ok(channelId);
  await page.click("id", "btn-save-channel");
  assert.deepEqual(page.calls, [200, 200]);
  assert.equal(page.field("cc-club-name").value, "待保存社团");
  const last = page.click("id", "btn-save-club");
  assert.equal(page.flushTimers(), 0);
  await last;
  assert.deepEqual(page.calls, [200, 200, 200]);
  assert.equal(page.flushTimers(), 1);
  const published = (await request(publicPath)).body.data;
  assert.equal(published.channels.find(row => row.id === channelId).title, "频道第二版");
  assert.ok(!published.channels.some(row => row.title === "频道第一版"));
  assert.equal(published.clubs.filter(row => row.name === "待保存社团").length, 1);
});

test("H05 另一个页面插入提交后，第二份草稿触发版本冲突且不会被旧定时器刷新", async () => {
  const { app, admin } = consoleFixture();
  const request = client(app, session(app, admin.user));
  const page = await editor(admin, request);
  page.input("cc-club-name", "并行社团");
  page.input("cc-ch-title", "保留频道草稿");
  await page.click("id", "btn-save-club");
  const other = await editor(admin, request);
  other.input("cc-ch-title", "另一页频道");
  await other.click("id", "btn-save-channel");
  assert.deepEqual(other.calls, [200]);
  await page.click("id", "btn-save-channel");
  assert.deepEqual(page.calls, [200, 412]);
  assert.match(page.message(), /版本已变化.*已保留/);
  assert.equal(page.flushTimers(), 0);
  assert.equal(page.field("cc-ch-title").value, "保留频道草稿");
  const published = (await request(publicPath)).body.data;
  assert.ok(published.channels.some(row => row.title === "另一页频道"));
  assert.ok(!published.channels.some(row => row.title === "保留频道草稿"));
});

test("H05 内容提交断网后保留草稿，迟到重试不能重复新增", async () => {
  const { app, admin } = consoleFixture();
  const request = client(app, session(app, admin.user));
  let lost = true;
  const page = await editor(admin, async (...args) => {
    const result = await request(...args);
    if (lost) {
      lost = false;
      throw new Error("模拟回执丢失");
    }
    return result;
  });
  page.field("cc-ch-title").value = "保存后断网";
  await page.click("id", "btn-save-channel");
  assert.match(page.message(), /未收到可靠回执.*已保留/);
  assert.equal(page.field("cc-ch-title").value, "保存后断网");
  await page.click("id", "btn-save-channel");
  assert.deepEqual(page.calls, [412]);
  assert.match(page.message(), /版本已变化/);
  const received = (await request(publicPath)).body.data;
  assert.equal(received.channels.filter(row => row.title === "保存后断网").length, 1);
});

for (const fault of ["tmp_open", "verify_content", null]) {
  test("H05 撤回最后一项竞赛后重启与审计、目录和版本一致 " + (fault || "正常"), async t => {
    const { app, admin, reader, restart } = scenario(t);
    const prior = await admin(adminPath);
    const saved = await admin(adminPath, { method: "PUT", tag: prior.headers.etag,
      body: { competitions: [{ id: "last", title: "最后一项竞赛" }] } });
    assert.equal(saved.status, 200);
    const tag = saved.headers.etag;
    const before = (await reader(publicPath)).body.data;
    assert.equal(before.competitions.length, 1);
    app.store._persistFaultInject = fault;
    const response = await admin(adminPath + "/competitions/last", { method: "DELETE", tag });
    app.store._persistFaultInject = null;
    assert.equal(response.status, fault ? 503 : 200);
    if (fault) assert.equal(response.body.code, fault === "tmp_open" ? "STORAGE_PERSISTENCE_FAILED" : "STORAGE_COMMIT_UNKNOWN");
    const committed = fault !== "tmp_open";
    const after = (await reader(publicPath)).body.data;
    assert.equal(after.version, before.version + Number(committed));
    assert.equal(after.competitions.length, committed ? 0 : 1);
    const restored = restart();
    const again = (await restored.inject({ url: publicPath })).body.data;
    assert.deepEqual(again, after);
    assert.equal(restored.store.auditEvents.filter(e => e.action === "DELETE_CAMPUS_COMPETITION").length, Number(committed));
  });
}
