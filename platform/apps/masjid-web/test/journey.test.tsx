// @vitest-environment jsdom
// The whole product, end to end, with no mocks: real UI -> real API over HTTP -> real Postgres.
// This replaces clicking through the admin by hand after every change.
import { randomBytes } from "node:crypto";
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, serve } from "@platform/api";
import { base32Decode, createAuth, stepOf, totpCode } from "@platform/auth";
import { createTestDb } from "@platform/db";
import { App, SESSION_EXPIRED } from "../src/App.tsx";
import { createApi } from "../src/api.ts";
import { localToday } from "../src/logic.ts";
import { navigate } from "../src/router.tsx";

configure({ asyncUtilTimeout: 8000 });

const PW = "correct-horse-battery";
let base: string, stopServer: () => Promise<void>, closeDb: () => Promise<void>, admin: { query: (q: string) => Promise<unknown> };
const ORIGIN = "http://localhost:5173";

/** A browser-like fetch: keeps cookies, sends Origin on every request (Node has neither). Cookies are invisible to the page's own JS. */
const jar = new Map<string, string>();
const browserFetch: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("origin", ORIGIN);
  if (jar.size) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
  const res = await fetch(input, { ...init, headers });
  for (const sc of res.headers.getSetCookie()) {
    const [pair, ...attrs] = sc.split(";");
    const [name, ...rest] = pair!.split("=");
    const value = rest.join("=");
    if (!value || /max-age=0/i.test(attrs.join(";"))) jar.delete(name!.trim()); else jar.set(name!.trim(), value);
  }
  return res;
};
let mails: { to: string; subject: string; text: string }[] = [];
let secret: Buffer;

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const tokenIn = (t: string) => new URL(t.match(/https?:\S+/)![0]).searchParams.get("token")!;
const nextCode = (plus = 1) => totpCode(secret, stepOf(Date.now()) + plus);

beforeAll(async () => {
  const db = await createTestDb("platform_test_journey");
  const auth = createAuth({ pool: db.pool, secretKey: randomBytes(32), baseUrl: "http://localhost:3000", cost: { N: 2 ** 12, r: 8, p: 1 }, mailer: { send: async (m) => void mails.push(m) } });
  const s = await serve(createApp({ pool: db.pool, auth, publicOrigin: ORIGIN, mailer: { send: async (m) => void mails.push(m) }, rateLimit: false, log: () => {} }), { port: 0, hostname: "127.0.0.1" });
  base = `http://127.0.0.1:${s.port}`;
  stopServer = s.close; closeDb = db.close; admin = db.admin;
  const api = createApi({ baseUrl: base, fetch: browserFetch, onUnauthorized: () => dispatchEvent(new Event(SESSION_EXPIRED)) });
  navigate("/signup", true);
  render(<App api={api} />);
  await screen.findByRole("heading", { name: "Create account" }); // first paint asks the server who is signed in
});
afterAll(async () => { cleanup(); await stopServer(); await closeDb(); });

