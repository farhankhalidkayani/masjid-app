import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";

// Serves the built web app (`vite build` output) from the API process, so one container answers everything on one origin:
// cookies stay same-site and no CORS is needed. Paths are confined to the directory; unknown paths without a file extension fall back to
// index.html (client-side routes); files with an extension that do not exist are real 404s; source maps are never served.

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".ico": "image/x-icon", ".webp": "image/webp", ".woff": "font/woff", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json",
};

export const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

export interface StaticOptions { root: string; https: boolean }

/** Returns the response for a GET/HEAD path, or null when this handler does not own it (the API's own routes). */
export function createStaticHandler(o: StaticOptions) {
  const root = resolve(o.root);
  const base = (type: string, html: boolean): Record<string, string> => ({
    "content-type": type, "x-content-type-options": "nosniff", "referrer-policy": "same-origin",
    ...(html ? { "content-security-policy": CSP, "cache-control": "no-cache", "x-frame-options": "DENY" } : {}),
    ...(o.https ? { "strict-transport-security": "max-age=31536000; includeSubDomains" } : {}),
  });
  const load = async (rel: string): Promise<{ body: Buffer; ext: string } | null> => {
    const file = resolve(join(root, normalize(rel)));
    if (file !== root && !file.startsWith(root + sep)) return null;                 // never leave the directory
    try { const s = await stat(file); if (!s.isFile()) return null; return { body: await readFile(file), ext: extname(file).toLowerCase() }; } catch { return null; }
  };
  return async (rawPath: string, method: string): Promise<{ status: number; headers: Record<string, string>; body: Buffer | null } | null> => {
    if (method !== "GET" && method !== "HEAD") return null;
    let path: string;
    try { path = decodeURIComponent(rawPath); } catch { return { status: 400, headers: base("text/plain; charset=utf-8", false), body: Buffer.from("bad request") }; }
    if (path.includes("\0") || path.startsWith("/v1/") || path === "/v1") return null;     // the API's namespace is never answered with a page
    if (path.endsWith(".map")) return { status: 404, headers: base("text/plain; charset=utf-8", false), body: Buffer.from("not found") };
    const rel = path === "/" ? "index.html" : path.replace(/^\/+/, "");
    let f = await load(rel);
    if (!f && extname(rel) === "") f = await load("index.html");                              // a client-side route
    if (!f) return { status: 404, headers: base("text/plain; charset=utf-8", false), body: Buffer.from("not found") };
    const html = f.ext === ".html";
    const headers = base(TYPES[f.ext] ?? "application/octet-stream", html);
    if (!html) headers["cache-control"] = /^\/?assets\//.test(rel) ? "public, max-age=31536000, immutable" : "public, max-age=3600";   // build output in /assets is content-hashed
    return { status: 200, headers, body: method === "HEAD" ? null : f.body };
  };
}
