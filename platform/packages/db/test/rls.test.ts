import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, withUser } from "../src/index.ts";


let admin: pg.Client;
let app: pg.Pool;
const ids: Record<string, string> = {};

const q = (sql: string, p: unknown[] = []) => admin.query(sql, p);
const user = async (email: string) => (await q("insert into users (email) values ($1) returning id", [email])).rows[0].id as string;
const member = (org: string, u: string, role: string) => q("insert into memberships (org_id, user_id, role) values ($1,$2,$3)", [org, u, role]);
const masjid = (org: string, slug: string) =>
  q("insert into masjids (org_id,name,slug,latitude,longitude,time_zone) values ($1,$2,$2,40.7,-74,'America/New_York')", [org, slug]);

let close: () => Promise<void>;

beforeAll(async () => {
  ({ admin, pool: app, close } = await createTestDb("platform_test"));

  ids.alice = await user("alice@a.test"); // owner of org A
  ids.bob = await user("bob@b.test");     // owner of org B
  ids.vol = await user("vol@a.test");     // volunteer in org A
  ids.hq = await user("hq@region.test");  // admin of regional parent
  ids.orgA = (await q("insert into organizations (name) values ('A') returning id")).rows[0].id;
  ids.orgB = (await q("insert into organizations (name) values ('B') returning id")).rows[0].id;
  ids.region = (await q("insert into organizations (name) values ('Region') returning id")).rows[0].id;
  await q("update organizations set parent_org_id = $1 where id = $2", [ids.region, ids.orgA]);
  await member(ids.orgA, ids.alice, "owner");
  await member(ids.orgA, ids.vol, "volunteer");
  await member(ids.orgB, ids.bob, "owner");
  await member(ids.region, ids.hq, "admin");
  await masjid(ids.orgA, "masjid-a");
  await masjid(ids.orgB, "masjid-b");
});

afterAll(() => close());