const orgIdOf = async () => ((await (await browserFetch(base + "/v1/orgs")).json()) as any).orgs[0].id as string;
const signUpAndVerifyViaApi = async (email: string) => {
  await fetch(base + "/v1/auth/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: PW }) });
  await fetch(base + "/v1/auth/verify-email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: tokenIn(mails.at(-1)!.text) }) });
};

describe("owner journey", () => {
  it("1. signs up and sees the neutral confirmation", async () => {
    type("Email", "owner@mosque.test"); type("Password", PW);
    click("Create account");
    await screen.findByRole("heading", { name: "Check your email" });
    expect(mails.at(-1)!.to).toBe("owner@mosque.test");
  });
  it("2. opens the emailed link and verifies", async () => {
    navigate(`/verify-email?token=${tokenIn(mails.at(-1)!.text)}`);
    await screen.findByRole("heading", { name: "Email verified" });
  });
  it("3. a wrong password is rejected, the right one signs in", async () => {
    fireEvent.click(screen.getByRole("link", { name: "Sign in" }));
    type("Email", "owner@mosque.test"); type("Password", "not-the-password");
    click("Sign in");
    expect((await screen.findByRole("alert")).textContent).toContain("incorrect");
    type("Password", PW);
    click("Sign in");
    await screen.findByRole("heading", { name: "Your organisations" });
    // the session is an HttpOnly cookie held outside the page: nothing for a script to steal
    expect([...jar.keys()]).toEqual(["sid"]);
    expect(sessionStorage.length + localStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });
  it("4. creating an organisation works, but org data stays locked until two-factor is on", async () => {
    type("Organisation name", "Al Noor Foundation");
    click("Create");
    await screen.findByRole("heading", { name: "Al Noor Foundation" }); // permissions come from /v1/orgs (allowed without 2FA)
    const alert = await screen.findByRole("alert"); // masjid list is refused: owner role requires 2FA
    expect(alert.textContent).toContain("two-factor");
  });
  it("5. enrols two-factor, using the key shown on screen, and receives recovery codes", async () => {
    fireEvent.click(within(await screen.findByRole("alert")).getByRole("link", { name: "Set up two-factor authentication" }));
    click("Set up two-factor authentication");
    const key = (await screen.findByLabelText("Secret key")).textContent!;
    expect(screen.getByRole("img", { name: "QR code for two-factor setup" })).toBeTruthy(); // scan or type: both offered
    secret = base32Decode(key);
    type("Code from the app", totpCode(secret, stepOf(Date.now())));
    click("Turn on");
    await screen.findByRole("heading", { name: "Save your recovery codes" });
    expect(document.querySelectorAll(".codes code")).toHaveLength(10);
    fireEvent.click(screen.getByRole("link", { name: "Done" }));
    await screen.findByRole("heading", { name: "Your organisations" });
    expect(screen.queryByText(/Set up two-factor/)).toBeNull();
  });
  it("6. creates a masjid; the slug is suggested from the name", async () => {
    fireEvent.click(await screen.findByRole("link", { name: /Al Noor Foundation/ }));
    await screen.findByRole("heading", { name: "Al Noor Foundation" });
    click("Add a masjid");
    type("Masjid name", "Al Noor Masjid");
    expect((screen.getByLabelText(/Web address name/) as HTMLInputElement).value).toBe("al-noor-masjid");
    type("Latitude", "40.7128"); type("Longitude", "-74.006"); type("Time zone", "America/New_York");
    click("Create masjid");
    await screen.findByRole("heading", { name: "Al Noor Masjid" });
  });
  it("7. sees calculated times; sets adhan and iqamah; they persist and are marked as set by the admin", async () => {
    expect((await screen.findAllByText(/\(calculated\)/)).length).toBe(6);
    fireEvent.change(screen.getByLabelText("Fajr adhan"), { target: { value: "05:30" } });
    fireEvent.change(screen.getByLabelText("Fajr iqamah"), { target: { value: "05:50" } });
    click("Save times");
    await screen.findByText("Saved.");
    await waitFor(() => expect(screen.getAllByText(/\(set by you\)/)).toHaveLength(1));
    expect(screen.getByText(/5:30 AM/)).toBeTruthy();
    expect((screen.getByLabelText("Fajr iqamah") as HTMLInputElement).value).toBe("05:50");
  });
  it("8. the public widget endpoint now serves exactly what the admin set", async () => {
    const r = await fetch(`${base}/v1/public/masjids/al-noor-masjid/times?date=2026-01-15`);
    const j = await r.json() as any;
    expect(j.times.fajr).toEqual({ adhan: "05:30", iqamah: "05:50", source: "admin" });
    expect(j.times.dhuhr.source).toBe("calculated");
  });
  it("9. clearing a time reverts it to the calculated one", async () => {
    fireEvent.change(screen.getByLabelText("Fajr adhan"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Fajr iqamah"), { target: { value: "" } });
    click("Save times");
    await waitFor(() => expect(screen.queryAllByText(/\(set by you\)/)).toHaveLength(0));
    const j = await (await fetch(`${base}/v1/public/masjids/al-noor-masjid/times?date=2026-01-15`)).json() as any;
    expect(j.times.fajr.source).toBe("calculated");
  });
  it("9a. sets Maghrib's iqamah as a rule (5 minutes after the adhan); the public feed computes it and flags it", async () => {
    fireEvent.change(screen.getByLabelText("Maghrib iqamah, minutes after adhan"), { target: { value: "5" } });
    click("Save times");
    await waitFor(async () => {
      const m = (await (await fetch(`${base}/v1/public/masjids/al-noor-masjid/times?date=2026-01-15`)).json() as any).times.maghrib;
      expect(m.iqamahAfter).toBe(5);
      const mins = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
      expect(mins(m.iqamah) - mins(m.adhan)).toBe(5);
    });
    // and in summer the iqamah has moved with the adhan
    const jun = (await (await fetch(`${base}/v1/public/masjids/al-noor-masjid/times?date=2026-06-21`)).json() as any).times.maghrib;
    const jan = (await (await fetch(`${base}/v1/public/masjids/al-noor-masjid/times?date=2026-01-15`)).json() as any).times.maghrib;
    expect(jun.iqamah).not.toBe(jan.iqamah);
    // switching to a fixed time replaces the rule
    await screen.findByText(/Iqamah \d/);
    fireEvent.change(screen.getByLabelText("Maghrib iqamah"), { target: { value: "17:30" } });
    expect((screen.getByLabelText("Maghrib iqamah, minutes after adhan") as HTMLInputElement).value).toBe("");
    click("Save times");
    await waitFor(async () => {
      const m = (await (await fetch(`${base}/v1/public/masjids/al-noor-masjid/times?date=2026-01-15`)).json() as any).times.maghrib;
      expect(m).toMatchObject({ iqamah: "17:30" });
      expect(m).not.toHaveProperty("iqamahAfter");
    });
    await waitFor(() => expect(screen.queryByText(/· Iqamah/)).toBeNull()); // the form has reloaded with the saved data (the rule note is gone)
    fireEvent.change(screen.getByLabelText("Maghrib iqamah"), { target: { value: "" } });
    click("Save times"); // leave Maghrib as it was for the steps below
    await waitFor(async () => expect(((await (await fetch(`${base}/v1/public/masjids/al-noor-masjid/times?date=2026-01-15`)).json()) as any).times.maghrib).not.toHaveProperty("iqamah"));
  });
  it("9b. adds a Jumu'ah slot; the public feed shows it on a Friday and not on other days", async () => {
    click("Add a slot");
    const slot = screen.getByRole("group", { name: "Slot 1" });
    fireEvent.change(within(slot).getByLabelText("Khutbah time"), { target: { value: "13:15" } });
    fireEvent.change(within(slot).getByLabelText("Iqamah time (optional)"), { target: { value: "13:40" } });
    fireEvent.change(within(slot).getByLabelText("Khateeb (optional)"), { target: { value: "Imam Yusuf" } });
    click("Save Jumu'ah times");
    await within(slot.closest("form")!).findByRole("status"); // scoped: the prayer-times form above may still show its own "Saved."
    const fri = await (await fetch(`${base}/v1/public/masjids/al-noor-masjid/times?date=2026-11-20`)).json() as any;
    expect(fri.jumuah).toEqual([{ khutbah: "13:15", iqamah: "13:40", khateeb: "Imam Yusuf" }]);
    expect(await (await fetch(`${base}/v1/public/masjids/al-noor-masjid/times?date=2026-11-19`)).json()).not.toHaveProperty("jumuah");
  });
  it("9c. adds a Taraweeh range covering today; the public feed lists it today and not outside the range", async () => {
    click("Add a special prayer");
    const g = screen.getByRole("group", { name: "Event 1" });
    const iso = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    fireEvent.change(within(g).getByLabelText("From date"), { target: { value: iso(-1) } });
    fireEvent.change(within(g).getByLabelText("To date (same day for a single day)"), { target: { value: iso(10) } });
    fireEvent.change(within(g).getByLabelText("Time"), { target: { value: "20:45" } });
    fireEvent.change(within(g).getByLabelText("Note (optional)"), { target: { value: "8 rakat" } });
    click("Save special prayers");
    await within(g.closest("form")!).findByRole("status");
    const at = async (d: string) => (await (await fetch(`${base}/v1/public/masjids/al-noor-masjid/times?date=${d}`)).json()) as any;
    expect((await at(iso(0))).special).toEqual([{ kind: "taraweeh", title: "Taraweeh", time: "20:45", note: "8 rakat" }]);
    expect((await at(iso(10))).special).toHaveLength(1);
    expect(await at(iso(11))).not.toHaveProperty("special");
    fireEvent.click(screen.getByRole("button", { name: "Remove event 1" }));
    click("Save special prayers");
    await waitFor(async () => expect(await at(iso(0))).not.toHaveProperty("special"));
  });
  it("10. the embed code contains the real slug and script URL", () => {
    const code = (screen.getByLabelText("Embed code") as HTMLTextAreaElement).value;
    expect(code).toContain('data-masjid-widget="al-noor-masjid"');
    expect(code).toContain("/widget.js");
  });
  it("10b. posts an announcement and it appears on the public signage feed", async () => {
    type("Title", "Eid prayer at 8:30");
    click("Post announcement");
    await screen.findByText("Eid prayer at 8:30", { selector: "bdi" });
    const j = await (await fetch(`${base}/v1/public/masjids/al-noor-masjid/announcements`)).json() as any;
    expect(j.announcements.map((a: any) => a.title)).toEqual(["Eid prayer at 8:30"]);
    fireEvent.click(screen.getByRole("button", { name: "Delete Eid prayer at 8:30" }));
    await waitFor(() => expect(screen.queryByText("Eid prayer at 8:30", { selector: "bdi" })).toBeNull());
    expect(((await (await fetch(`${base}/v1/public/masjids/al-noor-masjid/announcements`)).json()) as any).announcements).toEqual([]);
  });
  it("11. editing the details updates the page; the slug stays read-only", async () => {
    expect((screen.getByLabelText(/Web address name/) as HTMLInputElement).readOnly).toBe(true);
    type("Masjid name", "Al Noor Islamic Center");
    click("Save details");
    await screen.findByRole("heading", { name: "Al Noor Islamic Center" });
  });
  it("12. server-side validation errors are shown in plain language", async () => {
    // The browser itself blocks out-of-range numbers (max=90); an unknown time zone gets past it and is caught by the server.
    type("Time zone", "Mars/Base");
    click("Save details");
    expect((await screen.findByRole("alert")).textContent).toMatch(/time zone/i);
    type("Time zone", "America/New_York");
  });
  it("13. adds a volunteer by email; unknown emails are explained", async () => {
    await signUpAndVerifyViaApi("volunteer@mosque.test");
    fireEvent.click(screen.getByRole("link", { name: /Al Noor Foundation/ }));
    await screen.findByRole("heading", { name: "Members" });
    type("Add by email", "volunteer@mosque.test");
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "volunteer" } });
    click("Add existing account");
    await screen.findByText("volunteer@mosque.test");
    type("Add by email", "nobody@mosque.test");
    click("Add existing account");
    expect((await screen.findByRole("alert")).textContent).toContain("Not found");
  });
});

describe("returning users and read-only roles", () => {
  it("13b. changes a member's role and removes another, with confirmation; access ends at once", async () => {
    await signUpAndVerifyViaApi("temp@mosque.test");
    type("Add by email", "temp@mosque.test");
    fireEvent.change(screen.getAllByLabelText("Role").at(-1)!, { target: { value: "finance" } });
    click("Add existing account");
    await screen.findByText("temp@mosque.test");
    fireEvent.change(screen.getByLabelText("Role of temp@mosque.test"), { target: { value: "content" } });
    await waitFor(async () => {
      const r = await (await browserFetch(`${base}/v1/orgs/${await orgIdOf()}/members`)).json() as any;
      expect(r.members.find((m: any) => m.email === "temp@mosque.test").role).toBe("content");
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove temp@mosque.test" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm removal of temp@mosque.test" }));
    await waitFor(() => expect(screen.queryByText("temp@mosque.test")).toBeNull());
    expect(((await (await browserFetch(`${base}/v1/orgs/${await orgIdOf()}/members`)).json()) as any).members.map((m: any) => m.email)).not.toContain("temp@mosque.test");
  });
  it("13c. the only owner cannot demote themselves: the protection is explained", async () => {
    fireEvent.change(screen.getByLabelText("Role of owner@mosque.test"), { target: { value: "admin" } });
    expect((await screen.findByRole("alert")).textContent).toContain("at least one owner");
  });
  it("13c2. invites someone by email from the Members screen: it is emailed, listed as pending, and can be revoked", async () => {
    const before = mails.length;
    type("Add by email", "guest@mosque.test");
    click("Invite by email");
    await screen.findByText("Invitation sent to guest@mosque.test.");
    expect(mails).toHaveLength(before + 1);
    expect(mails.at(-1)!.to).toBe("guest@mosque.test");
    expect(mails.at(-1)!.text).toContain(`${ORIGIN}/accept-invite?token=`);
    fireEvent.click(await screen.findByRole("button", { name: "Revoke the invitation for guest@mosque.test" }));
    await screen.findByText("No pending invitations.");
    expect(((await (await browserFetch(`${base}/v1/orgs/${await orgIdOf()}/invites`)).json()) as any).invites).toEqual([]);
  });
  it("13c3. school end to end in the real UI: school, class, student, guardian, enrol, take attendance, and the database has it", async () => {
    const id = await orgIdOf();
    navigate(`/orgs/${id}/school`);
    fireEvent.change(await screen.findByLabelText("School name"), { target: { value: "Al Noor School" } }); click("Add school");
    fireEvent.change(await screen.findByLabelText("Class name"), { target: { value: "Quran 1" } }); click("Add class");
    await screen.findByRole("button", { name: "Quran 1" });
    fireEvent.change(await screen.findByLabelText("Student name"), { target: { value: "Aisha Khan" } }); type("Grade (optional)", "3"); click("Add student");
    fireEvent.click(await screen.findByRole("button", { name: "Aisha Khan" }));
    fireEvent.change(await screen.findByLabelText("Guardian name"), { target: { value: "Mona Khan" } }); type("Email (optional)", "mona@x.test"); click("Add guardian");
    await screen.findByText("Mona Khan");
    fireEvent.click(screen.getByRole("button", { name: "Quran 1" }));
    await screen.findByRole("heading", { name: "Quran 1", level: 2 });
    fireEvent.change(await screen.findByLabelText("Add a student to this class"), { target: { value: (await screen.findAllByRole("option", { name: "Aisha Khan" }))[0]!.getAttribute("value")! } });
    click("Enrol");
    fireEvent.change(await screen.findByLabelText("Attendance of Aisha Khan"), { target: { value: "late" } });
    click("Save attendance");
    await screen.findByText("Attendance saved.");
    const k = ((await (await browserFetch(`${base}/v1/orgs/${id}/school/classes`)).json()) as any).classes[0];
    expect(k).toMatchObject({ name: "Quran 1", students: 1 });
    const r = ((await (await browserFetch(`${base}/v1/orgs/${id}/school/classes/${k.id}/attendance?date=${localToday()}`)).json()) as any).roster;
    expect(r.map((x: any) => [x.fullName, x.status])).toEqual([["Aisha Khan", "late"]]);
    navigate(`/orgs/${id}`);
    await screen.findByRole("link", { name: "Manage membership" }); // leave the page as the next step expects it
  });
  it("13d. membership end to end: category -> public application -> approval -> payment -> CSV export", async () => {
    fireEvent.click(screen.getByRole("link", { name: "Manage membership" }));
    await screen.findByRole("heading", { name: "Membership" });
    type("Category name", "Individual"); type("Fee (e.g. 50.00)", "50");
    click("Add category");
    await screen.findByText("Individual", { selector: "strong bdi" });
    expect(screen.getByText(/\$50\.00 per year/)).toBeTruthy();

    // an applicant uses the public page (no login involved)
    const org = await orgIdOf();
    navigate("/join/al-noor-masjid");
    await screen.findByRole("heading", { name: "Become a member" });
    type("Full name", "Sara Malik"); type("Email (optional)", "sara@mosque.test"); type("People in household", "3");
    click("Apply");
    expect((await screen.findByRole("status")).textContent).toContain("received");

    // the admin sees the pending application and approves it
    navigate(`/orgs/${org}/membership`);
    const row = (await screen.findByText("Sara Malik")).closest("li")!;
    expect(row.textContent).toContain("Pending approval");
    expect(row.textContent).toContain("Applied online");
    expect(row.textContent).toContain("Household of 3");
    fireEvent.click(within(row).getByRole("button", { name: "Approve Sara Malik" }));
    await waitFor(() => expect(screen.getByText("Sara Malik").closest("li")!.textContent).toContain("Active"));

    // a payment, then the totals and the export
    fireEvent.click(screen.getByRole("button", { name: "Payments of Sara Malik" }));
    const panel = await screen.findByRole("region", { name: "Payments of Sara Malik" });
    fireEvent.change(within(panel).getByLabelText("Amount (minus sign for a refund)"), { target: { value: "50" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Record payment" }));
    await within(panel).findByText("Total paid $50.00");
    const csv = await (await browserFetch(`${base}/v1/orgs/${org}/membership/export.csv`)).text();
    expect(csv).toContain("Sara Malik");
    expect(csv).toContain("sara@mosque.test");
    expect(csv).toContain(",active,");
    // an unauthenticated visitor cannot read any of it
    expect((await fetch(`${base}/v1/orgs/${org}/membership/members`)).status).toBe(401);
  });
  it("13e. donations end to end: campaign -> gift with a receipt -> summary -> statements -> public progress", async () => {
    const org = await orgIdOf();
    navigate(`/orgs/${org}/donations`);
    await screen.findByRole("heading", { name: "Donations" });
    type("Campaign name", "Masjid roof"); type("Goal (optional, e.g. 5000)", "1000");
    click("Add campaign");
    await screen.findByRole("progressbar", { name: "Progress of Masjid roof" });

    fireEvent.change(screen.getByLabelText("Amount (minus sign for a refund)"), { target: { value: "250" } });
    fireEvent.change(screen.getByLabelText("Campaign (optional)"), { target: { value: (await screen.findByRole("option", { name: "Masjid roof" })).getAttribute("value")! } });
    type("Donor name (optional)", "Aisha Khan"); type("Donor email (optional, needed for year-end statements)", "aisha@mosque.test");
    click("Record gift");
    const year = new Date().getUTCFullYear();
    expect((await screen.findByRole("status")).textContent).toBe(`Recorded. Receipt number ${year}-000001.`);
    await screen.findByText(`${year}-000001`);
    await screen.findByText("$250.00 of $1,000.00");

    // a refund is a negative row with its own receipt; the summary nets it
    fireEvent.change(screen.getByLabelText("Amount (minus sign for a refund)"), { target: { value: "-50" } });
    type("Donor email (optional, needed for year-end statements)", "aisha@mosque.test");
    click("Record gift");
    await waitFor(() => expect(screen.getByText(`${year}-000002`)).toBeTruthy());
    await screen.findByText("$200.00", { selector: "strong" });

    const st = await (await browserFetch(`${base}/v1/orgs/${org}/donations/statements.csv?year=${year}`)).text();
    expect(st).toContain("aisha@mosque.test,200.00,2,");
    const pub = await (await fetch(`${base}/v1/public/masjids/al-noor-masjid/campaigns`)).json() as any;
    expect(pub.campaigns[0]).toMatchObject({ name: "Masjid roof", goalCents: 100000, raisedCents: 20000, percent: 20 });
    expect(JSON.stringify(pub)).not.toContain("aisha");
    expect((await fetch(`${base}/v1/orgs/${org}/donations`)).status).toBe(401);
  });
  it("14. signing out and back in as the owner requires the second factor", async () => {
    click("Sign out");
    await screen.findByRole("heading", { name: "Sign in" });
    type("Email", "owner@mosque.test"); type("Password", PW);
    click("Sign in");
    await screen.findByRole("heading", { name: "Two-factor authentication" });
    type("Code", "000000");
    click("Verify");
    expect((await screen.findByRole("alert")).textContent).toContain("not valid");
    type("Code", nextCode());
    click("Verify");
    await screen.findByRole("heading", { name: "Your organisations" });
  });
  it("15. a volunteer can look but not touch", async () => {
    click("Sign out");
    await screen.findByRole("heading", { name: "Sign in" });
    type("Email", "volunteer@mosque.test"); type("Password", PW);
    click("Sign in");
    const orgLink = await screen.findByRole("link", { name: /Al Noor Foundation/ }); // wait for the list: the check below must not pass vacuously
    expect(screen.queryByText(/two-factor authentication/i)).toBeNull(); // volunteers do not need it
    fireEvent.click(orgLink);
    await screen.findByRole("heading", { name: "Al Noor Foundation" });
    expect(screen.queryByRole("button", { name: "Add a masjid" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Members" })).toBeNull();
    fireEvent.click(await screen.findByRole("link", { name: "Al Noor Islamic Center" }));
    await screen.findByText("You can view this masjid but not change it.");
    expect(((await screen.findByLabelText("Fajr adhan")) as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save times" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save details" })).toBeTruthy(); // visible but inside a disabled fieldset
    expect((screen.getByLabelText("Masjid name").closest("fieldset") as HTMLFieldSetElement).disabled).toBe(true);
  });
  it("16. a stranger cannot reach another organisation by guessing the URL", async () => {
    const orgId = (await (await browserFetch(base + "/v1/orgs")).json() as any).orgs[0].id; // still signed in as the volunteer
    click("Sign out");
    await screen.findByRole("heading", { name: "Sign in" });
    await signUpAndVerifyViaApi("stranger@other.test");
    type("Email", "stranger@other.test"); type("Password", PW);
    click("Sign in");
    await screen.findByRole("heading", { name: "Your organisations" });
    navigate(`/orgs/${orgId}`);
    await screen.findByRole("heading", { name: "Not found" });
  });
  it("17. when the server revokes the session, the UI falls back to sign-in on the next request", async () => {
    await admin.query("update sessions set revoked_at = now() where revoked_at is null");
    navigate("/orgs/00000000-0000-4000-8000-000000000000");
    await screen.findByRole("heading", { name: "Sign in" });
  });
  it("18. the whole flow works in Arabic: right-to-left, translated, and signing in and out still work", async () => {
    fireEvent.change(screen.getByLabelText("Language"), { target: { value: "ar" } });
    await screen.findByRole("heading", { name: "تسجيل الدخول" });
    expect(document.documentElement.dir).toBe("rtl");
    type("البريد الإلكتروني", "stranger@other.test"); type("كلمة المرور", PW);
    fireEvent.click(screen.getByRole("button", { name: "تسجيل الدخول" }));
    await screen.findByRole("heading", { name: "مؤسساتك" });
    fireEvent.click(screen.getByRole("button", { name: "تسجيل الخروج" }));
    await screen.findByRole("heading", { name: "تسجيل الدخول" });
  });
  it("19. a user changes their password in the UI; the old one stops working", async () => {
    fireEvent.change(screen.getByLabelText("اللغة"), { target: { value: "en" } });
    await screen.findByRole("heading", { name: "Sign in" });
    type("Email", "stranger@other.test"); type("Password", PW);
    click("Sign in");
    await screen.findByRole("heading", { name: "Your organisations" });
    fireEvent.click(screen.getByRole("link", { name: "Security" }));
    type("Current password", PW); type("New password", "a-brand-new-password-9");
    click("Change password");
    expect((await screen.findByRole("status")).textContent).toContain("Password changed");
    click("Sign out");
    await screen.findByRole("heading", { name: "Sign in" });
    type("Email", "stranger@other.test"); type("Password", PW);
    click("Sign in");
    expect((await screen.findByRole("alert")).textContent).toContain("incorrect");
    type("Password", "a-brand-new-password-9");
    click("Sign in");
    await screen.findByRole("heading", { name: "Your organisations" });
  });
});
