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
    otherDevice(person) { return login({ id: person.id }); },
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
    write(f.otherDevice(a), first, { shift_id: body.shift_id, action: "JOIN" }, once), write(b, first, body)]);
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

test("J23 正式解绑在同一快照递补，开班前只读和重启后仍能申报、考勤与周结", async t => {
  const f = await fixture(t, true);
  const { owner, lead, a, b, c, get, write, mutate, call } = f;
  await mutate(owner, null, { action: "CONFIGURE", rules: { ...(await get(owner)).rules, days: [1], waitlist_capacity: 2 } });
  const shift_id = (await f.publish()).shifts[0].shift_id;
  const join = { action: "JOIN", shift_id };
  const old = data(await write(a, first, join)).resource_id;
  const next = data(await write(b, first, join));
  assert.equal(next.status, "WAITLISTED");
  assert.equal(data(await write(c, first, join)).status, "WAITLISTED");
  const request = data(await write(a, first, { action: "LEAVE", registration_id: old, reason }));
  const version = (await get(owner, first)).version;
  const orgVersion = (await get(owner)).version;
  const unbound = data(await call(a, "DELETE", "/api/v1/school-bindings/" + a.binding));
  assert.equal(unbound.status, "REVOKED");

  const assertPromoted = async () => {
    const view = await get(b, first);
    assert.equal(view.version, version + 1);
    assert.deepEqual(view.shifts[0].today, [b.member]);
    assert.equal(view.registrations[0].registration_id, next.resource_id);
    assert.equal(view.registrations[0].status, "ENROLLED");
    assert.equal(view.history.filter(event => event.action === "PROMOTE").length, 1);
    assert.equal((await get(c, first)).registrations[0].position, 1);
    const all = await get(owner, first);
    assert.equal(all.registrations.find(row => row.registration_id === old).status, "DEPARTED");
    assert.equal(all.requests.find(row => row.request_id === request.resource_id).status, "VOID");
    const changed = all.history.filter(e => ["DEPART", "PROMOTE"].includes(e.action));
    assert.deepEqual(changed.map(e => [e.action, e.resource_id, e.before.status, e.after.status]), [
      ["DEPART", old, "ENROLLED", "DEPARTED"], ["PROMOTE", next.resource_id, "WAITLISTED", "ENROLLED"]
    ]);
    const org = await get(owner);
    assert.equal(org.version, orgVersion + 1);
    assert.equal(org.terms.find(term => term.member_id === a.member).ended, true);
    assert.equal(f.app.store.groupMembers.get(a.member).status, "ACTIVE");
  };
  // 只做查询，不能靠下一次排班写入顺带保存第一次看到的补位。
  await assertPromoted();
  await assertPromoted();
  f.restart();
  f.advance(first + "T19:00:00");
  await assertPromoted();
  const registration_id = next.resource_id;
  data(await write(b, first, { action: "REPORT", registration_id, claim: "PRESENT", reason }));
  await mutate(lead, first, { action: "ATTENDANCE", registration_id, mark: "PRESENT" });
  await mutate(b, first, { action: "VERIFY", registration_id, agree: true });
  f.advance(first + "T21:05:00");
  await mutate(owner, first, { action: "CLOSE" });
  f.restart();
  const closed = await get(b, first);
  assert.equal(closed.status, "CLOSED");
  assert.equal(closed.registrations[0].report, "PRESENT");
  assert.equal(closed.registrations[0].verification, "AGREED");
  assert.equal(closed.statistics[0].present, 1);
  assert.equal(closed.statistics[0].credited, 1);
  assert.deepEqual(closed.statistics[0].records, [registration_id]);
  const exported = data(await call(owner, "GET", f.root + "/" + first + "/export"));
  assert.deepEqual(exported.statistics.filter(row => row.member_id === b.member), closed.statistics);
  assert.ok(!exported.statistics.some(row => row.member_id === a.member));
});

test("J23 同校还有有效绑定不释放名额，其他学校绑定不能维持本校资格", async t => {
  const f = await fixture(t, true);
  const { a, b, owner, get, write, call } = f;
  const shift_id = (await f.publish()).shifts[0].shift_id;
  const join = { action: "JOIN", shift_id };
  data(await write(a, first, join));
  data(await write(b, first, join));
  const before = await get(owner, first);
  const store = f.app.store;
  const extra = (school_id) => {
    const binding = { ...store.schoolBindings.get(a.binding), id: randomUUID(), school_id, student_no: "test-" + randomUUID() };
    store.schoolBindings.set(binding.id, binding);
    store.indexUserScoped("schoolBindings", binding.id, a.id);
    return binding.id;
  };
  const remaining = extra("haut");
  extra("other-school");
  data(await call(a, "DELETE", "/api/v1/school-bindings/" + a.binding));
  assert.deepEqual(await get(owner, first), before);
  f.advance(first + "T18:30:00");
  data(await call(a, "DELETE", "/api/v1/school-bindings/" + remaining));
  f.restart();
  const after = await get(owner, first);
  assert.equal(after.version, before.version + 1);
  assert.deepEqual(after.shifts[0].today, [b.member]);
  assert.equal(after.history.filter(event => event.action === "PROMOTE").length, 1);
});

