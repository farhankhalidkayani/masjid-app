import pg from "pg";
export { migrate } from "./migrate.ts";

// SQL `date` columns come back as plain "YYYY-MM-DD" strings. The driver's default is a JS Date at *local* midnight, which
// turns into the previous day when read as UTC on any server east of Greenwich.
pg.types.setTypeParser(1082, (v: string) => v);

/**
 * Run `fn` in a transaction as `userId`. RLS reads `app.user_id`; `set_config(..., true)` scopes it to this
 * transaction so a pooled connection can't leak identity. Connect as platform_app, never as a superuser.
 */
export async function withUser<T>(pool: pg.Pool, userId: string | null, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("select set_config('app.user_id', $1, true)", [userId ?? ""]);
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
export { createTestDb } from "./testing.ts";
