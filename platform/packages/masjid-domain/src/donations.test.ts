import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, withUser } from "@platform/db";
import {
  createCampaign, donationsCsv, donorStatements, listCampaigns, listDonations, NotFoundError, publicCampaigns, recordDonation, recordDonationExport, statementsCsv, summarize, updateCampaign,
} from "./index.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>;
const u: Record<string, string> = {};
let orgA: string, orgB: string, ramadan: string;
const mk = async (e: string) => (await admin.query("insert into users (email) values ($1) returning id", [e])).rows[0].id as string;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const YEAR = new Date().getUTCFullYear();

beforeAll(async () => {
  ({ admin, pool, close } = await createTestDb("platform_test_donations"));
  for (const n of ["owner", "adm", "fin", "content", "vol", "bob"]) u[n] = await mk(`${n}@don.test`);
  orgA = (await admin.query("insert into organizations (name) values ('A') returning id")).rows[0].id;
  orgB = (await admin.query("insert into organizations (name) values ('B') returning id")).rows[0].id;
  for (const [n, r] of [["owner", "owner"], ["adm", "admin"], ["fin", "finance"], ["content", "content"], ["vol", "volunteer"]] as const) await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,$3)", [orgA, u[n], r]);
  await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,'owner')", [orgB, u.bob]);
  await admin.query("insert into masjids (org_id,name,slug,latitude,longitude,time_zone) values ($1,'M','al-noor',1,1,'UTC')", [orgA]);
  ramadan = await createCampaign(pool, u.adm!, orgA, { name: "Ramadan 2027", goalCents: 100_000, fund: "ramadan" });
});
afterAll(() => close());

