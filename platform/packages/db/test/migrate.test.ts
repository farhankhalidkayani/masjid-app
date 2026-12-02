import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, migrate, withUser } from "../src/index.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>;
beforeAll(async () => { ({ admin, pool, close } = await createTestDb("platform_test_migrate")); });
afterAll(() => close());

const dir = (files: Record<string, string>) => {
  const d = mkdtempSync(join(tmpdir(), "mig-"));
  for (const [n, sql] of Object.entries(files)) writeFileSync(join(d, n), sql);
  return d;
};
const tables = async () => (await admin.query("select tablename from pg_tables where tablename like 'mt\\_%' order by 1")).rows.map((r) => r.tablename);

describe("migration runner", () => {
  it("is idempotent: the real migrations are already applied, a second run does nothing", async () => {
    expect(await migrate(admin)).toEqual([]);
  });
  it("applies in filename order and records each file", async () => {
    const d = dir({ "0102_b.sql": "create table mt_b (id int references mt_a(id));", "0101_a.sql": "create table mt_a (id int primary key);" });
    expect(await migrate(admin, d)).toEqual(["0101_a.sql", "0102_b.sql"]);
    expect(await tables()).toEqual(["mt_a", "mt_b"]);
    expect(await migrate(admin, d)).toEqual([]);
  });
  it("a failing migration rolls back completely and is not recorded", async () => {
    const d = dir({ "0201_bad.sql": "create table mt_half (id int); select 1/0;" });
    await expect(migrate(admin, d)).rejects.toThrow(/0201_bad.sql failed/);
    expect(await tables()).not.toContain("mt_half");
    expect((await admin.query("select 1 from schema_migrations where name = '0201_bad.sql'")).rowCount).toBe(0);
  });
  it("the same filename applies once it is fixed", async () => {
    const d = dir({ "0201_bad.sql": "create table mt_fixed (id int);" });
    expect(await migrate(admin, d)).toEqual(["0201_bad.sql"]);
    expect(await tables()).toContain("mt_fixed");
  });
});

describe("withUser", () => {
  it("rolls back on error and releases the connection (pool does not leak)", async () => {
    for (let i = 0; i < 25; i++) // pool max is 10: a leak would hang here
      await expect(withUser(pool, null, async (c) => { await c.query("select 1/0"); })).rejects.toThrow();
    expect(pool.waitingCount).toBe(0);
    expect(pool.idleCount).toBeGreaterThan(0);
  });
  it("sets identity only inside the transaction", async () => {
    const id = "11111111-1111-1111-1111-111111111111";
    expect(await withUser(pool, id, async (c) => (await c.query("select current_user_id() u")).rows[0].u)).toBe(id);
    expect(await withUser(pool, null, async (c) => (await c.query("select current_user_id() u")).rows[0].u)).toBeNull();
  });
  it("commits work done inside on success", async () => {
    await admin.query("create table mt_commit (n int)");
    await admin.query("grant insert, select on mt_commit to platform_app");
    await withUser(pool, null, (c) => c.query("insert into mt_commit values (1)"));
    expect((await admin.query("select count(*)::int n from mt_commit")).rows[0].n).toBe(1);
  });
});