test("J23 开班后解绑不回溯替换正选或临时转正候补", async t => {
  const f = await fixture(t, true);
  const { a, b, owner, get, write, call } = f;
  const join = { action: "JOIN", shift_id: (await f.publish()).shifts[0].shift_id };
  data(await write(a, first, join));
  data(await write(b, first, join));
  f.advance(first + "T19:05:00");
  data(await call(a, "DELETE", "/api/v1/school-bindings/" + a.binding));
  f.restart();
  const after = await get(owner, first);
  assert.deepEqual(after.registrations.map(r => r.status), ["ENROLLED", "WAITLISTED"]);
  assert.ok(!after.history.some(e => e.action === "PROMOTE"));
});

test("J23 换班须双方同意和两班审核，交接撤销旧审批，退出只释放换入的班次", async t => {
  const f = await fixture(t);
  const { a, b, c, lead, backup, owner, mutate, write, get } = f;
  const { shifts } = await f.publish();
  const [x, y] = shifts.map(s => s.shift_id);
  await mutate(owner, first, { action: "ASSIGN", shift_id: y, leader_id: backup.member });
  const source = data(await write(a, first, { action: "JOIN", shift_id: x }));
  data(await write(b, first, { action: "JOIN", shift_id: y }));
  data(await write(c, first, { action: "JOIN", shift_id: y }));
  const swap = data(await write(a, first, { action: "SWAP", registration_id: source.resource_id,
    target_shift_id: y, partner_id: b.member, reason }));
  const request_id = swap.resource_id;
  const respond = { action: "RESPOND", request_id, accept: true, reason };
  assert.equal((await write(c, first, respond)).status, 403);
  data(await write(b, first, respond));
  const check = { action: "REVIEW", request_id, shift_id: x, approve: true, reason,
    expected_version: (await get(lead, first)).version };
  assert.equal((await write(backup, first, check)).status, 403);
  const originalKey = key();
  assert.equal(data(await write(lead, first, check, originalKey)).status, "PENDING");
  assert.equal((await get(a, first)).registrations[0].shift_id, x);
  await mutate(owner, first, { action: "ASSIGN", shift_id: x, leader_id: backup.member });
  assert.equal((await write(lead, first, check, originalKey)).status, 403);
  assert.deepEqual((await get(a, first)).requests[0].approved_shifts, []);
  assert.equal((await mutate(backup, first, { ...check, shift_id: y,
    expected_version: (await get(backup, first)).version })).status, "PENDING");
  const final = await mutate(backup, first, { action: "REVIEW", request_id, shift_id: x, approve: true });
  assert.equal(final.status, "APPROVED");
  const entered = (await get(a, first)).registrations.find(r => r.status === "ENROLLED");
  assert.equal(entered.shift_id, y);
  const old = { action: "WITHDRAW", registration_id: source.resource_id, reason };
  assert.equal((await write(a, first, old)).status, 409);
  data(await write(a, first, { ...old, registration_id: entered.registration_id }));
  assert.equal((await get(c, first)).registrations[0].status, "ENROLLED");
  assert.equal((await get(b, first)).registrations.find(r => r.status === "ENROLLED").shift_id, x);
});

test("J23 忙闲只提示本人，驳回请假保留名额，代班须对方接受，离任后不能审批", async t => {
  const f = await fixture(t);
  const { a, b, c, lead, backup, owner, mutate, write, get } = f;
  const { shifts } = await f.publish();
  const shift_id = shifts[0].shift_id;
  const availability = { blocks: [{ start_at: "2026-12-14T11:00:00.000Z", end_at: "2026-12-14T11:30:00.000Z" }],
    ttl_seconds: 7200 };
  data(await f.call(a, "PUT", f.base + "/availability/me", availability));
  assert.deepEqual((await get(a, first)).shifts[0].conflicts, ["BUSY"]);
  assert.deepEqual((await get(c, first)).shifts[0].conflicts, ["NOT_SHARED"]);
  const registration_id = data(await write(a, first, { action: "JOIN", shift_id })).resource_id;
  const privateNote = "个人请假说明仅供审批";
  const leave = { action: "LEAVE", registration_id, reason: privateNote };
  const request_id = data(await write(a, first, leave)).resource_id;
  assert.equal((await get(lead, first)).requests[0].reason, privateNote);
  for (const p of [b, backup, owner]) assert.ok(!JSON.stringify(await get(p, first)).includes(privateNote));
  assert.equal((await mutate(lead, first, { action: "REVIEW", request_id, shift_id, approve: false })).status, "REJECTED");
  assert.equal((await get(a, first)).registrations[0].status, "ENROLLED");
  const substitute = { action: "SUBSTITUTE", partner_id: b.member, registration_id, reason };
  const offered = data(await write(a, first, substitute)).resource_id;
  const approve = { action: "REVIEW", request_id: offered, approve: true, shift_id, reason };
  assert.equal((await write(lead, first, { ...approve, expected_version: (await get(lead, first)).version })).status, 409);
  data(await write(b, first, { action: "RESPOND", accept: true, request_id: offered, reason }));
  await mutate(owner, null, { action: "END_TERM", member_id: lead.member });
  assert.equal((await write(lead, first, { ...approve, expected_version: 1 })).status, 403);
  await mutate(owner, first, { action: "ASSIGN", shift_id, leader_id: backup.member });
  await mutate(backup, first, approve);
  assert.equal((await get(a, first)).registrations[0].status, "REPLACED");
  assert.equal((await get(b, first)).registrations[0].substitute, true);
  const row = (await get(b, first)).registrations[0];
  const later = data(await write(b, first, { ...leave, registration_id: row.registration_id }));
  data(await write(b, first, { action: "WITHDRAW_REQUEST", request_id: later.resource_id, reason }));
  assert.equal((await get(b, first)).registrations[0].status, "ENROLLED");
});