describe("schema guardrails (CI check: new tables must not ship without RLS)", () => {
  it("every public table has RLS enabled and forced", async () => {
    const r = await q(`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'schema_migrations'
        and not (c.relrowsecurity and c.relforcerowsecurity)`);
    expect(r.rows).toEqual([]);
  });
  it("every RLS table has at least one policy", async () => {
    const r = await q(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'schema_migrations'
        and not exists (select 1 from pg_policies p where p.tablename = c.relname)`);
    expect(r.rows).toEqual([]);
  });
  it("every table with org_id is indexed on it", async () => {
    const r = await q(`select c.table_name from information_schema.columns c
      where c.table_schema = 'public' and c.column_name = 'org_id'
        and not exists (select 1 from pg_indexes i where i.tablename = c.table_name and i.indexdef ~ '\\(org_id')`);
    expect(r.rows).toEqual([]);
  });
  it("app role cannot bypass RLS", async () => {
    const r = await q("select rolsuper, rolbypassrls from pg_roles where rolname = 'platform_app'");
    expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });
  it("uuid_v7 yields version-7 uuids", async () => {
    const r = await q("select uuid_v7()::text as u");
    expect(r.rows[0].u[14]).toBe("7");
  });
});

describe("tenant isolation", () => {
  const slugs = (uid: string | null) =>
    withUser(app, uid, async (c) => (await c.query("select slug from masjids order by slug")).rows.map((r) => r.slug));

  it("a member sees only their org's masjids", async () => {
    expect(await slugs(ids.alice)).toEqual(["masjid-a"]);
    expect(await slugs(ids.bob)).toEqual(["masjid-b"]);
  });
  it("no identity sees nothing", async () => {
    expect(await slugs(null)).toEqual([]);
  });
  it("cannot insert into another tenant", async () => {
    await expect(withUser(app, ids.alice, (c) =>
      c.query("insert into masjids (org_id,name,slug,latitude,longitude,time_zone) values ($1,'x','x',0,0,'UTC')", [ids.orgB]),
    )).rejects.toMatchObject({ code: "42501" });
  });
  it("cannot update or delete another tenant's rows (0 rows affected)", async () => {
    const r = await withUser(app, ids.alice, async (c) => [
      (await c.query("update masjids set name = 'pwned' where org_id = $1", [ids.orgB])).rowCount,
      (await c.query("delete from masjids where org_id = $1", [ids.orgB])).rowCount,
    ]);
    expect(r).toEqual([0, 0]);
  });
  it("cannot see other orgs, memberships or users", async () => {
    const r = await withUser(app, ids.alice, async (c) => ({
      orgs: (await c.query("select name from organizations order by name")).rows.map((x) => x.name),
      members: (await c.query("select count(*)::int n from memberships where org_id = $1", [ids.orgB])).rows[0].n,
      bob: (await c.query("select count(*)::int n from users where id = $1", [ids.bob])).rows[0].n,
    }));
    expect(r).toEqual({ orgs: ["A"], members: 0, bob: 0 });
  });
  it("cannot forge a membership in another org", async () => {
    await expect(withUser(app, ids.alice, (c) =>
      c.query("insert into memberships (org_id,user_id,role) values ($1,$2,'owner')", [ids.orgB, ids.alice]),
    )).rejects.toMatchObject({ code: "42501" });
  });
  it("identity does not leak across pooled transactions", async () => {
    await withUser(app, ids.alice, (c) => c.query("select 1"));
    const c = await app.connect();
    expect((await c.query("select current_user_id() as u")).rows[0].u).toBeNull();
    c.release();
  });
});

describe("roles", () => {
  it("volunteer can read but not write masjids", async () => {
    expect(await withUser(app, ids.vol, async (c) => (await c.query("select 1 from masjids")).rowCount)).toBe(1);
    await expect(withUser(app, ids.vol, (c) =>
      c.query("insert into masjids (org_id,name,slug,latitude,longitude,time_zone) values ($1,'v','v',0,0,'UTC')", [ids.orgA]),
    )).rejects.toMatchObject({ code: "42501" });
  });
  it("owner can write masjids in their org", async () => {
    await withUser(app, ids.alice, (c) =>
      c.query("insert into masjids (org_id,name,slug,latitude,longitude,time_zone) values ($1,'n','new-one',0,0,'UTC')", [ids.orgA]));
    await q("delete from masjids where slug = 'new-one'");
  });
  it("regional admin sees and manages child orgs", async () => {
    const r = await withUser(app, ids.hq, async (c) => (await c.query("select slug from masjids")).rows.map((x) => x.slug));
    expect(r).toEqual(["masjid-a"]);
    expect(await withUser(app, ids.hq, async (c) =>
      (await c.query("update masjids set name = 'renamed' where slug = 'masjid-a'")).rowCount)).toBe(1);
  });
  it("a child admin cannot see the parent region", async () => {
    const r = await withUser(app, ids.alice, async (c) => (await c.query("select name from organizations")).rows.map((x) => x.name));
    expect(r).not.toContain("Region");
  });
});

describe("create_organization and audit log", () => {
  it("creator becomes owner and an audit row is written", async () => {
    const out = await withUser(app, ids.bob, async (c) => {
      const org = (await c.query("select create_organization('Bob Two') as id")).rows[0].id;
      return {
        role: (await c.query("select role from memberships where org_id = $1 and user_id = $2", [org, ids.bob])).rows[0].role,
        audit: (await c.query("select action from audit_log where org_id = $1", [org])).rows.map((x) => x.action),
      };
    });
    expect(out).toEqual({ role: "owner", audit: ["create"] });
  });
  it("requires authentication", async () => {
    await expect(withUser(app, null, (c) => c.query("select create_organization('x')"))).rejects.toMatchObject({ code: "28000" });
  });
  it("audit log is append-only", async () => {
    await expect(withUser(app, ids.alice, (c) => c.query("update audit_log set action = 'x'"))).rejects.toMatchObject({ code: "42501" });
    await expect(withUser(app, ids.alice, (c) => c.query("delete from audit_log"))).rejects.toMatchObject({ code: "42501" });
  });
  it("cannot write audit rows as someone else", async () => {
    await expect(withUser(app, ids.alice, (c) =>
      c.query("insert into audit_log (org_id,actor_id,action,entity) values ($1,$2,'x','y')", [ids.orgA, ids.bob]),
    )).rejects.toMatchObject({ code: "42501" });
  });
});
