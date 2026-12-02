import pg from "pg";
import { migrate } from "./migrate.ts";

const ADMIN = process.env.DATABASE_ADMIN_URL ?? "postgres://postgres:dev@localhost:54329/postgres";

/** Fresh migrated database for a test file. `admin` is a superuser client (seeding/inspection); `pool` is platform_app. */
export async function createTestDb(name: string) {
  const root = new pg.Client({ connectionString: ADMIN });
  await root.connect();
  // Roles are cluster-wide: parallel test files must not create/alter platform_app at the same time.
  await root.query("select pg_advisory_lock(727001)");
  await root.query(`drop database if exists ${name} with (force)`);
  await root.query(`create database ${name}`);
  const at = (user: string, pass: string) => { const u = new URL(ADMIN); u.username = user; u.password = pass; u.pathname = `/${name}`; return u.toString(); };
  const admin = new pg.Client({ connectionString: at("postgres", "dev") });
  await admin.connect();
  await migrate(admin);
  await admin.query("alter role platform_app login password 'app'");
  await root.end(); // releases the advisory lock
  const pool = new pg.Pool({ connectionString: at("platform_app", "app") });
  return { admin, pool, close: async () => { await pool.end(); await admin.end(); } };
}