async function leaveApproved(f) {
  const { owner, a, lead, write, mutate, get } = f;
  await mutate(owner, null, { action: "CONFIGURE", rules: { ...(await get(owner)).rules, days: [1, 3], credit_leave: true } });
  const [x, y] = (await f.publish()).shifts.map(s => s.shift_id);
  const registration_id = data(await write(a, first, { action: "JOIN", shift_id: x })).resource_id;
  const request_id = data(await write(a, first, { action: "LEAVE", registration_id, reason })).resource_id;
  await mutate(lead, first, { action: "REVIEW", request_id, approve: true, shift_id: x });
  return { x, y, registration_id, request_id };
}

test("J23 请假获批不能重报、候补、代班或换回原班，其他班次与其他成员仍可报名", async t => {
  const f = await fixture(t, true);
  const { a, b, lead, owner, get, write, mutate, call } = f;
  const { x, y, registration_id, request_id } = await leaveApproved(f);
  const approved = await get(a, first);
  assert.equal(approved.shifts[0].enrolled, 0);
  assert.ok(approved.shifts[0].conflicts.includes("OVERLAP"));
  assert.equal(approved.registrations[0].status, "ON_LEAVE");
  const join = { action: "JOIN", shift_id: x };
  assert.equal((await write(a, first, join)).status, 409);
  assert.equal((await write(a, first, { action: "WITHDRAW", registration_id, reason })).status, 409);
  assert.deepEqual(await get(a, first), approved);
  const other = data(await write(b, first, join));
  assert.equal(other.status, "ENROLLED");
  assert.equal((await write(f.otherDevice(a), first, join)).status, 409);
  assert.equal((await write(b, first, { action: "SUBSTITUTE", registration_id: other.resource_id,
    partner_id: a.member, reason })).status, 409);
  const different = data(await write(a, first, { action: "JOIN", shift_id: y }));
  assert.equal(different.status, "ENROLLED");
  for (const [actor, source, partner, target] of [[a, different, b, x], [b, other, a, y]]) {
    assert.equal((await write(actor, first, { action: "SWAP", registration_id: source.resource_id,
      partner_id: partner.member, target_shift_id: target, reason })).status, 409);
  }
  data(await write(a, first, { action: "WITHDRAW", registration_id: different.resource_id, reason }));
  f.restart();
  assert.equal((await write(a, first, join)).status, 409);
  f.advance(first + "T19:05:00");
  assert.equal((await write(a, first, { action: "REPORT", registration_id, claim: "PRESENT", reason })).status, 409);
  await mutate(lead, first, { action: "ATTENDANCE", registration_id: other.resource_id, mark: "PRESENT" });
  f.advance("2026-12-16T21:05:00");
  await mutate(owner, first, { action: "CLOSE" });
  const closed = await get(a, first);
  assert.equal(closed.requests.find(r => r.request_id === request_id).status, "APPROVED");
  assert.deepEqual(closed.statistics[0].records, [registration_id]);
  assert.equal(closed.statistics[0].leave, 1);
  assert.equal(closed.statistics[0].present, 0);
  assert.equal(closed.statistics[0].credited, 1);
  const report = data(await call(owner, "GET", f.root + "/" + first + "/export"));
  assert.deepEqual(report.statistics.find(row => row.member_id === a.member), closed.statistics[0]);
  assert.equal(report.statistics.find(row => row.member_id === b.member).present, 1);
});

test("J23 整周停排撤下已批假登记，保留申请和变更依据且全部计数归零", async t => {
  const f = await fixture(t, true);
  const { a, owner, get, mutate } = f;
  const { registration_id, request_id } = await leaveApproved(f);
  await mutate(owner, first, { action: "CANCEL_WEEK" });
  f.restart();
  const week = await get(a, first);
  assert.equal(week.status, "CANCELLED");
  assert.equal(week.registrations[0].status, "CANCELLED");
  assert.equal(week.requests.find(r => r.request_id === request_id).status, "APPROVED");
  const cancelled = week.history.find(e => e.resource_id === registration_id && e.action === "CANCEL_WEEK");
  assert.equal(cancelled.before.status, "ON_LEAVE");
  assert.equal(cancelled.before.mark, "LEAVE");
  assert.equal(cancelled.after.status, "CANCELLED");
  const empty = { member_id: a.member, expected: 0, present: 0, late: 0, leave: 0,
    absent: 0, pending: 0, exempt: 0, credited: 0, records: [] };
  assert.deepEqual(week.statistics, [empty]);
  // 旧版停排仍留有请假行，读取时同样不能计入。
  const [org] = f.app.store.shiftOrganizations.values();
  Object.assign(org.weeks[0].registrations[0], { status: "ON_LEAVE", mark: "LEAVE" });
  assert.deepEqual((await get(a, first)).statistics, [empty]);
});

