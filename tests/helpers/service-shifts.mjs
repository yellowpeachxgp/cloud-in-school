import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createCampusCloudApp } from "../../apps/api/src/app.mjs";
import { SnapshotFs } from "./snapshot-fs.mjs";

export const first = "2026-12-14";
export const second = "2026-12-21";
export const local = time => Date.parse(time + "+08:00");
export const reason = "服务社例行调整";
export const key = () => "shift-" + randomUUID();

export function data(result, status = 200) {
  assert.equal(result.status, status, result.body.code);
  return result.body.data;
}

export async function shiftFixture(t, durable = false) {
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
