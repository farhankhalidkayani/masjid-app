import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "pg";

const DEFAULT_DIR = join(import.meta.dirname, "..", "migrations");

/** Forward-only: applies each unapplied *.sql in name order, one transaction per file. Needs a superuser/owner client. */
export async function migrate(c: Client, DIR = DEFAULT_DIR): Promise<string[]> {
  await c.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
  const done = new Set((await c.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name));
  const applied: string[] = [];
  for (const f of readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    await c.query("begin");
    try {
      await c.query(readFileSync(join(DIR, f), "utf8"));
      await c.query("insert into schema_migrations (name) values ($1)", [f]);
      await c.query("commit");
    } catch (e) {
      await c.query("rollback");
      throw new Error(`migration ${f} failed: ${(e as Error).message}`);
    }
    applied.push(f);
  }
  return applied;
}