test("J23 已有同班重复记录的旧快照按获批假单结算，保留原件和更正历史", async t => {
  const f = await fixture(t, true);
  const { a, owner, get, mutate, write } = f;
  const { registration_id } = await leaveApproved(f);
  const [org] = f.app.store.shiftOrganizations.values();
  const week = org.weeks[0];
  const duplicate = { ...week.registrations[0], registration_id: randomUUID(), status: "ENROLLED", mark: "PRESENT" };
  week.registrations.push(duplicate);
  f.app.store.flushSnapshotStrictSync();
  f.restart();
  f.advance("2026-12-16T21:05:00");
  await mutate(owner, first, { action: "CLOSE" });
  const old = await get(a, first);
  assert.equal(old.registrations.length, 2);
  assert.deepEqual(old.statistics[0].records, [registration_id]);
  assert.equal(old.statistics[0].present, 0);
  assert.equal(old.statistics[0].leave, 1);
  assert.equal((await write(owner, first, { action: "CORRECT", registration_id: duplicate.registration_id,
    expected_version: old.version, mark: "PRESENT", reason })).status, 409);
  await mutate(owner, first, { action: "CORRECT", registration_id, mark: "PRESENT" });
  f.restart();
  const after = await get(a, first);
  assert.equal(after.registrations.length, 2);
  assert.equal(after.statistics[0].present, 1);
  assert.equal(after.statistics[0].leave, 0);
  assert.deepEqual(after.statistics[0].records, [registration_id]);
  assert.ok(after.history.some(e => e.action === "CORRECT" && e.before.mark === "LEAVE" && e.after.mark === "PRESENT"));
});

test("J23 本人申报不等于考勤，补录与核对、周结更正、最小导出以当周规则为准", async t => {
  const f = await fixture(t, true);
  const { owner, lead, backup, a, b, c, write, mutate, get, call } = f;
  const rules = { ...(await get(owner)).rules, credit_leave: true, credit_absence: true, capacity: 2, days: [1] };
  await mutate(owner, null, { action: "CONFIGURE", rules });
  const slot = (await f.publish()).shifts[0];
  const join = { action: "JOIN", shift_id: slot.shift_id };
  const registration_id = data(await write(a, first, join)).resource_id;
  const bReg = data(await write(b, first, join)).resource_id;
  data(await write(c, first, join));
  const req = data(await write(b, first, { action: "LEAVE", registration_id: bReg, reason: "仅供审核的事由" }));
  await mutate(lead, first, { action: "REVIEW", request_id: req.resource_id, approve: true, shift_id: slot.shift_id });
  const cReg = (await get(c, first)).registrations[0];
  assert.equal(cReg.status, "ENROLLED");
  const claim = { action: "REPORT", registration_id, claim: "PRESENT", reason };
  assert.equal((await write(a, first, claim)).status, 409);
  f.advance(first + "T19:10:00");
  data(await write(a, first, claim));
  const current = await get(a, first);
  assert.equal(current.registrations[0].report, "PRESENT");
  assert.equal(current.registrations[0].mark, "PENDING");
  const mark = { action: "ATTENDANCE", registration_id, mark: "LATE", reason, expected_version: current.version };
  for (const actor of [a, backup, owner]) assert.equal((await write(actor, first, mark)).status, 403);
  data(await write(lead, first, mark));
  assert.equal((await write(lead, first, mark)).status, 409);
  await mutate(a, first, { action: "VERIFY", agree: false, registration_id });
  assert.equal((await get(a, first)).statistics[0].pending, 1);
  f.advance(first + "T21:05:00");
  await mutate(lead, first, { action: "ATTENDANCE", registration_id: cReg.registration_id, mark: "LEAVE" });
  await mutate(owner, first, { action: "CLOSE" });
  assert.equal((await write(lead, first, { ...mark, expected_version: (await get(lead, first)).version })).status, 409);
  const fix = { action: "CORRECT", registration_id, mark: "PRESENT", reason: "补核现场记录" };
  await mutate(owner, first, fix);
  f.restart();
  const closed = await get(a, first);
  const event = closed.history.find(e => e.action === "CORRECT");
  assert.equal(event.before.mark, "LATE");
  assert.equal(event.after.mark, "PRESENT");
  assert.equal(event.reason, fix.reason);
  assert.equal(closed.statistics[0].present, 1);
  assert.equal(closed.statistics[0].pending, 0);
  const url = f.root + "/" + first + "/export";
  assert.equal((await call(lead, "GET", url)).status, 403);
  const exported = data(await call(owner, "GET", url));
  assert.equal(exported.statistics.find(s => s.member_id === b.member).credited, 1);
  assert.equal(exported.statistics.find(s => s.member_id === c.member).leave, 1);
  assert.doesNotMatch(JSON.stringify(exported), /reason|云账号|核现场|审核的事由|cloud_user_id|display_name|conflicts/);
});

test("J23 发布前回滚、发布后未知、原键恢复及重启只产生一条登记", async t => {
  const f = await fixture(t, true);
  const { a, b, owner, write, get } = f;
  const week = await f.publish();
  const request = { action: "JOIN", shift_id: week.shifts[0].shift_id };
  const before = key();
  f.app.store._persistFaultInject = "rename";
  const rejected = await write(a, first, request, before);
  assert.equal(rejected.status, 503);
  assert.equal(rejected.body.code, "STORAGE_PERSISTENCE_FAILED");
  f.app.store._persistFaultInject = null;
  assert.equal((await get(owner, first)).registrations.length, 0);
  assert.equal(data(await write(a, first, request, before)).status, "ENROLLED");
  const after = key();
  f.app.store._persistFaultInject = "verify_content";
  const uncertain = await write(b, first, request, after);
  assert.equal(uncertain.status, 503);
  assert.equal(uncertain.body.code, "STORAGE_COMMIT_UNKNOWN");
  f.app.store._persistFaultInject = "recovery_file_fsync";
  assert.equal((await write(b, first, request, after)).status, 503);
  f.app.store._persistFaultInject = null;
  f.restart();
  const replay = await write(b, first, request, after);
  assert.equal(replay.body.code, "REQUEST_DUPLICATE");
  assert.equal(data(replay).status, "WAITLISTED");
  assert.equal((await get(owner, first)).registrations.length, 2);
  assert.equal((await get(b, first)).registrations[0].registration_id, data(replay).resource_id);
});