describe("campaigns", () => {
  it("only owner/admin manage them; owner/admin/finance read them; others see nothing", async () => {
    await expect(createCampaign(pool, u.fin!, orgA, { name: "x" })).rejects.toMatchObject({ code: "42501" });
    await expect(createCampaign(pool, u.content!, orgA, { name: "x" })).rejects.toMatchObject({ code: "42501" });
    for (const n of ["owner", "adm", "fin"]) expect((await listCampaigns(pool, u[n]!, orgA)).map((c) => c.name)).toContain("Ramadan 2027");
    for (const n of ["content", "vol", "bob"]) expect(await listCampaigns(pool, u[n]!, orgA)).toEqual([]);
  });
  it("names are unique per org; goals, funds and dates are validated by the database", async () => {
    await expect(createCampaign(pool, u.adm!, orgA, { name: "Ramadan 2027" })).rejects.toMatchObject({ code: "23505" });
    await expect(createCampaign(pool, u.adm!, orgA, { name: "Bad goal", goalCents: 0 })).rejects.toMatchObject({ code: "23514" });
    await expect(createCampaign(pool, u.adm!, orgA, { name: "Bad fund", fund: "slush" as never })).rejects.toMatchObject({ code: "23514" });
    await expect(createCampaign(pool, u.adm!, orgA, { name: "Bad dates", startsOn: "2027-02-02", endsOn: "2027-02-01" })).rejects.toMatchObject({ code: "23514" });
  });
  it("can be edited and deactivated; other tenants cannot touch them", async () => {
    await updateCampaign(pool, u.adm!, orgA, ramadan, { goalCents: 200_000, active: true });
    expect((await listCampaigns(pool, u.owner!, orgA))[0]!.goalCents).toBe(200_000);
    await expect(updateCampaign(pool, u.bob!, orgA, ramadan, { name: "pwn" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateCampaign(pool, u.fin!, orgA, ramadan, { name: "pwn" })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("recording gifts: an append-only ledger with sequential receipts", () => {
  it("finance, admin and owner record gifts; receipt numbers are sequential per org per year", async () => {
    const a = await recordDonation(pool, u.fin!, orgA, { amountCents: 5000, method: "cash", donatedOn: "2026-03-01", donorName: "Aisha Khan", donorEmail: "AISHA@x.test" });
    const b = await recordDonation(pool, u.adm!, orgA, { amountCents: 2500, method: "check", donatedOn: "2026-03-02" });
    const c = await recordDonation(pool, u.owner!, orgA, { amountCents: 1000, method: "bank", donatedOn: "2027-01-05" });
    expect([a.receiptNo, b.receiptNo, c.receiptNo]).toEqual(["2026-000001", "2026-000002", "2027-000001"]);
  });
  it("another org has its own numbering", async () => {
    expect((await recordDonation(pool, u.bob!, orgB, { amountCents: 100, method: "cash", donatedOn: "2026-01-01" })).receiptNo).toBe("2026-000001");
  });
  it("concurrent recording never duplicates or skips a receipt number", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => recordDonation(pool, u.fin!, orgA, { amountCents: 100 + i, method: "cash", donatedOn: "2028-06-01" })));
    const nums = results.map((r) => Number(r.receiptNo.split("-")[1])).sort((x, y) => x - y);
    expect(nums).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });
  it("emails are normalised; a gift to a campaign takes its fund unless one is given", async () => {
    await recordDonation(pool, u.fin!, orgA, { amountCents: 7000, method: "cash", donatedOn: "2026-03-03", donorEmail: "  Mixed@X.TEST ", campaignId: ramadan });
    await recordDonation(pool, u.fin!, orgA, { amountCents: 800, method: "cash", donatedOn: "2026-03-03", campaignId: ramadan, fund: "zakat" });
    const rows = await listDonations(pool, u.owner!, orgA, { campaignId: ramadan });
    expect(rows.map((r) => [r.fund, r.donorEmail])).toEqual(expect.arrayContaining([["ramadan", "mixed@x.test"], ["zakat", null]]));
    expect((await listDonations(pool, u.owner!, orgA, { q: "000001" })).length).toBeGreaterThan(0);
  });
  it("a refund is a negative row with its own receipt; zero is refused", async () => {
    await recordDonation(pool, u.fin!, orgA, { amountCents: -1000, method: "bank", donatedOn: "2026-03-04", note: "refund of 2026-000001", donorEmail: "aisha@x.test" });
    await expect(recordDonation(pool, u.fin!, orgA, { amountCents: 0, method: "cash" })).rejects.toMatchObject({ code: "23514" });
  });
  it("content editors, volunteers and other tenants cannot record gifts", async () => {
    for (const n of ["content", "vol", "bob"]) await expect(recordDonation(pool, u[n]!, orgA, { amountCents: 100, method: "cash" }), n).rejects.toMatchObject({ code: "42501" });
  });
  it("a gift cannot be attached to another org's (or a missing) campaign", async () => {
    const other = (await admin.query("insert into campaigns (org_id, name) values ($1,'B camp') returning id", [orgB])).rows[0].id;
    await expect(recordDonation(pool, u.fin!, orgA, { amountCents: 100, method: "cash", campaignId: other })).rejects.toMatchObject({ code: "P0002" });
    await expect(recordDonation(pool, u.fin!, orgA, { amountCents: 100, method: "cash", campaignId: "22222222-2222-2222-2222-222222222222" })).rejects.toMatchObject({ code: "P0002" });
  });
  it("nobody can edit, delete or insert directly: not even the owner", async () => {
    for (const sql of ["update donations set amount_cents = 1", "delete from donations", "insert into donations (org_id, fund, amount_cents, donated_on, method, receipt_no) values ($1,'general',1,'2026-01-01','cash','x')"])
      await expect(withUser(pool, u.owner!, (c) => c.query(sql, sql.startsWith("insert") ? [orgA] : []))).rejects.toMatchObject({ code: "42501" });
    await expect(pool.query("select * from receipt_counters")).rejects.toMatchObject({ code: "42501" });
  });
  it("validates method, currency, amount bounds, email shape and field lengths in the database", async () => {
    const base = { amountCents: 100, method: "cash" as const };
    await expect(recordDonation(pool, u.fin!, orgA, { ...base, method: "bitcoin" as never })).rejects.toMatchObject({ code: "23514" });
    await expect(recordDonation(pool, u.fin!, orgA, { ...base, currency: "usd" })).rejects.toMatchObject({ code: "23514" });
    await expect(recordDonation(pool, u.fin!, orgA, { ...base, amountCents: 2_000_000_000 })).rejects.toThrow();
    await expect(recordDonation(pool, u.fin!, orgA, { ...base, donorEmail: "not-an-email" })).rejects.toMatchObject({ code: "23514" });
    await expect(recordDonation(pool, u.fin!, orgA, { ...base, note: "x".repeat(501) })).rejects.toMatchObject({ code: "23514" });
  });
  it("a failed record does not consume a receipt number (no gaps)", async () => {
    const before = (await recordDonation(pool, u.fin!, orgA, { amountCents: 100, method: "cash", donatedOn: "2031-01-01" })).receiptNo;
    await expect(recordDonation(pool, u.fin!, orgA, { amountCents: 100, method: "bitcoin" as never, donatedOn: "2031-01-01" })).rejects.toThrow();
    const after = (await recordDonation(pool, u.fin!, orgA, { amountCents: 100, method: "cash", donatedOn: "2031-01-01" })).receiptNo;
    expect([before, after]).toEqual(["2031-000001", "2031-000002"]);
  });
  it("every gift is audited", async () => {
    expect((await admin.query("select count(*)::int n from audit_log where org_id = $1 and action = 'donation.record'", [orgA])).rows[0].n).toBeGreaterThan(10);
  });
});

describe("reading and reports", () => {
  it("members of staff list gifts; filters by fund, year and search work; others see nothing", async () => {
    expect((await listDonations(pool, u.fin!, orgA, { fund: "zakat" })).every((d) => d.fund === "zakat")).toBe(true);
    expect((await listDonations(pool, u.fin!, orgA, { year: 2027 })).map((d) => d.donatedOn.slice(0, 4))).toEqual(["2027"]);
    expect((await listDonations(pool, u.fin!, orgA, { q: "aisha" })).length).toBeGreaterThanOrEqual(2);
    expect((await listDonations(pool, u.fin!, orgA, { q: "%" })).length).toBe(0); // wildcards are literal
    for (const n of ["content", "vol", "bob"]) expect(await listDonations(pool, u[n]!, orgA)).toEqual([]);
  });
  it("the yearly summary adds gifts and subtracts refunds, by fund and month; averages count positive gifts only", async () => {
    const s = await summarize(pool, u.owner!, orgA, 2026);
    expect(s.totalCents).toBe(5000 + 2500 + 7000 + 800 - 1000);
    expect(s.gifts).toBe(5);
    expect(s.byFund.find((f) => f.fund === "ramadan")!.totalCents).toBe(7000);
    expect(s.byFund.find((f) => f.fund === "zakat")!.totalCents).toBe(800);
    expect(s.byMonth).toEqual([{ month: 3, totalCents: 14300 }]);
    expect(s.averageGiftCents).toBe(Math.round((5000 + 2500 + 7000 + 800) / 4));
    expect(s.donors).toBe(2); // aisha@x.test and mixed@x.test
  });
  it("statements: one line per donor email, refunds netted, donors with a zero or negative net omitted", async () => {
    const st = await donorStatements(pool, u.fin!, orgA, 2026);
    expect(st.map((s) => [s.donorEmail, s.totalCents, s.gifts])).toEqual([["aisha@x.test", 4000, 2], ["mixed@x.test", 7000, 1]]);
    await recordDonation(pool, u.fin!, orgA, { amountCents: 500, method: "cash", donatedOn: "2026-05-01", donorEmail: "net0@x.test" });
    await recordDonation(pool, u.fin!, orgA, { amountCents: -500, method: "cash", donatedOn: "2026-05-02", donorEmail: "net0@x.test" });
    expect((await donorStatements(pool, u.fin!, orgA, 2026)).map((s) => s.donorEmail)).not.toContain("net0@x.test");
    expect(await donorStatements(pool, u.vol!, orgA, 2026)).toEqual([]);
  });
  it("campaign totals roll up (gifts to the campaign, refunds included)", async () => {
    const c = (await listCampaigns(pool, u.owner!, orgA)).find((x) => x.id === ramadan)!;
    expect([c.raisedCents, c.donations]).toEqual([7800, 2]);
  });
});

describe("public campaign progress", () => {
  it("shows only active campaigns with totals and a capped percentage, and no donor information", async () => {
    const list = (await publicCampaigns(pool, "al-noor"))!;
    expect(list.map((c) => c.name)).toEqual(["Ramadan 2027"]);
    expect(list[0]).toEqual({ id: ramadan, name: "Ramadan 2027", goalCents: 200_000, raisedCents: 7800, percent: 3, endsOn: null });
    expect(Object.keys(list[0]!).sort()).toEqual(["endsOn", "goalCents", "id", "name", "percent", "raisedCents"]);
  });
  it("hides inactive, ended and not-yet-started campaigns; percent is capped at 100 and null without a goal", async () => {
    await createCampaign(pool, u.adm!, orgA, { name: "Closed", active: false });
    await createCampaign(pool, u.adm!, orgA, { name: "Ended", endsOn: day(-1) });
    await createCampaign(pool, u.adm!, orgA, { name: "Future", startsOn: day(5) });
    const open = await createCampaign(pool, u.adm!, orgA, { name: "No goal" });
    const small = await createCampaign(pool, u.adm!, orgA, { name: "Small goal", goalCents: 1000 });
    await recordDonation(pool, u.fin!, orgA, { amountCents: 5000, method: "cash", campaignId: small, donatedOn: "2026-04-01" });
    const list = (await publicCampaigns(pool, "al-noor"))!;
    expect(list.map((c) => c.name)).toEqual(["No goal", "Ramadan 2027", "Small goal"]);
    expect(list.find((c) => c.name === "Small goal")!.percent).toBe(100);
    expect(list.find((c) => c.name === "No goal")!.percent).toBeNull();
    void open;
  });
  it("an unknown masjid is null", async () => expect(await publicCampaigns(pool, "nope")).toBeNull());
});

describe("CSV exports", () => {
  it("quote and neutralise formulas in names and notes", async () => {
    await recordDonation(pool, u.fin!, orgA, { amountCents: 100, method: "cash", donatedOn: "2026-06-01", donorName: "=HYPERLINK(\"http://evil\")", donorEmail: "csv@x.test", note: "line1\nline2, with comma" });
    const csv = donationsCsv(await listDonations(pool, u.fin!, orgA, { q: "csv@x.test" }));
    expect(csv.split("\r\n")[0]).toBe("Receipt,Date,Amount,Currency,Fund,Campaign,Method,Donor,Email,Note");
    expect(csv).toContain("\"'=HYPERLINK");
    expect(csv).toContain("\"line1\nline2, with comma\"");
    expect(csv).toContain(",1.00,USD,");
  });
  it("statements CSV has dollars, not cents, and an audit row is written for exports", async () => {
    const csv = statementsCsv(await donorStatements(pool, u.fin!, orgA, 2026));
    expect(csv).toContain("aisha@x.test,40.00,2,");
    await recordDonationExport(pool, u.fin!, orgA, "statements", 3);
    expect((await admin.query("select data from audit_log where action = 'donation.export'")).rows[0].data).toEqual({ kind: "statements", rows: 3 });
  });
});
