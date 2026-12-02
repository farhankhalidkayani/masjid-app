import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, withUser } from "@platform/db";
import { addMember, can, createOrg, isRole, listMembers, listMyOrgs, mfaRequired, PERMISSIONS, removeMember, roleIn, ROLES, setMemberRole, type Role } from "../src/index.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>;
const users: Record<string, string> = {};
let orgId: string, classId: string, studentId: string;
const mk = async (email: string) => (await admin.query("insert into users (email) values ($1) returning id", [email])).rows[0].id as string;

beforeAll(async () => {
  ({ admin, pool, close } = await createTestDb("platform_test_org"));
  for (const r of ROLES) users[r] = await mk(`${r}@org.test`);
  users.outsider = await mk("outsider@other.test");
  users.newbie = await mk("newbie@org.test");
  orgId = await createOrg(pool, users.owner!, "Org");
  for (const r of ROLES.filter((r) => r !== "owner")) await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,$3)", [orgId, users[r], r]);
  await admin.query("insert into masjids (org_id,name,slug,latitude,longitude,time_zone) values ($1,'M','m',1,1,'UTC')", [orgId]);
  const cat = (await admin.query("insert into membership_categories (org_id,name,kind) values ($1,'Individual','individual') returning id", [orgId])).rows[0].id;
  await admin.query("insert into member_records (org_id,category_id,full_name,status) values ($1,$2,'Seed Member','active')", [orgId, cat]);
  const camp = (await admin.query("insert into campaigns (org_id,name) values ($1,'Seed Campaign') returning id", [orgId])).rows[0].id;
  await admin.query("insert into donations (org_id,campaign_id,fund,amount_cents,donated_on,method,receipt_no) values ($1,$2,'general',100,'2026-01-01','cash','2026-000000')", [orgId, camp]);
  const school = (await admin.query("insert into schools (org_id,name) values ($1,'S') returning id", [orgId])).rows[0].id;
  const st = studentId = (await admin.query("insert into students (org_id,school_id,full_name) values ($1,$2,'Seed Student') returning id", [orgId, school])).rows[0].id;
  classId = (await admin.query("insert into classes (org_id,school_id,name) values ($1,$2,'Seed Class') returning id", [orgId, school])).rows[0].id;
  await admin.query("insert into class_students (class_id,student_id,org_id) values ($1,$2,$3)", [classId, st, orgId]);
  await admin.query("insert into charges (org_id,student_id,description,amount_cents,due_on) values ($1,$2,'Seed fee',1000,'2030-01-01')", [orgId, st]);
  await admin.query("insert into class_teachers (class_id,org_id,user_id) values ($1,$2,$3)", [classId, orgId, users.teacher]);
});
afterAll(() => close());

describe("permission matrix", () => {
  it("is exactly this (a change here is a deliberate, reviewed decision)", () => {
    const m = Object.fromEntries(ROLES.map((r) => [r, PERMISSIONS.filter((p) => can(r, p))]));
    expect(m).toMatchInlineSnapshot(`
      {
        "admin": [
          "org.update",
          "members.manage",
          "audit.read",
          "masjid.read",
          "masjid.write",
          "masjid.times.write",
          "announcements.write",
          "finance.read",
          "finance.write",
          "membership.read",
          "membership.write",
          "membership.payments",
          "donations.read",
          "donations.write",
          "campaigns.write",
          "school.read",
          "school.write",
          "attendance.take",
          "fees.read",
          "fees.write",
          "grades.write",
        ],
        "content": [
          "masjid.read",
          "masjid.times.write",
          "announcements.write",
        ],
        "finance": [
          "masjid.read",
          "finance.read",
          "finance.write",
          "membership.read",
          "membership.payments",
          "donations.read",
          "donations.write",
        ],
        "owner": [
          "org.update",
          "members.manage",
          "audit.read",
          "masjid.read",
          "masjid.write",
          "masjid.times.write",
          "announcements.write",
          "finance.read",
          "finance.write",
          "membership.read",
          "membership.write",
          "membership.payments",
          "donations.read",
          "donations.write",
          "campaigns.write",
          "school.read",
          "school.write",
          "attendance.take",
          "fees.read",
          "fees.write",
          "grades.write",
        ],
        "teacher": [
          "masjid.read",
          "school.read",
          "attendance.take",
          "grades.write",
        ],
        "volunteer": [
          "masjid.read",
        ],
      }
    `);
  });
  it("no role or null user gets anything unknown", () => {
    expect(can(null, "masjid.read")).toBe(false);
    expect(can("hacker" as Role, "masjid.read")).toBe(false);
    expect(isRole("owner")).toBe(true);
    expect(isRole("root")).toBe(false);
  });
  it("MFA is required for owner, admin and finance only", () => {
    expect(ROLES.filter(mfaRequired)).toEqual(["owner", "admin", "finance"]);
  });
  it("TypeScript roles equal the SQL CHECK on memberships.role", async () => {
    const r = await admin.query("select pg_get_constraintdef(oid) d from pg_constraint where conname like 'memberships_role_check'");
    const inSql = [...r.rows[0].d.matchAll(/'(\w+)'/g)].map((m: RegExpMatchArray) => m[1]).sort();
    expect(inSql).toEqual([...ROLES].sort());
  });
});