test("J23 个人导出只含本人，擦除失败不释放名额，成功后原成员编号和私密理由为零", async t => {
  const f = await fixture(t, true);
  const { a, b, owner, get, write, call } = f;
  const shift_id = (await f.publish()).shifts[0].shift_id;
  const registration_id = data(await write(a, first, { action: "JOIN", shift_id })).resource_id;
  data(await write(b, first, { action: "JOIN", shift_id }));
  const note = "仅用于本周申请的私密理由";
  data(await write(a, first, { action: "LEAVE", reason: note, registration_id }));
  const mine = data(await call(a, "POST", "/api/v1/me/data-export")).service_shifts;
  assert.equal(mine[0].weeks[0].requests[0].reason, note);
  assert.ok(!JSON.stringify(mine).includes(b.member));
  const other = data(await call(b, "POST", "/api/v1/me/data-export")).service_shifts;
  assert.ok(!JSON.stringify(other).includes(note));
  f.app.store._persistFaultInject = "rename";
  assert.equal((await call(a, "POST", "/api/v1/me/data-delete")).status, 503);
  f.app.store._persistFaultInject = null;
  assert.equal((await get(b, first)).registrations[0].status, "WAITLISTED");
  const deletion = data(await call(a, "POST", "/api/v1/me/data-delete"), 202);
  assert.equal(deletion.shifts_purged.removed, 1);
  f.restart();
  const raw = JSON.stringify([...f.app.store.shiftOrganizations]);
  for (const value of [a.member, a.id, note]) assert.ok(!raw.includes(value));
  assert.equal((await get(b, first)).registrations[0].status, "ENROLLED");
  assert.equal((await get(owner, first)).requests.length, 0);
  assert.notEqual((await call(a, "GET", f.root)).status, 200);
});

test("J23 自定义班次、容量和预约冲突逐项校验，过期任期不能操作", async t => {
  const f = await fixture(t);
  const { a, b, owner, lead, get, mutate, write } = f;
  const rules = { ...(await get(owner)).rules, weekly_limit: 2 };
  await mutate(owner, null, { action: "CONFIGURE", rules });
  await mutate(owner, null, { action: "TERM", member_id: a.member, role: "MEMBER", valid_from: first, valid_until: first });
  const slot = { leader_id: lead.member, start: "19:00", end: "20:30", location: "临时服务点", capacity: 1,
    day: 1, waitlist_capacity: 1 };
  const same = { ...slot, start: "20:00", end: "21:00" };
  const expected_version = (await get(owner)).version;
  const publish = { action: "PUBLISH", expected_version, shifts: [slot, same], reason };
  assert.equal((await write(owner, first, publish)).status, 409);
  assert.equal((await write(owner, first, { ...publish, leader_id: lead.member })).status, 400);
  const { shifts } = await f.publish(first, { shifts: [slot, { ...same, leader_id: f.backup.member }] });
  const shift_id = shifts[0].shift_id;
  data(await write(a, first, { action: "JOIN", shift_id }));
  data(await write(b, first, { action: "JOIN", shift_id }));
  assert.equal((await write(a, first, { action: "JOIN", shift_id: shifts[1].shift_id })).status, 409);
  const edit = { action: "EDIT", shift_id, location: "东门服务点", capacity: 2, waitlist_capacity: 1 };
  await mutate(owner, first, edit);
  assert.equal((await get(b, first)).registrations[0].status, "ENROLLED");
  const ver = (await get(owner, first)).version;
  assert.equal((await write(owner, first, { ...edit, capacity: 1, expected_version: ver, reason })).status, 409);
  f.advance("2026-12-15T10:00:00");
  assert.equal((await f.call(a, "GET", f.root + "/" + first)).status, 403);
});

