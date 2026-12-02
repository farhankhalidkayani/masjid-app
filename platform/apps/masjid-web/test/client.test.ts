import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, createApi } from "../src/api.ts";

afterEach(() => vi.unstubAllGlobals());
const stub = (f: (url: string, init: RequestInit) => Response | Promise<Response>) => vi.stubGlobal("fetch", vi.fn(async (u: string, i: RequestInit) => f(u, i)));
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("api client", () => {
  it("sends JSON bodies with the CSRF header and never an Authorization header or token", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    stub((url, init) => { seen = { url, init }; return json(200, { id: "1" }); });
    await createApi({ baseUrl: "http://x", onUnauthorized: () => {} }).createOrg("A");
    expect(seen!.url).toBe("http://x/v1/orgs");
    expect(seen!.init.headers).toEqual({ "x-requested-with": "web", "content-type": "application/json" });
    expect(seen!.init.credentials).toBe("same-origin");
    expect(seen!.init.body).toBe('{"name":"A"}');
  });
  it("sign-up and password reset carry the page language so the email arrives in it", async () => {
    const bodies: string[] = [];
    stub((_u, i) => { bodies.push(String(i.body)); return json(202, { ok: true }); });
    const api = createApi({ onUnauthorized: () => {} });
    await api.signUp("a@b.co", "pw", "ar"); await api.forgotPassword("a@b.co", "ur"); await api.signUp("a@b.co", "pw");
    expect(bodies).toEqual(['{"email":"a@b.co","password":"pw","lang":"ar"}', '{"email":"a@b.co","lang":"ur"}', '{"email":"a@b.co","password":"pw"}']);
  });
  it("a plain GET carries only the CSRF header and no body", async () => {
    let init: RequestInit | undefined;
    stub((_u, i) => { init = i; return json(200, { orgs: [] }); });
    await createApi({ onUnauthorized: () => {} }).listOrgs();
    expect(init!.headers).toEqual({ "x-requested-with": "web" });
    expect(init!.body).toBeUndefined();
  });
  it("turns error responses into ApiError with code and details", async () => {
    stub(() => json(400, { error: { code: "validation_failed", message: "invalid request", details: ["name: required"] } }));
    const err = await createApi({ onUnauthorized: () => {} }).createOrg("").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: "validation_failed", details: ["name: required"] });
  });
  it("network failure -> ApiError network", async () => {
    stub(() => { throw new TypeError("fetch failed"); });
    expect(await createApi({ onUnauthorized: () => {} }).listOrgs().catch((e) => e)).toMatchObject({ status: 0, code: "network" });
  });
  it("a 200 that is not JSON (e.g. a proxy serving index.html) is an error, never a value", async () => {
    stub(() => new Response("<!doctype html><html></html>", { status: 200, headers: { "content-type": "text/html" } }));
    const err = await createApi({ onUnauthorized: () => {} }).me().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: "bad_response" });
  });
  it("non-JSON error bodies (e.g. a proxy 502 page) still produce a clean ApiError", async () => {
    stub(() => new Response("<html>Bad gateway</html>", { status: 502 }));
    expect(await createApi({ onUnauthorized: () => {} }).listOrgs().catch((e) => e)).toMatchObject({ status: 502, code: "unknown" });
  });
  it("reports a rejected session, but not a failed login or a pending second factor", async () => {
    const out = vi.fn();
    const api = createApi({ onUnauthorized: out });
    stub(() => json(401, { error: { code: "unauthenticated", message: "x" } }));
    await api.me().catch(() => {});
    expect(out).toHaveBeenCalledTimes(1);
    stub(() => json(401, { error: { code: "invalid_credentials", message: "x" } }));
    await api.login("a@b.co", "x").catch(() => {});
    stub(() => json(401, { error: { code: "mfa_required", message: "x" } }));
    await api.listOrgs().catch(() => {});
    expect(out).toHaveBeenCalledTimes(1);
  });
  it("uses the injected fetch (tests supply a cookie jar)", async () => {
    const mine = vi.fn(async () => json(200, { orgs: [] }));
    await createApi({ onUnauthorized: () => {}, fetch: mine as unknown as typeof fetch }).listOrgs();
    expect(mine).toHaveBeenCalled();
  });
  it("encodes the date query", async () => {
    let url = "";
    stub((u) => { url = u; return json(200, {}); });
    await createApi({ onUnauthorized: () => {} }).getTimes("m1", "2026-01-15&x=1");
    expect(url).toBe("/v1/masjids/m1/times?date=2026-01-15%26x%3D1");
  });
});
