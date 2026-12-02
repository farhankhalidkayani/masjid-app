// Repository rules that used to need a linter. They run with `pnpm check` and in CI, need no dependency, and each rule
// names the files that are allowed to break it, so an exception is a visible, reviewed decision.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const SKIP = new Set(["node_modules", "dist", ".git", ".turbo", ".vite", "coverage"]);
const walk = (dir: string, out: string[] = []): string[] => {
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n)) continue;
    const p = join(dir, n);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p.slice(ROOT.length + 1));
  }
  return out;
};
const all = walk(ROOT);
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
const isTest = (f: string) => /\.test\.tsx?$/.test(f) || /(^|\/)test\//.test(f);
const code = (f: string) => /\.(ts|tsx)$/.test(f) && !f.endsWith(".d.ts");
const source = all.filter((f) => code(f) && /(^|\/)src\//.test(f) && !isTest(f));
const tests = all.filter((f) => code(f) && isTest(f));
const publicScripts = all.filter((f) => /^apps\/api\/public\/.*\.js$/.test(f));
const webSource = source.filter((f) => f.startsWith("apps/masjid-web/src/"));
const here = "packages/quality/test/quality.test.ts";

/** Removes // and /* *\/ comments (keeping "://" inside URLs) so prose like "any SMTP relay" is not mistaken for code. */
export function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\'"`])\/\/.*$/gm, "$1");
}
export const countAny = (src: string) => (stripComments(src).match(/(:\s*any\b|\bas any\b|<any[,>]|\bany\[\]|\bunknown as any\b)/g) ?? []).length;
const offenders = (files: string[], test: (src: string, f: string) => boolean, allowed: string[] = []) =>
  files.filter((f) => !allowed.includes(f) && test(stripComments(read(f)), f));

describe("the rule detectors themselves", () => {
  it("count real `any` and ignore comments and prose", () => {
    expect(countAny("const x: any = 1")).toBe(1);
    expect(countAny("f(y as any); g<any>(); const z: any[] = []; w as unknown as any")).toBe(4);
    expect(countAny("// relay: any SMTP server\nconst a = 1; /* note: any value */")).toBe(0);
    expect(countAny("const url = 'http://x'; const n: number = 1")).toBe(0);
    expect(countAny("const company = 1; const many: Many = 2")).toBe(0);
  });
  it("stripComments keeps URLs and code, drops comments", () => {
    expect(stripComments("a(); // gone\nb('http://x.y');")).toBe("a(); \nb('http://x.y');");
    expect(stripComments("a(/* gone */ 1)")).toBe("a( 1)");
  });
  it("the scan really sees the repository (a rule that scans nothing would pass forever)", () => {
    expect(source.length).toBeGreaterThan(40);
    expect(tests.length).toBeGreaterThan(30);
    expect(publicScripts.sort()).toEqual(["apps/api/public/display-sw.js", "apps/api/public/display.js", "apps/api/public/widget.js"]);
    expect(webSource.length).toBeGreaterThan(8);
  });
});

describe("type safety", () => {
  it("no `any` in source code (use unknown and narrow, or a row interface). Tests may use it.", () => {
    expect(offenders(source, (s) => countAny(s) > 0)).toEqual([]);
  });
  it("no @ts-ignore, @ts-expect-error or @ts-nocheck anywhere: fix the type instead", () => {
    expect(offenders([...source, ...tests].filter((f) => f !== here), (_s, f) => /@ts-(ignore|expect-error|nocheck)/.test(read(f)))).toEqual([]);
  });
  it("every package and app has a typecheck script, so `pnpm -r typecheck` covers it", () => {
    const manifests = all.filter((f) => /^(packages|apps)\/[^/]+\/package\.json$/.test(f));
    expect(manifests.length).toBeGreaterThan(8);
    expect(manifests.filter((f) => !JSON.parse(read(f)).scripts?.typecheck)).toEqual([]);
  });
});