test("J23 部长擦除后清除成员核对前后值中的旧理由，保留本人说明与接任者更正", async t => {
  const f = await fixture(t, true);
  const { owner, lead, backup, a, b, call, get, mutate, write } = f;
  const rules = { ...(await get(owner)).rules, capacity: 2, days: [1] };
  await mutate(owner, null, { action: "CONFIGURE", rules });
  const shift_id = (await f.publish()).shifts[0].shift_id;
  const join = { action: "JOIN", shift_id };
  const firstRecord = data(await write(a, first, join)).resource_id;
  const secondRecord = data(await write(b, first, join)).resource_id;
  const oldReason = "原部长单独核对说明";
  const replacementReason = "接任者重新核验";
  const personal = "本人已核对当班时间";
  f.advance(first + "T19:20:00");
  for (const [person, registration_id] of [[a, firstRecord], [b, secondRecord]]) {
    await mutate(lead, first, { action: "ATTENDANCE", registration_id, mark: "LATE", reason: oldReason });
    await mutate(person, first, { action: "VERIFY", registration_id, agree: true, reason: personal });
    const verification = (await get(person, first)).history.find(e => e.action === "VERIFY");
    assert.equal(verification.reason, personal);
    assert.ok(!JSON.stringify(verification).includes(oldReason));
  }
  await mutate(owner, first, { action: "ASSIGN", shift_id, leader_id: backup.member });
  await mutate(backup, first, { action: "ATTENDANCE", registration_id: secondRecord,
    mark: "PRESENT", reason: replacementReason });

  // 注入旧版本已持久化的状态副本，覆盖后续核对和接任者改写两条历史。
  const org = () => [...f.app.store.shiftOrganizations.values()][0];
  const restoreCopies = () => {
    for (const event of org().weeks[0].history) {
      if (event.action === "VERIFY") {
        event.before.reason = oldReason;
        event.after.reason = oldReason;
        event.after.verification_reason = personal;
      }
      if (event.actor_id === backup.member && event.action === "ATTENDANCE") event.before.reason = oldReason;
    }
  };
  restoreCopies();
  f.app.store.flushSnapshotStrictSync();
  f.restart();
  assert.ok(org().weeks[0].history.filter(e => e.action === "VERIFY").every(e =>
    !Object.hasOwn(e.before, "reason") && !Object.hasOwn(e.after, "reason") &&
    !Object.hasOwn(e.after, "verification_reason")));
  assert.equal((await get(a, first)).registrations[0].reason, oldReason);
  restoreCopies();
  f.app.store._persistFaultInject = "rename";
  assert.equal((await call(lead, "POST", "/api/v1/me/data-delete")).status, 503);
  f.app.store._persistFaultInject = null;
  assert.equal((await get(a, first)).registrations[0].reason, oldReason);
  data(await call(lead, "POST", "/api/v1/me/data-delete"), 202);
  for (const readback of ["提交后", "重启后"]) {
    if (readback === "重启后") f.restart();
    const stored = JSON.stringify(org());
    assert.ok(!stored.includes(oldReason), readback);
    assert.ok(!stored.includes(lead.member), readback);
    const own = await get(a, first);
    assert.equal(own.registrations[0].reason, undefined);
    assert.equal(own.registrations[0].verification_reason, personal);
    const mark = own.history.find(e => e.action === "ATTENDANCE");
    assert.equal(mark.actor_id, undefined);
    assert.equal(mark.reason, undefined);
    assert.equal(mark.after.mark, "LATE");
    assert.equal(own.statistics[0].late, 1);
    const replaced = await get(b, first);
    assert.equal(replaced.registrations[0].reason, replacementReason);
    assert.equal(replaced.registrations[0].mark, "PRESENT");
    assert.equal(replaced.history.find(e => e.actor_id === backup.member).reason, replacementReason);
    const exported = data(await call(a, "POST", "/api/v1/me/data-export")).service_shifts;
    assert.ok(!JSON.stringify(exported).includes(oldReason));
  }
});

test("J23 五条正式排班路由仅接受有效 Bearer，网页会话不能读取、写入或重放", async t => {
  const issued = local(first + "T18:00:00");
  t.mock.method(Date, "now", () => issued);
  const f = await fixture(t);
  const { owner, a, call, root, get, write } = f;
  const week = await f.publish();
  const url = root + "/" + first;
  const session = f.app.identity.issueDeviceSession(f.app.store.users.get(owner.id),
    "隔离网页", null, 1, issued, "WEB_PORTAL");
  const web = f.app.identity.signWebSessionCookie({
    cloudUserId: owner.id, accessToken: session.access_token, refreshToken: session.refresh_token
  });
  const browser = { auth: { cookie: "dis_web_session=" + encodeURIComponent(web) } };
  // 先证明同一网页会话可访问原有群页面，避免因无效会话而误判排班拦截成功。
  assert.equal((await call(browser, "GET", f.base)).status, 200);
  const once = key();
  const join = { action: "JOIN", shift_id: week.shifts[0].shift_id };
  const applied = data(await write(a, first, join, once));
  const version = (await get(owner)).version;
  const before = JSON.stringify([...f.app.store.shiftOrganizations]);
  for (const caller of [browser, { auth: { ...browser.auth, authorization: "Bearer " + randomUUID() } }]) {
    for (const [method, path, body] of [
      ["GET", root], ["GET", url], ["GET", url + "/export"],
      ["POST", root, { action: "CONFIGURE", expected_version: version, reason }],
      ["POST", url, { action: "CANCEL_WEEK", expected_version: applied.version, reason }]
    ]) {
      const result = await call(caller, method, path, body);
      assert.equal(result.status, 401, method + " " + path);
      assert.equal(result.body.code, "CLOUD_AUTH_REQUIRED");
      assert.equal(result.body.data, undefined);
    }
  }
  const memberWeb = f.app.identity.issueDeviceSession(f.app.store.users.get(a.id), "隔离成员网页", null, 1, issued, "WEB_PORTAL");
  const signed = f.app.identity.signWebSessionCookie({
    cloudUserId: a.id, accessToken: memberWeb.access_token, refreshToken: memberWeb.refresh_token
  });
  const memberBrowser = { auth: { cookie: "dis_web_session=" + encodeURIComponent(signed) } };
  assert.equal((await call(memberBrowser, "POST", url, join, once)).status, 401);
  assert.equal((await write(a, first, join, once)).body.code, "REQUEST_DUPLICATE");
  const mixed = { auth: { ...browser.auth, ...a.auth } };
  const read = data(await call(mixed, "GET", url));
  assert.equal(read.my_member_id, a.member);
  assert.equal(read.manager, false);
  assert.equal((await call(mixed, "GET", url + "/export")).status, 403);
  assert.ok(JSON.stringify([...f.app.store.shiftOrganizations]) === before);
});

