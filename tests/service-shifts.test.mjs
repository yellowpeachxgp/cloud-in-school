import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createCampusCloudApp } from "../apps/api/src/app.mjs";
import { SnapshotFs } from "./helpers/snapshot-fs.mjs";

const first = "2026-12-14";
const second = "2026-12-21";
const local = time => Date.parse(time + "+08:00");
const reason = "服务社例行调整";
const key = () => "shift-" + randomUUID();

function data(result, status = 200) {
  assert.equal(result.status, status, result.body.code);
  return result.body.data;
}

async function fixture(t, durable = false) {
  let nowMs = local(first + "T18:00:00");
  const io = new SnapshotFs();
  const settings = { requireAdminAccess: false, storeOptions: durable
    ? { snapshotFs: io, snapshotPath: "/cis-shifts/state.json", requireDurableSnapshot: true } : {} };
  let app = createCampusCloudApp(settings);
  t.after(() => clearTimeout(app.store._snapshotFlushTimer));
  const users = [];
  function login(person) {
    const session = app.identity.issueDeviceSession(app.store.users.get(person.id), "隔离设备", null, 1, nowMs);
    person.auth = { authorization: "Bearer " + session.access_token };
    return person;
  }
  function user(label) {
    const u = app.store.findOrCreateCloudUser({ issuer: app.identity.expectedIssuer, subject: randomUUID(), displayName: label });
    const binding = { id: randomUUID(), cloud_user_id: u.id, school_id: "haut", student_no: "test-" + randomUUID(),
      status: "DELEGATED_ACTIVE", auth_version: 1, credential_ref: null, consent_id: null,
      created_at: new Date(nowMs).toISOString(), revoked_at: null };
    app.store.schoolBindings.set(binding.id, binding);
    app.store.indexUserScoped("schoolBindings", binding.id, u.id);
    const person = login({ id: u.id, binding: binding.id });
    users.push(person);
    return person;
  }
  const [owner, lead, backup, a, b, c] = ["群主", "部长甲", "部长乙", "甲", "乙", "丙"].map(user);
  function call(person, method, url, body, idem = key()) {
    return app.inject({ method, url, nowMs, body,
      headers: { ...person?.auth, ...(idem ? { "idempotency-key": idem } : {}) } });
  }
  const group = data(await call(owner, "POST", "/api/v1/groups",
    { school_id: "haut", name: "计算机服务社", type: "club" }), 201);
  const base = "/api/v1/groups/" + group.group_id;
  const invite = data(await call(owner, "POST", base + "/invites",
    { expires_at: new Date(nowMs + 86400000).toISOString(), max_uses: 10 }), 201);
  const joinGroup = async person => {
    person.member = data(await call(person, "POST", "/api/v1/group-invites/" + invite.code + "/accept"), 201).member_id;
  };
  for (const person of users.slice(1)) await joinGroup(person);
  const root = base + "/shifts";
  const path = week => root + (week ? "/" + week : "");
  const get = async (person, week) => data(await call(person, "GET", path(week)));
  const write = (person, week, body, idem) => call(person, "POST", path(week), body, idem);
  async function mutate(person, week, body, idem) {
    const version = (await get(person, body.action === "PUBLISH" ? null : week)).version;
    return data(await write(person, week, { expected_version: version, reason, ...body }, idem));
  }
  await mutate(owner, null, { action: "CONFIGURE" });
  for (const person of users.slice(1)) {
    await mutate(owner, null, { action: "TERM", member_id: person.member,
      role: [lead, backup].includes(person) ? "LEADER" : "MEMBER", valid_from: first, valid_until: "2027-01-31" });
  }
  async function publish(week = first, options = { leader_id: lead.member }) {
    await mutate(owner, week, { action: "PUBLISH", ...options });
    return get(owner, week);
  }
  return { owner, lead, backup, a, b, c, get, write, mutate, call, base, root, publish, joinGroup,
    get app() { return app; },
    advance(time) { nowMs = local(time); users.forEach(login); },
    restart() {
      clearTimeout(app.store._snapshotFlushTimer);
      io.crash();
      app = createCampusCloudApp(settings);
    } };
}