// The TypeScript matrix and the database policies must agree, or the UI will offer actions the database refuses.
describe("TypeScript permissions match what row-level security actually allows", () => {
  const attempt = async (role: Role, sql: string, params: unknown[] = []) =>
    withUser(pool, users[role]!, async (c) => {
      await c.query("savepoint s");
      try { const r = await c.query(sql, params); return (r.rowCount ?? 0) > 0 ? "allowed" : "blocked"; }
      catch (e) { await c.query("rollback to s"); return (e as { code?: string }).code === "42501" ? "blocked" : `error:${e}`; }
    });

  for (const role of ROLES) {
    it(`${role}: masjid.read`, async () => {
      expect(await attempt(role, "select 1 from masjids") === "allowed").toBe(can(role, "masjid.read"));
    });
    it(`${role}: masjid.write`, async () => {
      expect(await attempt(role, "update masjids set name = 'x' where org_id = $1", [orgId]) === "allowed").toBe(can(role, "masjid.write"));
    });
    it(`${role}: masjid.times.write`, async () => {
      const mid = (await admin.query("select id from masjids where slug='m'")).rows[0].id;
      const res = await attempt(role, "insert into masjid_times (masjid_id,org_id,prayer,adhan_time) values ($1,$2,'fajr','05:00') on conflict (masjid_id,prayer) do update set adhan_time='05:00'", [mid, orgId]);
      expect(res === "allowed").toBe(can(role, "masjid.times.write"));
    });
    it(`${role}: donations.read`, async () => {
      expect(await attempt(role, "select 1 from donations where org_id = $1", [orgId]) === "allowed").toBe(can(role, "donations.read"));
    });
    it(`${role}: donations.write (through record_donation)`, async () => {
      const res = await attempt(role, "select * from record_donation($1, null, 'general', 100, 'USD', '2026-02-02', 'cash', null, null, false, null)", [orgId]);
      expect(res === "allowed").toBe(can(role, "donations.write"));
    });
    it(`${role}: campaigns.write`, async () => {
      expect(await attempt(role, "update campaigns set name = name where org_id = $1", [orgId]) === "allowed").toBe(can(role, "campaigns.write"));
    });
    it(`${role}: membership.read (member records are personal data)`, async () => {
      expect(await attempt(role, "select 1 from member_records where org_id = $1", [orgId]) === "allowed").toBe(can(role, "membership.read"));
    });
    it(`${role}: membership.write`, async () => {
      expect(await attempt(role, "update member_records set notes = 'x' where org_id = $1", [orgId]) === "allowed").toBe(can(role, "membership.write"));
    });
    it(`${role}: membership.payments`, async () => {
      const mid = (await admin.query("select id from member_records where org_id = $1 limit 1", [orgId])).rows[0].id;
      const res = await attempt(role, "insert into member_payments (org_id, member_id, amount_cents, method, created_by) values ($1,$2,500,'cash', current_user_id()) returning 1", [orgId, mid]);
      await admin.query("delete from member_payments");
      expect(res === "allowed").toBe(can(role, "membership.payments"));
    });
    it(`${role}: special events follow masjid.times.write`, async () => {
      const mid = (await admin.query("select id from masjids where slug='m'")).rows[0].id;
      const res = await attempt(role, "insert into special_events (masjid_id, org_id, kind, title, starts_on, ends_on, event_time) values ($1,$2,'other','t','2027-01-01','2027-01-01','10:00') returning 1", [mid, orgId]);
      await admin.query("delete from special_events");
      expect(res === "allowed").toBe(can(role, "masjid.times.write"));
    });
    it(`${role}: jumuah slots follow masjid.times.write`, async () => {
      const mid = (await admin.query("select id from masjids where slug='m'")).rows[0].id;
      const res = await attempt(role, "insert into jumuah_slots (masjid_id, org_id, khutbah_time) values ($1,$2,'13:00') on conflict do nothing returning 1", [mid, orgId]);
      await admin.query("delete from jumuah_slots");
      expect(res === "allowed").toBe(can(role, "masjid.times.write"));
    });
    it(`${role}: announcements.write`, async () => {
      const mid = (await admin.query("select id from masjids where slug='m'")).rows[0].id;
      const res = await attempt(role, "insert into announcements (masjid_id, org_id, title) values ($1,$2,'t')", [mid, orgId]);
      expect(res === "allowed").toBe(can(role, "announcements.write"));
    });
    it(`${role}: school.read (children's records; a teacher sees only their own classes)`, async () => {
      expect(await attempt(role, "select 1 from students where org_id = $1", [orgId]) === "allowed").toBe(can(role, "school.read"));
    });
    it(`${role}: school.write`, async () => {
      expect(await attempt(role, "update students set grade = '5' where org_id = $1", [orgId]) === "allowed").toBe(can(role, "school.write"));
      const school = (await admin.query("select id from schools where org_id = $1 limit 1", [orgId])).rows[0].id;
      const res = await attempt(role, "insert into classes (org_id,school_id,name) values ($1,$2,'probe') returning 1", [orgId, school]);
      await admin.query("delete from classes where name = 'probe'");
      expect(res === "allowed").toBe(can(role, "school.write"));
    });
    it(`${role}: attendance.take (through set_attendance)`, async () => {
      expect(await attempt(role, "select set_attendance($1, current_date, '[]'::jsonb)", [classId]) === "allowed").toBe(can(role, "attendance.take"));
    });
    it(`${role}: fees.read and fees.write (money owed to the school; teachers and finance see none of it)`, async () => {
      expect(await attempt(role, "select 1 from charges where org_id = $1", [orgId]) === "allowed").toBe(can(role, "fees.read"));
      const res = await attempt(role, "select create_charges($1, array[$2]::uuid[], 'probe', 100, 'USD', '2030-01-01')", [orgId, studentId]);
      await admin.query("delete from charges where description = 'probe'");
      expect(res === "allowed").toBe(can(role, "fees.write"));
    });
    it(`${role}: grades.write (a teacher only for a class they teach)`, async () => {
      const res = await attempt(role, "select create_assessment($1, 'probe', 10, current_date)", [classId]);
      await admin.query("delete from assessments where title = 'probe'");
      expect(res === "allowed").toBe(can(role, "grades.write"));
    });
    it(`${role}: org.update`, async () => {
      expect(await attempt(role, "update organizations set name = 'Org' where id = $1", [orgId]) === "allowed").toBe(can(role, "org.update"));
    });
    it(`${role}: members.manage`, async () => {
      expect(await attempt(role, "select set_member_role($1, $2, 'volunteer')", [orgId, users.volunteer]) === "allowed").toBe(can(role, "members.manage"));
    });
    it(`${role}: audit.read`, async () => {
      expect(await attempt(role, "select 1 from audit_log where org_id = $1", [orgId]) === "allowed").toBe(can(role, "audit.read"));
    });
  }
});