test("J23 过期申请连续跨时刻读取不产生审计，周结沿用已提交版本且只记一次失效", async t => {
  const f = await fixture(t, true);
  const { owner, a, get, mutate, write } = f;
  const rules = { ...(await get(owner)).rules, days: [1] };
  await mutate(owner, null, { action: "CONFIGURE", rules });
  const shift_id = (await f.publish()).shifts[0].shift_id;
  const registration_id = data(await write(a, first, { action: "JOIN", shift_id })).resource_id;
  const request = data(await write(a, first, { action: "LEAVE", registration_id, reason }));
  const saved = () => [...f.app.store.shiftOrganizations.values()][0].weeks[0];
  const before = structuredClone(saved());
  f.advance(first + "T21:05:00");
  const read = await get(owner, first);
  assert.equal(read.requests[0].status, "VOID");
  assert.equal(read.version, request.version);
  assert.equal(read.version, (await get(owner)).weeks[0].version);
  assert.ok(!read.history.some(event => event.action === "VOID"));
  f.advance(first + "T21:08:00");
  assert.deepEqual((await get(owner, first)).history, read.history);
  assert.deepEqual(saved(), before);
  const close = { action: "CLOSE", expected_version: read.version, reason };
  const once = key();
  f.app.store._persistFaultInject = "rename";
  assert.equal((await write(owner, first, close, once)).status, 503);
  f.app.store._persistFaultInject = null;
  assert.deepEqual(saved(), before);
  f.advance(first + "T21:10:00");
  const receipt = data(await write(owner, first, close, once));
  assert.equal(receipt.version, read.version + 1);
  f.restart();
  const replay = await write(owner, first, close, once);
  assert.equal(replay.body.code, "REQUEST_DUPLICATE");
  assert.deepEqual(data(replay), receipt);
  const closed = await get(owner, first);
  assert.equal(closed.status, "CLOSED");
  assert.equal(closed.requests[0].status, "VOID");
  assert.equal(closed.history.filter(e => e.action === "VOID" && e.resource_id === request.resource_id).length, 1);
  assert.equal(closed.history.filter(e => e.action === "CLOSE").length, 1);
});

test("J23 未封账上周按开班时任期保留未报名应到，续任和追溯登记不改写上周", async t => {
  const f = await fixture(t, true);
  const { a, b, c, owner, mutate, get, call } = f;
  await mutate(owner, null, { action: "END_TERM", member_id: b.member });
  await f.publish();
  f.advance("2026-12-21T10:00:00");
  const before = (await get(owner, first)).statistics;
  const owed = before.find(row => row.member_id === a.member);
  assert.equal(owed.expected, 1);
  assert.equal(owed.pending, 1);
  assert.deepEqual(owed.records, []);
  assert.ok(!before.some(row => row.member_id === b.member));
  for (const [person, from] of [[a, second], [b, first]]) {
    await mutate(owner, null, { action: "TERM", member_id: person.member,
      role: "MEMBER", valid_from: from, valid_until: "2027-02-28" });
  }
  await mutate(owner, null, { action: "END_TERM", member_id: c.member });
  f.restart();
  assert.deepEqual((await get(owner, first)).statistics, before);
  assert.deepEqual((await get(a, first)).statistics, [owed]);
  assert.equal((await call(c, "GET", f.root + "/" + first)).status, 403);
  await mutate(owner, first, { action: "CLOSE" });
  const next = await f.publish(second);
  assert.ok(next.statistics.some(r => r.member_id === b.member));
  assert.ok(!next.statistics.some(r => r.member_id === c.member));
  f.restart();
  const report = data(await call(owner, "GET", f.root + "/" + first + "/export"));
  assert.deepEqual(report.statistics, before);
  data(await call(a, "POST", "/api/v1/me/data-delete"), 202);
  assert.ok(!(await get(owner, first)).statistics.some(row => row.member_id === a.member));
  assert.ok(!(await get(owner, second)).statistics.some(row => row.member_id === a.member));
});

test("J23 旧版豁免默认抵扣，周次独立冻结规则，封账更正和重启不借用新设置", async t => {
  const f = await fixture(t, true);
  const { owner, lead, a, get, mutate, write, call } = f;
  const initial = await get(owner);
  assert.equal(initial.rules.credit_exempt, true);
  const oldRules = { ...initial.rules, days: [1] };
  delete oldRules.credit_exempt;
  for (const invalid of [null, 1, "false"]) {
    const result = await write(owner, null, { action: "CONFIGURE", expected_version: initial.version,
      reason, rules: { ...oldRules, credit_exempt: invalid } });
    assert.equal(result.status, 400);
  }
  await mutate(owner, null, { action: "CONFIGURE", rules: oldRules });
  const one = await f.publish(first);
  assert.equal(one.rules.credit_exempt, true);
  // 旧服务留下的组织规则和周表都没有该可选字段。
  const org = [...f.app.store.shiftOrganizations.values()][0];
  delete org.rules.credit_exempt;
  delete org.weeks[0].rules.credit_exempt;
  f.app.store.flushSnapshotStrictSync();
  f.restart();
  assert.equal((await get(owner)).rules.credit_exempt, true);
  await mutate(owner, null, { action: "CONFIGURE", rules: { ...oldRules, credit_exempt: false } });
  const two = await f.publish(second);
  assert.equal(two.rule_version, one.rule_version + 1);
  assert.equal(two.rules.credit_exempt, false);
  await mutate(owner, null, { action: "CONFIGURE", rules: { ...oldRules, credit_exempt: true } });
  for (const week of [one, two]) {
    const day = week.week_start;
    const registration_id = data(await write(a, day, { action: "JOIN", shift_id: week.shifts[0].shift_id })).resource_id;
    f.advance(day + "T21:10:00");
    await mutate(lead, day, { action: "ATTENDANCE", registration_id, mark: "EXEMPT" });
    await mutate(owner, day, { action: "CLOSE" });
    const closed = await get(a, day);
    assert.equal(closed.statistics[0].exempt, 1);
    assert.equal(closed.statistics[0].credited, day === first ? 1 : 0);
    await mutate(owner, day, { action: "CORRECT", registration_id, mark: "PRESENT" });
    assert.equal((await get(a, day)).statistics[0].credited, 1);
    await mutate(owner, day, { action: "CORRECT", registration_id, mark: "EXEMPT" });
  }
  f.restart();
  for (const week of [one, two]) {
    const day = week.week_start;
    const actual = await get(a, day);
    assert.equal(actual.rule_version, week.rule_version);
    assert.equal(actual.rules.credit_exempt, day === first);
    const report = data(await call(owner, "GET", f.root + "/" + day + "/export"));
    assert.equal(report.rule_version, week.rule_version);
    assert.equal(report.statistics.find(r => r.member_id === a.member).credited, day === first ? 1 : 0);
  }
});

