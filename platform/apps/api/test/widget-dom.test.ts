// @vitest-environment jsdom
// The widget really mounted in a DOM: fetches, shadow root, and failure isolation.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = readFileSync(join(import.meta.dirname, "..", "public", "widget.js"), "utf8");
const times = { masjid: "Al Noor", date: "2026-01-15", times: { fajr: { adhan: "05:58", iqamah: null, approximated: false } } };
const camps = { campaigns: [{ id: "c1", name: "New roof", goalCents: 1000, raisedCents: 500, endsOn: null }] };

async function mount(attrs: string, routes: Record<string, () => Response | Promise<Response>>) {
  document.body.innerHTML = `<div data-masjid-widget="al-noor" ${attrs}></div>`;
  const calls: string[] = [];
  globalThis.fetch = (async (u: string) => {
    calls.push(String(u));
    const key = Object.keys(routes).find((k) => String(u).includes(k));
    if (!key) throw new Error("unexpected " + u);
    return routes[key]!();
  }) as typeof fetch;
  (0, eval)(SRC); // the script mounts itself, as it would in a page
  await new Promise((r) => setTimeout(r, 30));
  return { html: document.querySelector("div")!.shadowRoot!.innerHTML, calls };
}
const json = (b: unknown, status = 200) => () => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

describe("widget mounted in a page", () => {
  it("without data-campaigns it never asks for campaigns", async () => {
    const r = await mount("", { "/times": json(times), "/campaigns": json(camps) });
    expect(r.html).toContain("Fajr");
    expect(r.html).not.toContain("Fundraising");
    expect(r.calls.some((c) => c.includes("/campaigns"))).toBe(false);
  });
  it("with data-campaigns=true it shows the progress bar", async () => {
    const r = await mount('data-campaigns="true" data-currency="eur"', { "/times": json(times), "/campaigns": json(camps) });
    expect(r.html).toContain("Fajr");
    expect(r.html).toContain("50% · €5 of €10");
  });
  it("a failing, slow-erroring or malformed campaigns response never costs the prayer times", async () => {
    for (const bad of [json({ error: 1 }, 500), () => { throw new Error("network"); }, json("garbage"), json({ campaigns: "x" })]) {
      const r = await mount('data-campaigns="true"', { "/times": json(times), "/campaigns": bad });
      expect(r.html).toContain("Fajr");
      expect(r.html).not.toContain("Fundraising");
    }
  });
  it("a bad currency attribute falls back to USD", async () => {
    const r = await mount('data-campaigns="true" data-currency="<b>"', { "/times": json(times), "/campaigns": json(camps) });
    expect(r.html).toContain("$5 of $10");
  });
});