describe("org service", () => {
  it("roleIn reports the effective role, null for outsiders", async () => {
    expect(await roleIn(pool, users.content!, orgId)).toBe("content");
    expect(await roleIn(pool, users.outsider!, orgId)).toBeNull();
  });
  it("inherits a region parent's role, best role wins", async () => {
    const region = await createOrg(pool, users.owner!, "Region");
    const child = await createOrg(pool, users.owner!, "Child", region);
    await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,'volunteer')", [child, users.finance]);
    await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,'admin')", [region, users.finance]);
    expect(await roleIn(pool, users.finance!, child)).toBe("admin");
  });
  it("org list carries the caller's effective role", async () => {
    expect((await listMyOrgs(pool, users.content!)).map((o) => [o.name, o.role])).toContainEqual(["Org", "content"]);
  });
  it("lists my orgs only", async () => {
    expect((await listMyOrgs(pool, users.outsider!))).toEqual([]);
    expect((await listMyOrgs(pool, users.volunteer!)).map((o) => o.name)).toEqual(["Org"]);
  });
  it("admin adds a member; audit row is written; members are listed", async () => {
    await addMember(pool, users.admin!, orgId, "NEWBIE@org.test", "content");
    expect((await listMembers(pool, users.admin!, orgId)).find((m) => m.email === "newbie@org.test")?.role).toBe("content");
    const a = await admin.query("select action from audit_log where org_id = $1 and action = 'member.set_role' and data ? 'role' and entity_id = (select id from memberships where org_id = $1 and user_id = $2)", [orgId, users.newbie]);
    expect(a.rowCount).toBe(1);
  });
  it("non-admins cannot add members; admins cannot mint owners; unknown users are rejected", async () => {
    await expect(addMember(pool, users.content!, orgId, "outsider@other.test", "volunteer")).rejects.toMatchObject({ code: "42501" });
    await expect(addMember(pool, users.outsider!, orgId, "outsider@other.test", "volunteer")).rejects.toMatchObject({ code: "42501" });
    await expect(addMember(pool, users.admin!, orgId, "outsider@other.test", "owner")).rejects.toMatchObject({ code: "42501" });
    await expect(addMember(pool, users.owner!, orgId, "nobody@x.test", "volunteer")).rejects.toMatchObject({ code: "P0002" });
    await mk("promote@org.test");
    await expect(addMember(pool, users.owner!, orgId, "promote@org.test", "owner")).resolves.toBeTruthy();
  });
  it("members of one org cannot list another org's members", async () => {
    expect(await listMembers(pool, users.outsider!, orgId)).toEqual([]);
  });
});

