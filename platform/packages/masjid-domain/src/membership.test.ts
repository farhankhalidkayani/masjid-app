import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, withUser } from "@platform/db";
import {
  addPayment, approveMember, cancelMember, createCategory, createMemberRecord, csvCell, listCategories, listMemberRecords, listPayments, membersCsv, NotFoundError,
  publicCategories, publicSignup, recordExport, renewMember, updateCategory, updateMemberRecord,
} from "./index.ts";

let admin: pg.Client, pool: pg.Pool, close: () => Promise<void>;
const u: Record<string, string> = {};
let orgA: string, orgB: string, cat: string, fam: string;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const mk = async (e: string) => (await admin.query("insert into users (email) values ($1) returning id", [e])).rows[0].id as string;
const only = async (id: string) => (await listMemberRecords(pool, u.owner!, orgA)).find((m) => m.id === id)!;

beforeAll(async () => {
  ({ admin, pool, close } = await createTestDb("platform_test_membership"));
  for (const n of ["owner", "adm", "fin", "content", "vol", "bob"]) u[n] = await mk(`${n}@mem.test`);
  orgA = (await admin.query("insert into organizations (name) values ('A') returning id")).rows[0].id;
  orgB = (await admin.query("insert into organizations (name) values ('B') returning id")).rows[0].id;
  for (const [n, r] of [["owner", "owner"], ["adm", "admin"], ["fin", "finance"], ["content", "content"], ["vol", "volunteer"]] as const) await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,$3)", [orgA, u[n], r]);
  await admin.query("insert into memberships (org_id,user_id,role) values ($1,$2,'owner')", [orgB, u.bob]);
  await admin.query("insert into masjids (org_id,name,slug,latitude,longitude,time_zone) values ($1,'M','al-noor',1,1,'UTC')", [orgA]);
  cat = await createCategory(pool, u.owner!, orgA, { name: "Individual", kind: "individual", feeCents: 5000, currency: "USD", period: "year", active: true });
  fam = await createCategory(pool, u.owner!, orgA, { name: "Family", kind: "family", feeCents: 10000, currency: "USD", period: "year", active: true });
});
afterAll(() => close());