describe("hygiene", () => {
  it("no focused or debugging leftovers (.only, fdescribe, fit, debugger)", () => {
    expect(offenders([...source, ...tests, ...publicScripts].filter((f) => f !== here), (s) => /\.only\(|\bfdescribe\(|\bfit\(|\bdebugger\b/.test(s))).toEqual([]);
  });
  it("console output only where it is the point (entry points, the dev mailer, default loggers)", () => {
    const allowed = ["apps/api/src/main.ts", "apps/api/src/app.ts", "packages/db/src/cli.ts", "packages/messaging/src/index.ts", "packages/auth/src/service.ts"];
    expect(offenders(source, (s) => /\bconsole\./.test(s), allowed)).toEqual([]);
  });
  it("environment variables are read only by the config loader, entry points and the test database helper", () => {
    const allowed = ["apps/api/src/main.ts", "apps/api/src/config.ts", "packages/db/src/cli.ts", "packages/db/src/testing.ts"];
    expect(offenders(source, (s) => /\bprocess\.env\b/.test(s), allowed)).toEqual([]);
  });
  it("no Math.random in source: anything unpredictable must come from node:crypto", () => {
    expect(offenders(source, (s) => /\bMath\.random\b/.test(s))).toEqual([]);
  });
  it("no committed secrets or .env files", () => {
    const patterns = [/sk_live_[0-9a-zA-Z]{10,}/, /AKIA[0-9A-Z]{16}/, /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/, /xox[bp]-[0-9A-Za-z-]{10,}/, /ghp_[0-9A-Za-z]{30,}/];
    const text = all.filter((f) => /\.(ts|tsx|js|json|sql|md|yaml|yml|html|css|example)$/.test(f) && f !== here && f !== "pnpm-lock.yaml");
    expect(text.filter((f) => patterns.some((p) => p.test(read(f))))).toEqual([]);
    expect(all.filter((f) => /(^|\/)\.env(\.[^/]*)?$/.test(f) && !f.endsWith(".example"))).toEqual([]);
  });
});

describe("browser safety", () => {
  it("nothing evaluates strings as code", () => {
    expect(offenders([...source, ...publicScripts], (s) => /(^|[^\w.])eval\(|new Function\(/.test(s))).toEqual([]);
  });
  it("raw HTML is never injected from React code, and innerHTML is confined to the widget (escaped, shadow root)", () => {
    expect(offenders([...webSource, ...source.filter((f) => f.startsWith("apps/api/"))], (s) => /dangerouslySetInnerHTML|\.innerHTML\s*=/.test(s))).toEqual([]);
    expect(offenders(publicScripts, (s) => /\.innerHTML\s*=/.test(s), ["apps/api/public/widget.js"])).toEqual([]);
  });
  it("browser storage is only used for the language and theme choices; sessions live in an HttpOnly cookie", () => {
    expect(offenders(webSource, (s) => /\b(localStorage|sessionStorage)\b/.test(s), ["apps/masjid-web/src/i18n.tsx", "apps/masjid-web/src/theme.ts"])).toEqual([]);
    // the theme module may store exactly one thing: "light" or "dark" under its own key
    const theme = stripComments(read("apps/masjid-web/src/theme.ts"));
    expect(theme.match(/\.(setItem|getItem)\(/g)).toHaveLength(2);
    expect(theme).toMatch(/const KEY = "theme"/);
    expect(offenders(webSource, (s) => /document\.cookie/.test(s))).toEqual([]);
  });
  it("every request from the admin goes through the API client (which adds the CSRF header and error handling)", () => {
    expect(offenders(webSource, (s) => /\bfetch\(/.test(s), ["apps/masjid-web/src/api.ts"])).toEqual([]);
  });
  it("the signage player and widget never write HTML from data; the player has no innerHTML at all", () => {
    expect(stripComments(read("apps/api/public/display.js"))).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/);
  });
});

describe("server safety", () => {
  it("the client address header is set in exactly one place (the server adapter) and only read elsewhere", () => {
    expect(offenders(source, (s) => /headers\.set\(\s*["']x-client-ip["']/.test(s), ["apps/api/src/server.ts"])).toEqual([]);
  });
  it("SQL text is never built from request data with string interpolation of values (parameters only)", () => {
    // Interpolation is allowed only for column names and fixed fragments chosen in code; flag the risky shapes.
    const risky = /\bquery\(\s*`[^`]*\$\{\s*(?:req|body|input|params?|slug|email|q\b|text\b)[^}]*\}/;
    expect(offenders(source, (s) => risky.test(s))).toEqual([]);
  });
  it("shared packages never import the web app and the web bundle never imports server packages (also enforced by dependency-cruiser)", () => {
    expect(offenders(source.filter((f) => f.startsWith("packages/")), (s) => /apps\/masjid-web/.test(s))).toEqual([]);
    expect(offenders(webSource, (s) => /from ["']@platform\/(auth|db|org|payments|messaging|masjid-domain|school-domain)["']/.test(s))).toEqual([]);
  });
});

describe("the written record", () => {
  it("migrations are numbered 0001.. with no gaps, duplicates or odd names", () => {
    const files = all.filter((f) => f.startsWith("packages/db/migrations/")).map((f) => f.split("/").pop()!).sort();
    expect(files.every((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))).toBe(true);
    expect(files.map((f) => Number(f.slice(0, 4)))).toEqual(files.map((_, i) => i + 1));
  });
  it("decision records (ADRs) are numbered without gaps and each states its status", () => {
    const adrs = all.filter((f) => /^docs\/adr\/\d{4}-[a-z0-9-]+\.md$/.test(f)).sort();
    expect(adrs.length).toBeGreaterThan(10);
    expect(adrs.map((f) => Number(f.split("/").pop()!.slice(0, 4)))).toEqual(adrs.map((_, i) => i + 1));
    expect(adrs.filter((f) => !/\*\*Status:\*\*/.test(read(f)))).toEqual([]);
  });
  it("every migration that creates a table also turns on row-level security for it", () => {
    const bad: string[] = [];
    for (const f of all.filter((x) => x.startsWith("packages/db/migrations/"))) {
      const sql = read(f);
      for (const m of sql.matchAll(/create table (\w+)/g)) if (!new RegExp(`alter table ${m[1]} enable row level security`).test(sql)) bad.push(`${f}: ${m[1]}`);
    }
    expect(bad).toEqual([]);
  });
});
