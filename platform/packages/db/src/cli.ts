import pg from "pg";
import { migrate } from "./migrate.ts";

const c = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL ?? "postgres://postgres:dev@localhost:54329/postgres" });
await c.connect();
console.log("applied:", await migrate(c));
// Production: give the application role a login password (the migrations create it without one). Never done in tests: they set their own.
if (process.env.DATABASE_APP_PASSWORD) await c.query(`alter role platform_app login password ${c.escapeLiteral(process.env.DATABASE_APP_PASSWORD)}`);
await c.end();