describe("categories", () => {
  it("owner/admin/finance read them; content and volunteers see nothing", async () => {
    for (const n of ["owner", "adm", "fin"]) expect((await listCategories(pool, u[n]!, orgA)).map((c) => c.name)).toEqual(["Family", "Individual"]);
    for (const n of ["content", "vol", "bob"]) expect(await listCategories(pool, u[n]!, orgA)).toEqual([]);
  });
  it("only owner/admin change them; names are unique per org; fees are bounded", async () => {
    await expect(createCategory(pool, u.fin!, orgA, { name: "X", kind: "group", feeCents: 0, currency: "USD", period: "none", active: true })).rejects.toMatchObject({ code: "42501" });
    await expect(createCategory(pool, u.adm!, orgA, { name: "Family", kind: "family", feeCents: 1, currency: "USD", period: "year", active: true })).rejects.toMatchObject({ code: "23505" });
    await expect(createCategory(pool, u.adm!, orgA, { name: "Neg", kind: "family", feeCents: -1, currency: "USD", period: "year", active: true })).rejects.toMatchObject({ code: "23514" });
    await expect(createCategory(pool, u.adm!, orgA, { name: "Cur", kind: "family", feeCents: 1, currency: "usd", period: "year", active: true })).rejects.toMatchObject({ code: "23514" });
    await updateCategory(pool, u.adm!, orgA, fam, { feeCents: 12000 });
    expect((await listCategories(pool, u.adm!, orgA)).find((c) => c.id === fam)!.feeCents).toBe(12000);
    await expect(updateCategory(pool, u.bob!, orgA, fam, { feeCents: 1 })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("members: lifecycle", () => {
  it("an admin-entered member starts active; effective status turns 'expired' once the renewal date passes (no job needed)", async () => {
    const id = await createMemberRecord(pool, u.adm!, orgA, { categoryId: cat, fullName: "Aisha Khan", email: "AISHA@x.test", phone: "555", householdSize: 3, renewsOn: day(10) });
    let m = await only(id);
    expect([m.status, m.email, m.householdSize, m.source, m.startedOn]).toEqual(["active", "aisha@x.test", 3, "admin", day(0)]);
    await admin.query("update member_records set renews_on = current_date - 1 where id = $1", [id]);
    m = await only(id);
    expect([m.status, m.storedStatus]).toEqual(["expired", "active"]);
    expect((await listMemberRecords(pool, u.owner!, orgA, { status: "expired" })).map((x) => x.id)).toContain(id);
    expect((await listMemberRecords(pool, u.owner!, orgA, { status: "active" })).map((x) => x.id)).not.toContain(id);
  });
  it("renewing reactivates an expired member and needs a future date", async () => {
    const id = (await listMemberRecords(pool, u.owner!, orgA, { status: "expired" }))[0]!.id;
    await expect(renewMember(pool, u.adm!, orgA, id, day(-1))).rejects.toMatchObject({ code: "23514" });
    await expect(renewMember(pool, u.fin!, orgA, id, day(365))).rejects.toMatchObject({ code: "42501" });
    await renewMember(pool, u.adm!, orgA, id, day(365));
    expect(await only(id)).toMatchObject({ status: "active", renewsOn: day(365) });
  });
  it("the 'expiring soon' filter lists active members renewing within N days", async () => {
    const soon = await createMemberRecord(pool, u.adm!, orgA, { categoryId: cat, fullName: "Soon Expiring", renewsOn: day(5) });
    const later = await createMemberRecord(pool, u.adm!, orgA, { categoryId: cat, fullName: "Much Later", renewsOn: day(200) });
    const ids = (await listMemberRecords(pool, u.owner!, orgA, { expiringInDays: 30 })).map((m) => m.id);
    expect(ids).toContain(soon);
    expect(ids).not.toContain(later);
  });
  it("cancel works once, from any state", async () => {
    const id = await createMemberRecord(pool, u.adm!, orgA, { categoryId: cat, fullName: "To Cancel" });
    await cancelMember(pool, u.adm!, orgA, id);
    expect((await only(id)).status).toBe("cancelled");
    await expect(cancelMember(pool, u.adm!, orgA, id)).rejects.toMatchObject({ code: "55000" });
    await renewMember(pool, u.adm!, orgA, id, day(30)); // a cancelled member can rejoin
    expect((await only(id)).status).toBe("active");
  });
  it("only owner/admin run the lifecycle; finance, content, volunteers and other tenants cannot", async () => {
    const id = await createMemberRecord(pool, u.adm!, orgA, { categoryId: cat, fullName: "Guarded" });
    for (const n of ["fin", "content", "vol", "bob"]) {
      await expect(cancelMember(pool, u[n]!, orgA, id), n).rejects.toMatchObject({ code: "42501" });
      await expect(createMemberRecord(pool, u[n]!, orgA, { categoryId: cat, fullName: "x" }), n).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("unknown members and categories are 'not found'; inactive categories cannot be used", async () => {
    await expect(approveMember(pool, u.adm!, orgA, "22222222-2222-2222-2222-222222222222")).rejects.toMatchObject({ code: "P0002" });
    await expect(createMemberRecord(pool, u.adm!, orgA, { categoryId: "22222222-2222-2222-2222-222222222222", fullName: "x" })).rejects.toMatchObject({ code: "P0002" });
    const dead = await createCategory(pool, u.adm!, orgA, { name: "Retired", kind: "individual", feeCents: 0, currency: "USD", period: "none", active: false });
    await expect(createMemberRecord(pool, u.adm!, orgA, { categoryId: dead, fullName: "x" })).rejects.toMatchObject({ code: "P0002" });
  });
  it("every lifecycle change is audited", async () => {
    const a = (await admin.query("select distinct action from audit_log where org_id = $1 and entity = 'member'", [orgA])).rows.map((r) => r.action).sort();
    expect(a).toEqual(expect.arrayContaining(["member.cancel", "member.create", "member.renew"]));
  });
});

describe("dates do not depend on the server's time zone", () => {
  it("a date written by the database reads back as the same calendar day when the server runs east of UTC", async () => {
    const orig = process.env.TZ;
    process.env.TZ = "Pacific/Auckland"; // UTC+12/13: a local-midnight Date would read as the previous day in UTC
    try {
      const id = await createMemberRecord(pool, u.adm!, orgA, { categoryId: cat, fullName: "Time Zone Test", renewsOn: day(40) });
      const m = (await listMemberRecords(pool, u.owner!, orgA, { q: "Time Zone Test" }))[0]!;
      const dbToday = (await admin.query("select current_date::text as d")).rows[0].d;
      expect([m.id, m.startedOn, m.renewsOn]).toEqual([id, dbToday, day(40)]);
    } finally { process.env.TZ = orig; }
  });
});

describe("members: public applications", () => {
  it("a public application is pending, flagged online, and invisible to non-staff", async () => {
    await publicSignup(pool, "al-noor", { categoryId: cat, fullName: "  Omar Ali  ", email: "Omar@X.test", phone: "555-1", householdSize: 2 });
    const m = (await listMemberRecords(pool, u.owner!, orgA, { status: "pending" })).find((x) => x.fullName === "Omar Ali")!;
    expect([m.status, m.source, m.email, m.householdSize, m.startedOn]).toEqual(["pending", "online", "omar@x.test", 2, null]);
    expect(await listMemberRecords(pool, u.vol!, orgA)).toEqual([]);
  });
  it("applying twice with the same email and category is one application; another category is a new one", async () => {
    const before = (await listMemberRecords(pool, u.owner!, orgA, { status: "pending" })).length;
    await publicSignup(pool, "al-noor", { categoryId: cat, fullName: "Omar Ali", email: "omar@x.test" });
    expect((await listMemberRecords(pool, u.owner!, orgA, { status: "pending" })).length).toBe(before);
    await publicSignup(pool, "al-noor", { categoryId: fam, fullName: "Omar Ali", email: "omar@x.test" });
    expect((await listMemberRecords(pool, u.owner!, orgA, { status: "pending" })).length).toBe(before + 1);
  });
  it("rejects unknown masjids, unknown or inactive categories, and invalid data", async () => {
    await expect(publicSignup(pool, "nope", { categoryId: cat, fullName: "x" })).rejects.toMatchObject({ code: "P0002" });
    await expect(publicSignup(pool, "al-noor", { categoryId: "22222222-2222-2222-2222-222222222222", fullName: "x" })).rejects.toMatchObject({ code: "P0002" });
    await expect(publicSignup(pool, "al-noor", { categoryId: cat, fullName: "x", email: "not-an-email" })).rejects.toMatchObject({ code: "23514" });
    await expect(publicSignup(pool, "al-noor", { categoryId: cat, fullName: "x", householdSize: 99 })).rejects.toMatchObject({ code: "23514" });
  });
  it("the public category list shows active categories only, with no internal fields", async () => {
    const list = (await publicCategories(pool, "al-noor"))!;
    expect(list.map((c) => c.name)).toEqual(["Family", "Individual"]);
    expect(Object.keys(list[0]!).sort()).toEqual(["currency", "feeCents", "id", "kind", "name", "period"]);
    expect(await publicCategories(pool, "nope")).toBeNull();
  });
  it("approval: pending -> active once; renewal date is recorded; then the status machine refuses a second approval", async () => {
    const id = (await listMemberRecords(pool, u.owner!, orgA, { status: "pending" })).find((x) => x.fullName === "Omar Ali")!.id;
    await expect(renewMember(pool, u.adm!, orgA, id, day(30))).rejects.toMatchObject({ code: "55000" }); // approve first
    await approveMember(pool, u.adm!, orgA, id, day(365));
    expect(await only(id)).toMatchObject({ status: "active", renewsOn: day(365), startedOn: day(0) });
    await expect(approveMember(pool, u.adm!, orgA, id)).rejects.toMatchObject({ code: "55000" });
  });
});

describe("members: editing, search and tenant isolation", () => {
  it("admins edit profile fields; the database refuses direct status/renewal changes (column grants)", async () => {
    const id = await createMemberRecord(pool, u.adm!, orgA, { categoryId: cat, fullName: "Edit Me" });
    await updateMemberRecord(pool, u.adm!, orgA, id, { fullName: "Edited", email: "Ed@X.test", phone: "", householdSize: 4 });
    expect(await only(id)).toMatchObject({ fullName: "Edited", email: "ed@x.test", phone: null, householdSize: 4 });
    for (const sql of ["update member_records set status = 'active' where id = $1", "update member_records set renews_on = current_date + 900 where id = $1", "update member_records set started_on = '2000-01-01' where id = $1"])
      await expect(withUser(pool, u.adm!, (c) => c.query(sql, [id]))).rejects.toMatchObject({ code: "42501" });
    await expect(withUser(pool, u.owner!, (c) => c.query("insert into member_records (org_id, category_id, full_name, status) values ($1,$2,'x','active')", [orgA, cat]))).rejects.toMatchObject({ code: "42501" });
  });
  it("finance can read but not edit; other tenants cannot see or edit anything", async () => {
    const id = (await listMemberRecords(pool, u.owner!, orgA))[0]!.id;
    await expect(updateMemberRecord(pool, u.fin!, orgA, id, { fullName: "Hacked" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateMemberRecord(pool, u.bob!, orgA, id, { fullName: "Hacked" })).rejects.toBeInstanceOf(NotFoundError);
    expect(await listMemberRecords(pool, u.bob!, orgA)).toEqual([]);
    expect((await listMemberRecords(pool, u.fin!, orgA)).length).toBeGreaterThan(0);
  });
  it("search matches name or email, ignoring case; % and _ in the search text are literal", async () => {
    await createMemberRecord(pool, u.adm!, orgA, { categoryId: cat, fullName: "100% Sure_Person", email: "sure@x.test" });
    expect((await listMemberRecords(pool, u.owner!, orgA, { q: "sure_PERSON" })).map((m) => m.fullName)).toEqual(["100% Sure_Person"]);
    expect((await listMemberRecords(pool, u.owner!, orgA, { q: "SURE@X" })).length).toBe(1);
    expect((await listMemberRecords(pool, u.owner!, orgA, { q: "%" })).map((m) => m.fullName)).toEqual(["100% Sure_Person"]);
    expect(await listMemberRecords(pool, u.owner!, orgA, { q: "zzz-no-match" })).toEqual([]);
  });
  it("a category cannot belong to another org (composite key)", async () => {
    const other = (await admin.query("insert into membership_categories (org_id, name, kind) values ($1,'Other','group') returning id", [orgB])).rows[0].id;
    await expect(admin.query("insert into member_records (org_id, category_id, full_name) values ($1,$2,'x')", [orgA, other])).rejects.toMatchObject({ code: "23503" });
  });
});

describe("payments: an append-only ledger", () => {
  let member: string;
  beforeAll(async () => { member = await createMemberRecord(pool, u.adm!, orgA, { categoryId: cat, fullName: "Payer" }); });

  it("finance, admin and owner record payments; totals and last date roll up", async () => {
    await addPayment(pool, u.fin!, orgA, member, { amountCents: 5000, method: "cash", paidOn: day(-3), reference: "receipt 17" });
    await addPayment(pool, u.adm!, orgA, member, { amountCents: 2500, method: "check" });
    const m = await only(member);
    expect([m.paidCents, m.lastPaidOn]).toEqual([7500, day(0)]);
    expect((await listPayments(pool, u.fin!, orgA, member)).map((p) => p.amountCents)).toEqual([2500, 5000]);
  });
  it("a refund is a negative row; the total drops; zero is refused", async () => {
    await addPayment(pool, u.adm!, orgA, member, { amountCents: -1000, method: "other", reference: "refund" });
    expect((await only(member)).paidCents).toBe(6500);
    await expect(addPayment(pool, u.adm!, orgA, member, { amountCents: 0, method: "cash" })).rejects.toMatchObject({ code: "23514" });
    await expect(addPayment(pool, u.adm!, orgA, member, { amountCents: 100, method: "bitcoin" as never })).rejects.toMatchObject({ code: "23514" });
  });
  it("nobody can edit or delete a payment, not even the owner", async () => {
    for (const sql of ["update member_payments set amount_cents = 1", "delete from member_payments"])
      await expect(withUser(pool, u.owner!, (c) => c.query(sql))).rejects.toMatchObject({ code: "42501" });
  });
  it("content, volunteers and other tenants cannot record or read payments", async () => {
    await expect(addPayment(pool, u.content!, orgA, member, { amountCents: 100, method: "cash" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(addPayment(pool, u.vol!, orgA, member, { amountCents: 100, method: "cash" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(addPayment(pool, u.bob!, orgA, member, { amountCents: 100, method: "cash" })).rejects.toBeInstanceOf(NotFoundError);
    expect(await listPayments(pool, u.vol!, orgA, member)).toEqual([]);
  });
  it("a payment cannot be attributed to someone else, or attached to another org's member", async () => {
    await expect(withUser(pool, u.fin!, (c) => c.query("insert into member_payments (org_id, member_id, amount_cents, method, created_by) values ($1,$2,100,'cash',$3)", [orgA, member, u.owner]))).rejects.toMatchObject({ code: "42501" });
    await expect(admin.query("insert into member_payments (org_id, member_id, amount_cents, method) values ($1,$2,100,'cash')", [orgB, member])).rejects.toMatchObject({ code: "23503" });
  });
});

describe("CSV export", () => {
  it("quotes commas, quotes and newlines", () => {
    expect(csvCell("a,b")).toBe('"a,b"'); expect(csvCell('say "hi"')).toBe('"say ""hi"""'); expect(csvCell("l1\nl2")).toBe('"l1\nl2"'); expect(csvCell(null)).toBe(""); expect(csvCell(5)).toBe("5");
  });
  it("neutralises spreadsheet formulas (=, +, -, @, tab, carriage return)", () => {
    for (const evil of ["=HYPERLINK(\"http://evil\")", "+1+1", "-2+3", "@SUM(A1)", "\t=1", "\r=1"]) expect(csvCell(evil).replace(/^"/, "")).toMatch(/^'/);
    expect(csvCell("normal-name")).toBe("normal-name"); expect(csvCell("O'Brien")).toBe("O'Brien");
  });
  it("a full export has a header and CRLF line ends; a hostile name cannot become a formula", async () => {
    await createMemberRecord(pool, u.adm!, orgA, { categoryId: cat, fullName: "=cmd|' /C calc'!A1", email: "csv@x.test" });
    const csv = membersCsv(await listMemberRecords(pool, u.owner!, orgA));
    expect(csv.split("\r\n")[0]).toBe("Name,Email,Phone,Category,Household,Status,Started,Renews,Paid (cents),Last payment,Source,Notes");
    expect(csv).toContain("'=cmd|' /C calc'!A1");
    expect(csv.endsWith("\r\n")).toBe(true);
  });
  it("an export is recorded in the audit log", async () => {
    await recordExport(pool, u.owner!, orgA, 7);
    expect((await admin.query("select data from audit_log where org_id = $1 and action = 'member.export'", [orgA])).rows[0].data).toEqual({ rows: 7 });
  });
});