describe("member management is only possible through the checked functions", () => {
  const roleOf = async (orgId: string, uid: string) => (await admin.query("select role from memberships where org_id=$1 and user_id=$2", [orgId, uid])).rows[0]?.role ?? null;
  let o: string;
  const ids: Record<string, string> = {};
  beforeAll(async () => {
    for (const n of ["own", "adm", "fin", "vol", "out"]) ids[n] = await mk(`mm-${n}@org.test`);
    o = await createOrg(pool, ids.own!, "Members Org");
    await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,'admin'),($1,$3,'finance'),($1,$4,'volunteer')", [o, ids.adm, ids.fin, ids.vol]);
  });

  it("direct inserts, updates and deletes on memberships are denied to the app role, even for owners", async () => {
    for (const sql of [
      "insert into memberships (org_id,user_id,role) values ($1,$2,'owner')", "update memberships set role='owner' where org_id=$1", "delete from memberships where org_id=$1"])
      await expect(withUser(pool, ids.own!, (c) => c.query(sql, sql.startsWith("insert") ? [o, ids.out] : [o]))).rejects.toMatchObject({ code: "42501" });
  });
  it("an admin changes a role; the change is audited with before and after", async () => {
    await setMemberRole(pool, ids.adm!, o, ids.vol!, "content");
    expect(await roleOf(o, ids.vol!)).toBe("content");
    const a = (await admin.query("select data from audit_log where org_id=$1 and action='member.set_role' and entity_id=$2", [o, ids.vol])).rows[0].data;
    expect(a).toEqual({ from: "volunteer", to: "content" });
  });
  it("an admin cannot touch an owner or create one; an owner can", async () => {
    await expect(setMemberRole(pool, ids.adm!, o, ids.own!, "volunteer")).rejects.toMatchObject({ code: "42501" });
    await expect(setMemberRole(pool, ids.adm!, o, ids.fin!, "owner")).rejects.toMatchObject({ code: "42501" });
    await expect(removeMember(pool, ids.adm!, o, ids.own!)).rejects.toMatchObject({ code: "42501" });
    await setMemberRole(pool, ids.own!, o, ids.fin!, "owner");
    expect(await roleOf(o, ids.fin!)).toBe("owner");
  });
  it("the last owner cannot be demoted or removed, by anyone", async () => {
    const solo = await createOrg(pool, ids.own!, "Solo Org");
    await expect(setMemberRole(pool, ids.own!, solo, ids.own!, "admin")).rejects.toMatchObject({ code: "55006" });
    await expect(removeMember(pool, ids.own!, solo, ids.own!)).rejects.toMatchObject({ code: "55006" });
    expect(await roleOf(solo, ids.own!)).toBe("owner");
  });
  it("with two owners, one can be demoted", async () => {
    await setMemberRole(pool, ids.own!, o, ids.fin!, "admin");
    expect(await roleOf(o, ids.fin!)).toBe("admin");
  });
  it("removing a member ends their access immediately", async () => {
    await removeMember(pool, ids.own!, o, ids.vol!);
    expect(await roleIn(pool, ids.vol!, o)).toBeNull();
    expect((await admin.query("select data from audit_log where org_id=$1 and action='member.remove'", [o])).rows[0].data).toEqual({ role: "content" });
  });
  it("non-admins and outsiders are refused; unknown members and bad roles are rejected", async () => {
    await expect(setMemberRole(pool, ids.out!, o, ids.adm!, "volunteer")).rejects.toMatchObject({ code: "42501" });
    await expect(removeMember(pool, ids.out!, o, ids.adm!)).rejects.toMatchObject({ code: "42501" });
    await expect(setMemberRole(pool, ids.own!, o, ids.out!, "volunteer")).rejects.toMatchObject({ code: "P0002" });
    await expect(removeMember(pool, ids.own!, o, ids.out!)).rejects.toMatchObject({ code: "P0002" });
    await expect(setMemberRole(pool, ids.own!, o, ids.adm!, "emperor" as Role)).rejects.toMatchObject({ code: "23514" });
  });
  it("a region owner does not edit a child's roles through inheritance (only direct members are editable)", async () => {
    const region = await createOrg(pool, ids.own!, "Region X");
    const child = await createOrg(pool, ids.own!, "Child X", region);
    await expect(setMemberRole(pool, ids.own!, child, ids.adm!, "volunteer")).rejects.toMatchObject({ code: "P0002" });
  });
});
