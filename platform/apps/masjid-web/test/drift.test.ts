// The browser bundle restates the API contract (it must not import server code). These tests fail if it drifts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { METHODS as SERVER_METHODS, PRAYERS as SERVER_PRAYERS } from "@platform/masjid-domain";
import { PERMISSIONS, ROLES as SERVER_ROLES } from "@platform/org";
import { METHODS, PRAYERS, ROLES } from "../src/api.ts";

describe("web constants equal the server's", () => {
  it("calculation methods", () => expect([...METHODS].sort()).toEqual([...SERVER_METHODS].sort()));
  it("prayers, in order", () => expect([...PRAYERS]).toEqual([...SERVER_PRAYERS]));
  it("roles, in order", () => expect([...ROLES]).toEqual([...SERVER_ROLES]));
  it("every server permission is known to the web type (compile-time list mirrored here)", () => {
    const web = ["org.update", "members.manage", "audit.read", "masjid.read", "masjid.write", "masjid.times.write", "announcements.write", "finance.read", "finance.write", "membership.read", "membership.write", "membership.payments", "donations.read", "donations.write", "campaigns.write", "school.read", "school.write", "attendance.take", "fees.read", "fees.write", "grades.write"];
    expect(web).toEqual([...PERMISSIONS]);
  });
});

describe("static page", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  it("declares a language, viewport and a strict CSP without inline scripts or eval", () => {
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("viewport");
    const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)![1]!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline|\*/);
    expect(csp).toContain("frame-ancestors 'none'");
  });
});