test("J23 正式群路由按任期和当前学校鉴权，拒绝伪造角色和无效周键", async t => {
  const f = await fixture(t);
  const { a, owner, root, write, call } = f;
  assert.equal(f.app.getRegisteredCoreRoutes().filter(r => r.path.includes("/shifts")).length, 5);
  assert.equal((await call(null, "GET", root)).status, 401);
  assert.equal((await call(a, "GET", root + "/2026-12-15")).status, 400);
  assert.equal((await call(a, "GET", root + "?member_id=" + owner.id)).status, 400);
  const config = { action: "CONFIGURE", expected_version: 0, reason };
  assert.equal((await write(a, null, config)).status, 403);
  assert.equal((await write(owner, null, config, null)).status, 400);
  assert.equal((await write(owner, null, config)).status, 409);
  const { rules } = await f.get(owner);
  for (const patch of [{ actor: owner.id }, { rules: { ...rules, days: [1, 1] } },
    { rules: { ...rules, start: "19:01" } }, { rules: { ...rules, capacity: "1" } },
    { rules: { ...rules, credit_absence: 1 } }, { reason: " " }, { expected_version: -1 }]) {
    assert.equal((await write(owner, null, { ...config, ...patch })).status, 400);
  }
  const binding = f.app.store.schoolBindings.get(a.binding);
  binding.school_id = "another";
  assert.equal((await call(a, "GET", root)).body.code, "SCHOOL_SCOPE_MISMATCH");
  binding.school_id = "haut";
  binding.revoked_at = new Date().toISOString();
  assert.equal((await call(a, "GET", root)).body.code, "CAMPUS_BINDING_REQUIRED");
});

test("J23 同班最后一席、跨端同键、两键重复、候补补位、退群重入与第二周独立", async t => {
  const f = await fixture(t);
  const { a, b, c, owner, get, write } = f;
  const published = await f.publish();
  assert.deepEqual(published.shifts.map(s => s.day), [1, 3, 4, 5]);
  assert.ok(published.shifts.every(s => s.start === "19:00" && s.end === "21:00" && s.location === "F01 W111"));
  const body = { action: "JOIN", shift_id: published.shifts[0].shift_id };
  const once = key();
  const [one, repeat, two] = await Promise.all([write(a, first, body, once),
    write(a, first, { shift_id: body.shift_id, action: "JOIN" }, once), write(b, first, body)]);
  assert.equal(data(one).status, "ENROLLED");
  assert.equal(repeat.body.code, "REQUEST_DUPLICATE");
  assert.deepEqual(data(repeat), data(one));
  assert.equal(data(two).status, "WAITLISTED");
  assert.equal((await write(a, first, body)).status, 409);
  assert.equal((await write(a, first, { ...body, shift_id: published.shifts[1].shift_id }, once)).status, 409);
  assert.equal((await write(c, first, body)).status, 409);
  assert.equal((await get(b, first)).registrations[0].position, 1);
  assert.equal((await get(c, first)).registrations.length, 0);
  assert.deepEqual((await get(c, first)).shifts[0].today, [a.member]);
  assert.equal((await get(c, first)).shifts[1].today, undefined);
  data(await f.call(a, "DELETE", f.base + "/members/" + a.member));
  assert.equal((await write(a, first, body, once)).status, 404);
  const old = a.member;
  await f.joinGroup(a);
  assert.notEqual(a.member, old);
  assert.equal((await write(a, first, body, once)).status, 403);
  assert.equal((await get(b, first)).registrations[0].status, "ENROLLED");
  await f.mutate(owner, null, { action: "CONFIGURE", rules: { ...published.rules, location: "新活动室" } });
  const future = await f.publish(second);
  assert.equal(future.rule_version, 2);
  assert.equal(future.shifts[0].location, "新活动室");
  assert.equal((await get(b, first)).shifts[0].location, "F01 W111");
  data(await write(b, second, { action: "JOIN", shift_id: future.shifts[0].shift_id }));
  await f.mutate(owner, second, { action: "CANCEL_WEEK" });
  assert.equal((await get(b, second)).statistics[0].expected, 0);
  assert.equal((await get(b, first)).status, "OPEN");
  assert.equal((await write(c, second, { action: "JOIN", shift_id: future.shifts[0].shift_id })).status, 409);
});