test("J23 换班对方兼任部长仍看不到申请理由和审计副本，不能自审", async t => {
  const f = await fixture(t, true);
  const { a, lead, backup, owner, get, write, mutate } = f;
  const { shifts } = await f.publish();
  const [x, y] = shifts.map(s => s.shift_id);
  const registration_id = data(await write(a, first, { action: "JOIN", shift_id: x })).resource_id;
  data(await write(lead, first, { action: "JOIN", shift_id: y }));
  const privateNote = "不可展示给换班对方的个人说明";
  const request_id = data(await write(a, first, {
    action: "SWAP", registration_id, partner_id: lead.member, target_shift_id: y, reason: privateNote
  })).resource_id;
  async function checkPartner(status) {
    const view = await get(lead, first);
    assert.equal(view.requests[0].status, status);
    assert.equal(view.requests[0].reason, undefined);
    assert.ok(!JSON.stringify(view).includes(privateNote));
  }
  await checkPartner("OFFERED");
  data(await write(lead, first, { action: "RESPOND", request_id, accept: true, reason }));
  await checkPartner("PENDING");
  const review = { action: "REVIEW", request_id, shift_id: x, approve: true, reason,
    expected_version: (await get(lead, first)).version };
  assert.equal((await write(lead, first, review)).status, 403);
  await mutate(owner, first, { action: "ASSIGN", shift_id: x, leader_id: backup.member });
  assert.equal((await get(backup, first)).requests[0].reason, privateNote);
  assert.equal((await get(a, first)).requests[0].reason, privateNote);
  f.restart();
  await checkPartner("PENDING");
  data(await write(a, first, { action: "WITHDRAW_REQUEST", request_id, reason }));
  await checkPartner("WITHDRAWN");
});

test("J23 部长离任后候补冻结，交接提交成功才按原顺序补位", async t => {
  const f = await fixture(t, true);
  const { owner, a, b, c, lead, backup, get, write, mutate } = f;
  const rules = { ...(await get(owner)).rules, days: [1], waitlist_capacity: 2 };
  await mutate(owner, null, { action: "CONFIGURE", rules });
  const shift_id = (await f.publish()).shifts[0].shift_id;
  const join = { action: "JOIN", shift_id };
  const registration_id = data(await write(a, first, join)).resource_id;
  assert.equal(data(await write(b, first, join)).status, "WAITLISTED");
  assert.equal(data(await write(c, first, join)).status, "WAITLISTED");
  await mutate(owner, null, { action: "END_TERM", member_id: lead.member });
  data(await write(a, first, { action: "WITHDRAW", registration_id, reason }));
  const frozen = async () => {
    const view = await get(owner, first);
    assert.equal(view.shifts[0].leader_id, undefined);
    assert.equal(view.shifts[0].enrolled, 0);
    assert.equal(view.shifts[0].waiting, 2);
    assert.deepEqual(view.registrations.filter(r => r.status === "WAITLISTED")
      .map(r => [r.member_id, r.position]), [[b.member, 1], [c.member, 2]]);
    assert.ok(!view.history.some(e => e.action === "PROMOTE"));
  };
  await frozen();
  await mutate(owner, first, { action: "EDIT", shift_id, capacity: 1, waitlist_capacity: 2, location: "临时服务点" });
  assert.equal((await write(a, first, join)).status, 409);
  f.restart();
  await frozen();
  const assign = { action: "ASSIGN", shift_id, leader_id: backup.member, reason,
    expected_version: (await get(owner, first)).version };
  const once = key();
  f.app.store._persistFaultInject = "rename";
  assert.equal((await write(owner, first, assign, once)).status, 503);
  f.app.store._persistFaultInject = null;
  await frozen();
  data(await write(owner, first, assign, once));
  f.restart();
  assert.equal((await write(owner, first, assign, once)).body.code, "REQUEST_DUPLICATE");
  const final = await get(owner, first);
  assert.equal(final.shifts[0].leader_id, backup.member);
  assert.equal(final.registrations.find(r => r.member_id === b.member).status, "ENROLLED");
  assert.equal(final.registrations.find(r => r.member_id === c.member).position, 1);
  assert.equal(final.history.filter(e => e.action === "PROMOTE").length, 1);
});
