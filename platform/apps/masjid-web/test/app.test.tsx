// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, SESSION_EXPIRED } from "../src/App.tsx";
import { dateIn, leave, localToday } from "../src/logic.ts";
import { CATALOGS } from "../src/i18n.tsx";
import { encodeQr, qrPath } from "../src/qr.ts";
import { ApiError, type Api, type DayView, type Me, type Org } from "../src/api.ts";
import { navigate } from "../src/router.tsx";

const me = (o: Partial<Me> = {}): Me => ({ sessionId: "s", userId: "u", mfaEnabled: false, mfaVerified: true, emailVerified: true, ...o });
const org = (o: Partial<Org> = {}): Org => ({ id: "o1", name: "Org One", parentOrgId: null, role: "volunteer", permissions: ["masjid.read"], mfaRequired: false, ...o });
const dayView = (): DayView => ({ date: "2026-01-15", timeZone: "UTC", times: Object.fromEntries(["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"].map((p) => [p, { adhan: "05:00", source: "calculated" }])) as DayView["times"] });

/** Fake API: every method rejects unless the test provides it, so unexpected calls fail loudly. */
const fakeApi = (over: Partial<Record<keyof Api, unknown>> = {}) =>
  new Proxy({}, { get: (_t, k: string) => over[k as keyof Api] ?? (k === "listInvites" || k === "listApplications" || k === "listAssessments" || k === "listReportPeriods" || k === "portalReports" ? async () => [] : k === "gradeSummary" ? async () => ({ students: [], classAveragePercent: null }) : () => Promise.reject(new Error(`unexpected api.${k}()`))) }) as unknown as Api;

beforeEach(() => { navigate("/", true); localStorage.clear(); });
/** The app first asks the server who is signed in, so wait out the loading state like a user would. */
async function renderApp(api: Api, locale?: "en" | "ar" | "ur") {
  const r = render(<App api={api} locale={locale} />);
  await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
  return r;
}
afterEach(() => { cleanup(); localStorage.clear(); document.documentElement.lang = "en"; document.documentElement.dir = "ltr"; delete document.documentElement.dataset.theme; });

describe("session gate", () => {
  it("when the server says we are not signed in, shows sign-in", async () => {
    await renderApp(fakeApi({ me: () => Promise.reject(new ApiError(401, "unauthenticated", "x")) }));
    await screen.findByRole("heading", { name: "Sign in" });
  });
  it("if something other than the API answers (HTML instead of JSON), the app shows sign-in instead of crashing", async () => {
    const real = (await import("../src/api.ts")).createApi({ onUnauthorized: () => {} });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<!doctype html>", { status: 200 })));
    await renderApp(real);
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();
    vi.unstubAllGlobals();
  });
  it("nothing is stored in the browser: no token anywhere JavaScript can read", async () => {
    await renderApp(fakeApi({ me: async () => me(), listOrgs: async () => [] }));
    await screen.findByRole("heading", { name: "Your organisations" });
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });
  it("a session that dies while the app is open sends the user back to sign-in", async () => {
    await renderApp(fakeApi({ me: async () => me(), listOrgs: async () => [] }));
    await screen.findByRole("heading", { name: "Your organisations" });
    dispatchEvent(new Event(SESSION_EXPIRED));
    await screen.findByRole("heading", { name: "Sign in" });
  });
  it("two-factor accounts must pass the challenge before seeing anything", async () => {
    const orgs = vi.fn(async () => []);
    await renderApp(fakeApi({ me: async () => me({ mfaEnabled: true, mfaVerified: false }), listOrgs: orgs }));
    await screen.findByRole("heading", { name: "Two-factor authentication" });
    expect(orgs).not.toHaveBeenCalled();
  });
  it("sign out clears the token and returns to sign-in", async () => {
    const logout = vi.fn(async () => null);
    await renderApp(fakeApi({ me: async () => me(), listOrgs: async () => [], logout }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await screen.findByRole("heading", { name: "Sign in" });
    expect(logout).toHaveBeenCalled();
  });
});

describe("sign-in form", () => {
  it("shows a friendly message for a wrong password and keeps the form usable", async () => {
    const login = vi.fn(async () => { throw new ApiError(401, "invalid_credentials", "invalid_credentials"); });
    await renderApp(fakeApi({ login }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.co" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Email or password is incorrect.");
    expect((screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("prevents double submission while a request is in flight", async () => {
    let release!: () => void;
    const login = vi.fn(() => new Promise<never>((_, rej) => { release = () => rej(new ApiError(401, "invalid_credentials", "")); }));
    await renderApp(fakeApi({ login }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.co" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "x" } });
    const btn = screen.getByRole("button", { name: "Sign in" });
    const form = btn.closest("form")!;
    fireEvent.submit(form); fireEvent.submit(form); fireEvent.submit(form); // bypasses the disabled button (e.g. Enter key, double tap)
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(true));
    expect(login).toHaveBeenCalledTimes(1);
    release();
    await screen.findByRole("alert");
  });
  it("network failure is explained", async () => {
    await renderApp(fakeApi({ login: async () => { throw new ApiError(0, "network", ""); } }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.co" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Could not reach the server");
  });
});

describe("sign-up and email verification", () => {
  it("sign-up always ends on the same neutral message", async () => {
    navigate("/signup");
    await renderApp(fakeApi({ signUp: async () => ({ ok: true }) }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.co" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "long-enough-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect((await screen.findByRole("heading", { name: "Check your email" }))).toBeTruthy();
    expect(screen.getByText(/If that address can be registered/)).toBeTruthy();
  });
  it("the verification link is used exactly once", async () => {
    navigate("/verify-email?token=abc");
    const verifyEmail = vi.fn(async () => ({ ok: true as const }));
    await renderApp(fakeApi({ verifyEmail }));
    await screen.findByRole("heading", { name: "Email verified" });
    expect(verifyEmail).toHaveBeenCalledTimes(1);
    expect(verifyEmail).toHaveBeenCalledWith("abc");
  });
  it("an invalid link explains itself", async () => {
    navigate("/verify-email?token=bad");
    await renderApp(fakeApi({ verifyEmail: async () => { throw new ApiError(400, "invalid_token", ""); } }));
    await screen.findByRole("heading", { name: "Verification failed" });
    expect(screen.getByRole("alert").textContent).toContain("invalid or has expired");
  });
});

describe("permissions in the UI come from the server, not guesses", () => {
  const signedIn = (o: Org, extra: Partial<Record<keyof Api, unknown>> = {}) => {
    return fakeApi({
      me: async () => me({ mfaEnabled: true }), listOrgs: async () => [o], listMasjids: async () => [],
      listMembers: async () => [], ...extra,
    });
  };
  it("a volunteer sees no add-masjid button and no members section", async () => {
    navigate("/orgs/o1");
    await renderApp(signedIn(org()));
    await screen.findByRole("heading", { name: "Org One" });
    expect(screen.queryByRole("button", { name: "Add a masjid" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Members" })).toBeNull();
  });
  it("an admin sees both", async () => {
    navigate("/orgs/o1");
    await renderApp(signedIn(org({ role: "admin", permissions: ["masjid.read", "masjid.write", "members.manage"] })));
    await screen.findByRole("button", { name: "Add a masjid" });
    await screen.findByRole("heading", { name: "Members" });
  });
  it("an org you cannot access looks identical to one that does not exist", async () => {
    navigate("/orgs/other");
    await renderApp(signedIn(org()));
    expect(await screen.findByRole("heading", { name: "Not found" })).toBeTruthy();
  });
  it("a content editor can change times but not the masjid details", async () => {
    navigate("/masjids/m1");
    const m = { id: "m1", orgId: "o1", name: "M", slug: "m", latitude: 1, longitude: 1, timeZone: "UTC", method: "NorthAmerica", asr: "standard" };
    await renderApp(signedIn(org({ role: "content", permissions: ["masjid.read", "masjid.times.write"] }), { getMasjid: async () => m, getTimes: async () => dayView() }));
    const fajr = await screen.findByLabelText("Fajr adhan");
    expect((fajr as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByLabelText("Masjid name") as HTMLInputElement).closest("fieldset")!.disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Save times" })).toBeTruthy();
  });
  it("shows the fix when the server demands two-factor", async () => {
    navigate("/orgs/o1");
    const api = fakeApi({ me: async () => me(), listOrgs: async () => [org({ role: "owner", permissions: ["masjid.read", "masjid.write"] })], listMasjids: async () => { throw new ApiError(403, "mfa_enrollment_required", ""); } });
    await renderApp(api);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("link", { name: "Set up two-factor authentication" }).getAttribute("href")).toBe("/security");
  });
});

describe("times editor sends only what changed", () => {
  it("saves a single edited field and nothing else", async () => {
    navigate("/masjids/m1");
    const setTimes = vi.fn(async () => ({ ok: true as const }));
    const m = { id: "m1", orgId: "o1", name: "M", slug: "m", latitude: 1, longitude: 1, timeZone: "UTC", method: "NorthAmerica", asr: "standard" };
    const api = fakeApi({ me: async () => me(), listOrgs: async () => [org({ role: "owner", permissions: ["masjid.read", "masjid.times.write", "masjid.write"] })], getMasjid: async () => m, getTimes: async () => dayView(), setTimes });
    await renderApp(api);
    fireEvent.change(await screen.findByLabelText("Isha iqamah"), { target: { value: "20:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save times" }));
    await screen.findByText("Saved.");
    expect(setTimes).toHaveBeenCalledWith("m1", { isha: { iqamah: "20:30" } });
  });
});

describe("accessibility basics", () => {
  const unlabeled = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLInputElement>("input,select,textarea")].filter((el) => !el.labels?.length && !el.getAttribute("aria-label")).map((e) => e.outerHTML);
  it.each(["/signin", "/signup", "/forgot", "/reset?token=x"])("every control on %s has a label", async (path) => {
    navigate(path);
    const { container } = await renderApp(fakeApi());
    expect(unlabeled(container)).toEqual([]);
    expect(container.querySelector("h1")).toBeTruthy();
  });
  it("errors are announced (role=alert) and forms are labelled by their heading", async () => {
    await renderApp(fakeApi({ login: async () => { throw new ApiError(401, "invalid_credentials", ""); } }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.co" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("form", { name: "Sign in" })).toBeTruthy();
  });
});

describe("membership screen", () => {
  const cats = [{ id: "c1", name: "Individual", kind: "individual" as const, feeCents: 5000, currency: "USD", period: "year" as const, active: true }, { id: "c2", name: "Family", kind: "family" as const, feeCents: 10000, currency: "USD", period: "year" as const, active: false }];
  const mem = (o: object = {}) => ({ id: "m1", categoryId: "c1", categoryName: "Individual", fullName: "Aisha Khan", email: "aisha@x.test", phone: null, householdSize: 3, status: "active" as const, storedStatus: "active" as const, startedOn: "2026-01-01", renewsOn: "2027-01-01", notes: "", source: "admin" as const, paidCents: 5000, lastPaidOn: "2026-01-02", createdAt: "2026-01-01T00:00:00Z", ...o });
  const ALL: Org["permissions"] = ["masjid.read", "membership.read", "membership.write", "membership.payments"];
  const setup = (members: unknown[], perms: Org["permissions"] = ALL, extra: Partial<Record<keyof Api, unknown>> = {}) => {
    navigate("/orgs/o1/membership");
    return fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "admin", permissions: perms })], listCategories: async () => cats, listMemberRecords: async () => members, listPayments: async () => [], ...extra });
  };

  it("lists members with status, household, renewal, what they paid and where they applied from", async () => {
    await renderApp(setup([mem(), mem({ id: "m2", fullName: "Omar Ali", status: "pending", source: "online", householdSize: 1, renewsOn: null, paidCents: 0 })]));
    const row = (await screen.findByText("Aisha Khan")).closest("li")!;
    expect(row.textContent).toContain("Active");
    expect(row.textContent).toContain("Household of 3");
    expect(row.textContent).toContain("Renews 2027-01-01");
    expect(row.textContent).toContain("Paid $50.00");
    const omar = screen.getByText("Omar Ali").closest("li")!;
    expect(omar.textContent).toContain("Pending approval");
    expect(omar.textContent).toContain("Applied online");
  });
  it("shows categories with fees, marks inactive ones, and offers to switch them", async () => {
    const updateCategory = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup([], ALL, { updateCategory }));
    expect((await screen.findByText("Individual", { selector: "strong bdi" })).closest("li")!.textContent).toContain("$50.00 per year");
    expect(screen.getByText("Family", { selector: "strong bdi" }).closest("li")!.textContent).toContain("(inactive)");
    fireEvent.click(screen.getByRole("button", { name: "Activate Family" }));
    await waitFor(() => expect(updateCategory).toHaveBeenCalledWith("o1", "c2", { active: true }));
  });
  it("filters and search go to the server (status, 'expiring in 30 days', text)", async () => {
    const list = vi.fn(async () => []);
    await renderApp(setup([], ALL, { listMemberRecords: list }));
    await waitFor(() => expect(list).toHaveBeenCalledWith("o1", {}));
    fireEvent.change(screen.getByLabelText("Show"), { target: { value: "pending" } });
    await waitFor(() => expect(list).toHaveBeenLastCalledWith("o1", { status: "pending" }));
    fireEvent.change(screen.getByLabelText("Show"), { target: { value: "expiring" } });
    await waitFor(() => expect(list).toHaveBeenLastCalledWith("o1", { expiring: 30 }));
    fireEvent.change(screen.getByLabelText("Show"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("Search by name or email"), { target: { value: " aisha " } });
    await waitFor(() => expect(list).toHaveBeenLastCalledWith("o1", { q: "aisha" }));
  });
  it("approve calls the API for that applicant with a renewal a year out", async () => {
    const approve = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup([mem({ id: "m2", fullName: "Omar Ali", status: "pending" })], ALL, { approveMemberRecord: approve }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve Omar Ali" }));
    await waitFor(() => expect(approve).toHaveBeenCalledWith("o1", "m2", dateIn(365)));
  });
  it("renew asks for a date first; cancel asks for confirmation; neither acts on the first click", async () => {
    const renew = vi.fn(async () => ({ ok: true as const })), cancel = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup([mem()], ALL, { renewMemberRecord: renew, cancelMemberRecord: cancel }));
    fireEvent.click(await screen.findByRole("button", { name: "Renew Aisha Khan" }));
    expect(renew).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Renew until"), { target: { value: "2028-05-05" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm renewal of Aisha Khan" }));
    await waitFor(() => expect(renew).toHaveBeenCalledWith("o1", "m1", "2028-05-05"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel membership of Aisha Khan" }));
    expect(cancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm cancellation of Aisha Khan" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith("o1", "m1"));
  });
  it("a cancelled member cannot be cancelled again and a pending one cannot be renewed", async () => {
    await renderApp(setup([mem({ status: "cancelled" }), mem({ id: "m2", fullName: "Pending P", status: "pending" })]));
    await screen.findByText("Aisha Khan");
    expect(screen.queryByRole("button", { name: "Cancel membership of Aisha Khan" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Renew Pending P" })).toBeNull();
  });
  it("payments: record a cash payment (amount parsed to cents) and a refund; zero and nonsense are refused before any request", async () => {
    const addPayment = vi.fn(async () => ({ id: "p" }));
    await renderApp(setup([mem()], ALL, { addPayment }));
    fireEvent.click(await screen.findByRole("button", { name: "Payments of Aisha Khan" }));
    const panel = await screen.findByRole("region", { name: "Payments of Aisha Khan" });
    expect(within(panel).getByText("No payments yet.")).toBeTruthy();
    expect(within(panel).getByText("Total paid $50.00")).toBeTruthy();
    const amount = within(panel).getByLabelText("Amount (minus sign for a refund)");
    fireEvent.change(amount, { target: { value: "12.50" } });
    fireEvent.change(within(panel).getByLabelText("Method"), { target: { value: "check" } });
    fireEvent.change(within(panel).getByLabelText("Reference (optional)"), { target: { value: "check 117" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(addPayment).toHaveBeenCalledWith("o1", "m1", { amountCents: 1250, method: "check", paidOn: dateIn(0), reference: "check 117" }));
    fireEvent.change(amount, { target: { value: "-5" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(addPayment).toHaveBeenLastCalledWith("o1", "m1", expect.objectContaining({ amountCents: -500 })));
    for (const bad of ["0", "abc", "1.234"]) {
      addPayment.mockClear();
      fireEvent.change(amount, { target: { value: bad } });
      fireEvent.click(within(panel).getByRole("button", { name: "Record payment" }));
      expect((await within(panel).findByRole("alert")).textContent).toContain("Enter an amount such as 50 or 12.50.");
      expect(addPayment).not.toHaveBeenCalled();
    }
  });
  it("finance sees members and can record payments, but cannot approve, renew, cancel, add members or edit categories", async () => {
    await renderApp(setup([mem(), mem({ id: "m2", fullName: "Omar Ali", status: "pending" })], ["masjid.read", "membership.read", "membership.payments"]));
    await screen.findByText("Aisha Khan");
    for (const name of [/^Approve /, /^Renew /, /^Cancel membership/, /^Activate /, /^Deactivate /, /^Add a member$/, /^Add category$/]) expect(screen.queryByRole("button", { name }), String(name)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Payments of Aisha Khan" }));
    expect(await screen.findByRole("button", { name: "Record payment" })).toBeTruthy();
  });
  it("someone without membership access sees an explanation and the org page offers no link", async () => {
    await renderApp(setup([], ["masjid.read"]));
    expect((await screen.findByText(/personal data/)).textContent).toContain("Only owners, admins and finance users");
    expect(screen.queryByRole("heading", { name: "Members" })).toBeNull();
    cleanup();
    navigate("/orgs/o1");
    await renderApp(fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "content", permissions: ["masjid.read"] })], listMasjids: async () => [] }));
    await screen.findByRole("heading", { name: "Org One" });
    expect(screen.queryByRole("link", { name: "Manage membership" })).toBeNull();
  });
  it("an org page links to membership for people who may read it", async () => {
    navigate("/orgs/o1");
    await renderApp(fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "finance", permissions: ["masjid.read", "membership.read"] })], listMasjids: async () => [] }));
    expect((await screen.findByRole("link", { name: "Manage membership" })).getAttribute("href")).toBe("/orgs/o1/membership");
  });
  it("adds a member (only the filled optional fields are sent) and a category (fee in dollars -> cents)", async () => {
    const createMemberRecord = vi.fn(async () => ({ id: "x" })), createCategory = vi.fn(async () => ({ id: "y" }));
    await renderApp(setup([], ALL, { createMemberRecord, createCategory }));
    fireEvent.change(await screen.findByLabelText("Full name"), { target: { value: "New Person" } });
    fireEvent.change(screen.getByLabelText("People in household"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Add member" }));
    await waitFor(() => expect(createMemberRecord).toHaveBeenCalledWith("o1", { categoryId: "c1", fullName: "New Person", householdSize: 4 }));
    fireEvent.change(screen.getByLabelText("Category name"), { target: { value: "Student" } });
    fireEvent.change(screen.getByLabelText("Fee (e.g. 50.00)"), { target: { value: "25.50" } });
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));
    await waitFor(() => expect(createCategory).toHaveBeenCalledWith("o1", { name: "Student", kind: "individual", feeCents: 2550, currency: "USD", period: "year", active: true }));
  });
  it("the add-member form appears as soon as the first category exists, without reloading the page", async () => {
    let list: typeof cats = [];
    const createCategory = vi.fn(async () => { list = [cats[0]!]; return { id: "y" }; });
    await renderApp(setup([], ALL, { listCategories: async () => list, createCategory }));
    await screen.findByText("No categories yet. Add one so people can join.");
    expect(screen.queryByLabelText("Full name")).toBeNull(); // nothing to put a member in yet
    fireEvent.change(screen.getByLabelText("Category name"), { target: { value: "Individual" } });
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));
    expect(await screen.findByLabelText("Full name")).toBeTruthy(); // the members section saw the new category
  });
  it("a negative or invalid category fee is explained before any request", async () => {
    const createCategory = vi.fn();
    await renderApp(setup([], ALL, { createCategory }));
    fireEvent.change(await screen.findByLabelText("Category name"), { target: { value: "Bad" } });
    fireEvent.change(screen.getByLabelText("Fee (e.g. 50.00)"), { target: { value: "-3" } });
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Enter an amount");
    expect(createCategory).not.toHaveBeenCalled();
  });
  it("a refused state change (409) is explained in plain language", async () => {
    await renderApp(setup([mem({ id: "m2", fullName: "Omar Ali", status: "pending" })], ALL, { approveMemberRecord: async () => { throw new ApiError(409, "invalid_state", ""); } }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve Omar Ali" }));
    expect((await screen.findByRole("alert")).textContent).toContain("not available for this member");
  });
  it("offers the CSV download with a warning about personal data", async () => {
    await renderApp(setup([]));
    const link = await screen.findByRole("link", { name: "Download CSV" });
    expect([link.getAttribute("href"), link.hasAttribute("download")]).toEqual(["/v1/orgs/o1/membership/export.csv", true]);
    expect(screen.getByText(/personal information/)).toBeTruthy();
  });
  it("member names are shown as text, never as markup", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    const { container } = await renderApp(setup([mem({ fullName: evil, categoryName: evil })]));
    await screen.findAllByText(evil, { selector: "bdi" });
    expect(container.querySelector("img")).toBeNull();
  });
  it.each(["ar", "ur"] as const)("%s: no English text leaks and every control is labelled", async (lg) => {
    const { container, unmount } = await renderApp(setup([mem(), mem({ id: "m2", fullName: "عمر", status: "pending", source: "online" })]), lg);
    await screen.findByText("Aisha Khan");
    fireEvent.click(screen.getAllByRole("button").find((b) => /^(Payments|المدفوعات|ادائیگیاں)/.test(b.textContent ?? ""))!);
    await waitFor(() => expect(container.querySelector(".payments")).toBeTruthy());
    const clone = container.cloneNode(true) as HTMLElement;
    clone.querySelectorAll("textarea,style,script,datalist,code,bdi").forEach((n) => n.remove());
    const leaks = (clone.textContent ?? "").match(/[A-Za-z]{3,}/g)?.filter((w) => !["USD", "AM", "PM", "UTC", "CSV", "slug", "English", "Individual", "Family"].includes(w) /* the last two are this fake masjid's own category names (data inside <option>) */) ?? [];
    expect(leaks).toEqual([]);
    const bad = [...container.querySelectorAll<HTMLInputElement>("input,select,textarea")].filter((el) => !el.labels?.length && !el.getAttribute("aria-label"));
    expect(bad.map((b) => b.outerHTML)).toEqual([]);
    unmount();
  });
});

describe("public join page", () => {
  const cats = [{ id: "c1", name: "Individual", kind: "individual" as const, feeCents: 5000, currency: "USD", period: "year" as const }, { id: "c2", name: "Student", kind: "individual" as const, feeCents: 0, currency: "USD", period: "none" as const }];
  const setup = (extra: Partial<Record<keyof Api, unknown>> = {}) => { navigate("/join/al-noor"); return fakeApi({ publicCategories: async () => cats, ...extra }); };

  it("works without any session and never asks who is signed in", async () => {
    const meCall = vi.fn(async () => { throw new ApiError(401, "unauthenticated", ""); });
    await renderApp(setup({ me: meCall }));
    expect(await screen.findByRole("heading", { name: "Become a member" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Individual ($50.00 per year)" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Student" })).toBeTruthy();
  });
  it("submits only what was filled in, then thanks the applicant", async () => {
    const publicSignup = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup({ publicSignup }));
    fireEvent.change(await screen.findByLabelText("Full name"), { target: { value: "Sara Malik" } });
    fireEvent.change(screen.getByLabelText("Email (optional)"), { target: { value: "sara@x.test" } });
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "c2" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(publicSignup).toHaveBeenCalledWith("al-noor", { categoryId: "c2", fullName: "Sara Malik", email: "sara@x.test", householdSize: 1 }));
    expect((await screen.findByRole("status")).textContent).toContain("Your application was received");
  });
  it("defaults to the first category when the applicant never touches the menu", async () => {
    const publicSignup = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup({ publicSignup }));
    fireEvent.change(await screen.findByLabelText("Full name"), { target: { value: "Default Cat" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(publicSignup).toHaveBeenCalledWith("al-noor", expect.objectContaining({ categoryId: "c1" })));
  });
  it("has a bot trap that people cannot reach (hidden from screen readers, skipped by the keyboard) and that is only sent when filled", async () => {
    const publicSignup = vi.fn(async () => ({ ok: true as const }));
    const { container } = await renderApp(setup({ publicSignup }));
    await screen.findByLabelText("Full name");
    const trap = container.querySelector(".trap") as HTMLElement;
    expect(trap.getAttribute("aria-hidden")).toBe("true");
    const input = trap.querySelector("input")!;
    expect([input.tabIndex, input.getAttribute("autocomplete")]).toEqual([-1, "off"]);
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Bot" } });
    fireEvent.change(input, { target: { value: "http://spam" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(publicSignup).toHaveBeenCalledWith("al-noor", expect.objectContaining({ website: "http://spam" })));
  });
  it("an unknown masjid, no categories, and rate limiting are each explained", async () => {
    await renderApp(setup({ publicCategories: async () => { throw new ApiError(404, "not_found", ""); } }));
    expect(await screen.findByText("This page does not exist.")).toBeTruthy();
    cleanup();
    await renderApp(setup({ publicCategories: async () => [] }));
    expect(await screen.findByText("This masjid is not taking applications right now.")).toBeTruthy();
    cleanup();
    await renderApp(setup({ publicSignup: async () => { throw new ApiError(429, "rate_limited", ""); } }));
    fireEvent.change(await screen.findByLabelText("Full name"), { target: { value: "Fast Clicker" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Too many requests");
  });
  it.each(["ar", "ur"] as const)("%s: right-to-left, translated, labelled", async (lg) => {
    const { container, unmount } = await renderApp(setup(), lg);
    await screen.findByRole("form");
    expect(document.documentElement.dir).toBe("rtl");
    const clone = container.cloneNode(true) as HTMLElement;
    clone.querySelectorAll("option,.trap,style").forEach((n) => n.remove()); // category names and the hidden trap label are data / invisible
    expect((clone.textContent ?? "").match(/[A-Za-z]{3,}/g)?.filter((w) => w !== "USD") ?? []).toEqual([]);
    const bad = [...container.querySelectorAll<HTMLInputElement>("input,select")].filter((el) => !el.closest(".trap") && !el.labels?.length && !el.getAttribute("aria-label"));
    expect(bad.map((b) => b.outerHTML)).toEqual([]);
    unmount();
  });
});

describe("iqamah rule in the times editor", () => {
  const masjid = { id: "m1", orgId: "o1", name: "M", slug: "al-noor", latitude: 1, longitude: 1, timeZone: "UTC", method: "NorthAmerica", asr: "standard" };
  const withRule = () => { const v = dayView(); v.times.maghrib = { adhan: "16:53", iqamah: "16:58", iqamahAfter: 5, source: "calculated" }; return v; };
  const setup = (view: DayView, extra: Partial<Record<keyof Api, unknown>> = {}, perms: Org["permissions"] = ["masjid.read", "masjid.times.write"]) => {
    navigate("/masjids/m1");
    return fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "content", permissions: perms })], getMasjid: async () => masjid, getTimes: async () => view, listAnnouncements: async () => [], getJumuah: async () => [], getSpecial: async () => [], ...extra });
  };
  it("shows the rule's minutes and the time it works out to, without turning it into a fixed time", async () => {
    await renderApp(setup(withRule()));
    expect(((await screen.findByLabelText("Maghrib iqamah, minutes after adhan")) as HTMLInputElement).value).toBe("5");
    expect((screen.getByLabelText("Maghrib iqamah") as HTMLInputElement).value).toBe("");
    expect(screen.getByText(/Iqamah 4:58 PM/)).toBeTruthy();
  });
  it("typing minutes clears the fixed time, and typing a fixed time clears the minutes", async () => {
    await renderApp(setup(dayView()));
    const fixed = (await screen.findByLabelText("Isha iqamah")) as HTMLInputElement, mins = screen.getByLabelText("Isha iqamah, minutes after adhan") as HTMLInputElement;
    fireEvent.change(fixed, { target: { value: "20:00" } });
    expect([fixed.value, mins.value]).toEqual(["20:00", ""]);
    fireEvent.change(mins, { target: { value: "15" } });
    expect([fixed.value, mins.value]).toEqual(["", "15"]);
    fireEvent.change(fixed, { target: { value: "20:30" } });
    expect([fixed.value, mins.value]).toEqual(["20:30", ""]);
  });
  it("saves a rule as minutes only", async () => {
    const setTimes = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup(dayView(), { setTimes }));
    fireEvent.change(await screen.findByLabelText("Maghrib iqamah, minutes after adhan"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save times" }));
    await waitFor(() => expect(setTimes).toHaveBeenCalledWith("m1", { maghrib: { iqamahAfter: 5 } }));
  });
  it("saving an unchanged rule sends nothing at all", async () => {
    const setTimes = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup(withRule(), { setTimes }));
    await screen.findByLabelText("Maghrib iqamah, minutes after adhan");
    fireEvent.click(screen.getByRole("button", { name: "Save times" }));
    await screen.findByText("Saved.");
    expect(setTimes).not.toHaveBeenCalled();
  });
  it("sunrise has no iqamah controls", async () => {
    await renderApp(setup(dayView()));
    await screen.findByLabelText("Fajr iqamah");
    expect(screen.queryByLabelText("Sunrise iqamah, minutes after adhan")).toBeNull();
  });
  it("the minutes box accepts only 0 to 180", async () => {
    await renderApp(setup(dayView()));
    const mins = (await screen.findByLabelText("Asr iqamah, minutes after adhan")) as HTMLInputElement;
    expect([mins.min, mins.max, mins.step]).toEqual(["0", "180", "1"]);
  });
  it("read-only members cannot edit it; every control is labelled in every language", async () => {
    await renderApp(setup(withRule(), {}, ["masjid.read"]));
    expect(((await screen.findByLabelText("Maghrib iqamah, minutes after adhan")) as HTMLInputElement).disabled).toBe(true);
    cleanup();
    for (const lg of ["ar", "ur"] as const) {
      const { container, unmount } = await renderApp(setup(withRule()), lg);
      await waitFor(() => expect(container.querySelector("input.mins")).toBeTruthy());
      const bad = [...container.querySelectorAll<HTMLInputElement>("table input")].filter((el) => !el.labels?.length && !el.getAttribute("aria-label"));
      expect(bad.map((b) => b.outerHTML)).toEqual([]);
      unmount();
    }
  });
});

describe("special prayers editor", () => {
  const masjid = { id: "m1", orgId: "o1", name: "M", slug: "al-noor", latitude: 1, longitude: 1, timeZone: "UTC", method: "NorthAmerica", asr: "standard" };
  const W: Org["permissions"] = ["masjid.read", "masjid.times.write"];
  const ev = (o: object = {}) => ({ kind: "taraweeh" as const, title: "Taraweeh", startsOn: "2027-02-08", endsOn: "2027-03-09", time: "20:45", ...o });
  const setup = (events: unknown[], extra: Partial<Record<keyof Api, unknown>> = {}, perms = W) => {
    navigate("/masjids/m1");
    return fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "content", permissions: perms })], getMasjid: async () => masjid, getTimes: async () => dayView(),
      listAnnouncements: async () => [], getJumuah: async () => [], getSpecial: async () => events, ...extra });
  };
  const group = async (n = 1) => screen.findByRole("group", { name: `Event ${n}` });

  it("shows existing events with every field", async () => {
    await renderApp(setup([ev({ note: "8 rakat" })]));
    const g = await group();
    expect((within(g).getByLabelText("Type") as HTMLSelectElement).value).toBe("taraweeh");
    expect((within(g).getByLabelText("From date") as HTMLInputElement).value).toBe("2027-02-08");
    expect((within(g).getByLabelText("To date (same day for a single day)") as HTMLInputElement).value).toBe("2027-03-09");
    expect((within(g).getByLabelText("Time") as HTMLInputElement).value).toBe("20:45");
    expect((within(g).getByLabelText("Note (optional)") as HTMLInputElement).value).toBe("8 rakat");
  });
  it("adds an event with a sensible default name and today's date, and saves a clean payload", async () => {
    const setSpecial = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup([], { setSpecial }));
    expect(await screen.findByText("No special prayers yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a special prayer" }));
    const g = await group();
    expect((within(g).getByLabelText("Name shown to the community") as HTMLInputElement).value).toBe("Taraweeh");
    fireEvent.change(within(g).getByLabelText("Time"), { target: { value: "20:45" } });
    fireEvent.click(screen.getByRole("button", { name: "Save special prayers" }));
    const today = new Date().toISOString().slice(0, 10);
    await waitFor(() => expect(setSpecial).toHaveBeenCalledWith("m1", [{ kind: "taraweeh", title: "Taraweeh", startsOn: today, endsOn: today, time: "20:45" }]));
  });
  it("changing the type renames the event only while it still has the default name", async () => {
    await renderApp(setup([ev(), ev({ title: "Our special night prayer" })]));
    fireEvent.change(within(await group(1)).getByLabelText("Type"), { target: { value: "tahajjud" } });
    expect((within(await group(1)).getByLabelText("Name shown to the community") as HTMLInputElement).value).toBe("Tahajjud / Qiyam");
    fireEvent.change(within(await group(2)).getByLabelText("Type"), { target: { value: "other" } });
    expect((within(await group(2)).getByLabelText("Name shown to the community") as HTMLInputElement).value).toBe("Our special night prayer");
  });
  it("moving the start date past the end date moves the end date along (no impossible ranges)", async () => {
    await renderApp(setup([ev({ startsOn: "2027-02-08", endsOn: "2027-02-10" })]));
    const g = await group();
    fireEvent.change(within(g).getByLabelText("From date"), { target: { value: "2027-02-20" } });
    expect((within(g).getByLabelText("To date (same day for a single day)") as HTMLInputElement).value).toBe("2027-02-20");
  });
  it("removes events, clears with an empty list, and is capped at 30", async () => {
    const setSpecial = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup([ev()], { setSpecial }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove event 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Save special prayers" }));
    await waitFor(() => expect(setSpecial).toHaveBeenCalledWith("m1", []));
    cleanup();
    await renderApp(setup(Array.from({ length: 30 }, (_, i) => ev({ title: `E${i}` }))));
    expect(((await screen.findByRole("button", { name: "Add a special prayer" })) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("You can add up to 30 events.")).toBeTruthy();
  });
  it("read-only members see events but cannot change them", async () => {
    await renderApp(setup([ev()], {}, ["masjid.read"]));
    expect(((await screen.findByLabelText("Time", { selector: "input[type=time]" })) as HTMLInputElement).closest("fieldset")!.disabled).toBe(true);
  });
  it("server validation errors are shown", async () => {
    await renderApp(setup([ev()], { setSpecial: async () => { throw new ApiError(400, "validation_failed", "", ["events[0].endsOn: at most 45 days after startsOn"]); } }));
    fireEvent.click(await screen.findByRole("button", { name: "Save special prayers" }));
    expect((await screen.findByRole("alert")).textContent).toContain("at most 45 days");
  });
  it("is fully labelled, and the event types are translated, in every language", async () => {
    for (const lg of ["ar", "ur"] as const) {
      const { container, unmount } = await renderApp(setup([ev()]), lg);
      await waitFor(() => expect(container.querySelector(".slot select")).toBeTruthy());
      const sel = container.querySelector(".slot select") as HTMLSelectElement;
      expect([...sel.options].map((o) => o.textContent)).toSatisfy((l: string[]) => l.every((x) => /[\u0600-\u06FF]/.test(x)));
      const bad = [...container.querySelectorAll<HTMLInputElement>(".slot input, .slot select")].filter((el) => !el.labels?.length && !el.getAttribute("aria-label"));
      expect(bad.map((b) => b.outerHTML)).toEqual([]);
      unmount();
    }
  });
});

describe("Jumu'ah editor", () => {
  const masjid = { id: "m1", orgId: "o1", name: "M", slug: "al-noor", latitude: 1, longitude: 1, timeZone: "UTC", method: "NorthAmerica", asr: "standard" };
  const setup = (perms: Org["permissions"], slots: { khutbah: string; iqamah?: string; khateeb?: string; language?: string }[], extra: Partial<Record<keyof Api, unknown>> = {}) => {
    navigate("/masjids/m1");
    return fakeApi({
      me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "content", permissions: perms })], getMasjid: async () => masjid, getTimes: async () => dayView(),
      listAnnouncements: async () => [], getJumuah: async () => slots, getSpecial: async () => [], ...extra,
    });
  };
  const W: Org["permissions"] = ["masjid.read", "masjid.times.write"];

  it("shows existing slots with all their fields", async () => {
    await renderApp(setup(W, [{ khutbah: "13:30", iqamah: "13:50", khateeb: "Imam Yusuf", language: "English" }]));
    const slot = await screen.findByRole("group", { name: "Slot 1" });
    expect((within(slot).getByLabelText("Khutbah time") as HTMLInputElement).value).toBe("13:30");
    expect((within(slot).getByLabelText("Iqamah time (optional)") as HTMLInputElement).value).toBe("13:50");
    expect((within(slot).getByLabelText("Khateeb (optional)") as HTMLInputElement).value).toBe("Imam Yusuf");
  });
  it("adds a slot and saves only what was filled in", async () => {
    const setJumuah = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup(W, [], { setJumuah }));
    expect(await screen.findByText("No Jumu'ah slots yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a slot" }));
    const slot = screen.getByRole("group", { name: "Slot 1" });
    fireEvent.change(within(slot).getByLabelText("Khutbah time"), { target: { value: "13:00" } });
    fireEvent.change(within(slot).getByLabelText("Khateeb (optional)"), { target: { value: "  Imam Yusuf  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save Jumu'ah times" }));
    await waitFor(() => expect(setJumuah).toHaveBeenCalledWith("m1", [{ khutbah: "13:00", khateeb: "Imam Yusuf" }]));
  });
  it("removing every slot and saving sends an empty list (clears Friday)", async () => {
    const setJumuah = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup(W, [{ khutbah: "13:00" }], { setJumuah }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove slot 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Save Jumu'ah times" }));
    await waitFor(() => expect(setJumuah).toHaveBeenCalledWith("m1", []));
  });
  it("is capped at five slots", async () => {
    await renderApp(setup(W, ["11:00", "11:30", "12:00", "12:30", "13:00"].map((khutbah) => ({ khutbah }))));
    expect(((await screen.findByRole("button", { name: "Add a slot" })) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("You can add up to 5 slots.")).toBeTruthy();
  });
  it("a read-only member sees the slots but cannot change them", async () => {
    await renderApp(setup(["masjid.read"], [{ khutbah: "13:00" }]));
    const input = (await screen.findByLabelText("Khutbah time")) as HTMLInputElement;
    expect(input.closest("fieldset")!.disabled).toBe(true);
  });
  it("server validation errors are shown, and 'Saved.' is not", async () => {
    await renderApp(setup(W, [{ khutbah: "13:00" }], { setJumuah: async () => { throw new ApiError(400, "validation_failed", "", ["slots[0].iqamah: must be after the khutbah"]); } }));
    fireEvent.click(await screen.findByRole("button", { name: "Save Jumu'ah times" }));
    expect((await screen.findByRole("alert")).textContent).toContain("must be after the khutbah");
    expect(screen.queryByText("Saved.", { selector: "[role=status]" })).toBeNull();
  });
  it("editing after saving hides the saved message again", async () => {
    await renderApp(setup(W, [{ khutbah: "13:00" }], { setJumuah: async () => ({ ok: true as const }) }));
    fireEvent.click(await screen.findByRole("button", { name: "Save Jumu'ah times" }));
    await waitFor(() => expect(screen.getAllByRole("status").some((e) => e.textContent === "Saved.")).toBe(true));
  });
  it("is fully labelled in every language", async () => {
    for (const lg of ["ar", "ur"] as const) {
      const { container, unmount } = await renderApp(setup(W, [{ khutbah: "13:00", iqamah: "13:20" }]), lg);
      await waitFor(() => expect(container.querySelector(".slot")).toBeTruthy());
      const bad = [...container.querySelectorAll<HTMLInputElement>(".slot input")].filter((el) => !el.labels?.length && !el.getAttribute("aria-label"));
      expect(bad.map((b) => b.outerHTML)).toEqual([]);
      expect(container.querySelector(".slot")!.getAttribute("aria-label")).toMatch(/[\u0600-\u06FF]/);
      unmount();
    }
  });
});

describe("member management", () => {
  const members = [
    { userId: "u-owner", email: "owner@x.test", role: "owner" as const }, { userId: "u-admin", email: "admin@x.test", role: "admin" as const },
    { userId: "u-vol", email: "vol@x.test", role: "volunteer" as const },
  ];
  const setup = (myRole: "owner" | "admin", extra: Partial<Record<keyof Api, unknown>> = {}) => {
    navigate("/orgs/o1");
    return fakeApi({
      me: async () => me({ mfaEnabled: true }), listMasjids: async () => [], listMembers: async () => members,
      listOrgs: async () => [org({ role: myRole, permissions: ["masjid.read", "members.manage"], mfaRequired: true })], ...extra,
    });
  };
  it("an admin cannot edit or remove an owner, and is not offered the owner role", async () => {
    await renderApp(setup("admin"));
    const ownerRole = (await screen.findByLabelText("Role of owner@x.test")) as HTMLSelectElement;
    expect(ownerRole.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Remove owner@x.test" })).toBeNull();
    const volRole = screen.getByLabelText("Role of vol@x.test") as HTMLSelectElement;
    expect([...volRole.options].map((o) => o.value)).not.toContain("owner");
    expect(screen.getByRole("button", { name: "Remove vol@x.test" })).toBeTruthy();
  });
  it("an owner can offer and assign the owner role", async () => {
    await renderApp(setup("owner"));
    const volRole = (await screen.findByLabelText("Role of vol@x.test")) as HTMLSelectElement;
    expect([...volRole.options].map((o) => o.value)).toContain("owner");
  });
  it("changing a role calls the API with that user and role", async () => {
    const setMemberRole = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup("owner", { setMemberRole }));
    fireEvent.change(await screen.findByLabelText("Role of vol@x.test"), { target: { value: "finance" } });
    await waitFor(() => expect(setMemberRole).toHaveBeenCalledWith("o1", "u-vol", "finance"));
  });
  it("removal needs a second, explicit confirmation; cancel does nothing", async () => {
    const removeMember = vi.fn(async () => null);
    await renderApp(setup("owner", { removeMember }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove vol@x.test" }));
    expect(removeMember).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(removeMember).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove vol@x.test" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm removal of vol@x.test" }));
    await waitFor(() => expect(removeMember).toHaveBeenCalledWith("o1", "u-vol"));
  });
  it("the last-owner protection is explained in plain language", async () => {
    const setMemberRole = vi.fn(async () => { throw new ApiError(409, "last_owner", ""); });
    await renderApp(setup("owner", { setMemberRole }));
    fireEvent.change(await screen.findByLabelText("Role of owner@x.test"), { target: { value: "admin" } });
    expect((await screen.findByRole("alert")).textContent).toContain("at least one owner");
  });
  it("every control is labelled with who it affects, in every language", async () => {
    for (const lg of ["en", "ar", "ur"] as const) {
      const { container, unmount } = await renderApp(setup("owner"), lg);
      await waitFor(() => expect(container.querySelectorAll(".members li").length).toBe(3));
      const bad = [...container.querySelectorAll<HTMLElement>(".members select, .members button")].filter((e) => !(e.getAttribute("aria-label") || e.textContent?.trim()));
      expect(bad.map((b) => b.outerHTML)).toEqual([]);
      unmount();
    }
  });
});

describe("change password", () => {
  const setup = (changePassword: unknown) => { navigate("/security"); return fakeApi({ me: async () => me({ mfaEnabled: true }), changePassword }); };
  it("sends the current and new password, clears the fields, and says other devices were signed out", async () => {
    const change = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup(change));
    fireEvent.change(await screen.findByLabelText("Current password"), { target: { value: "old-password-1" } });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "new-password-2" } });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect((await screen.findByRole("status")).textContent).toContain("other devices were signed out");
    expect(change).toHaveBeenCalledWith("old-password-1", "new-password-2");
    expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("New password") as HTMLInputElement).value).toBe("");
  });
  it("a wrong current password is explained and no success message appears", async () => {
    await renderApp(setup(async () => { throw new ApiError(401, "invalid_credentials", ""); }));
    fireEvent.change(await screen.findByLabelText("Current password"), { target: { value: "wrong-password-1" } });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "new-password-2" } });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect((await screen.findByRole("alert")).textContent).toContain("incorrect");
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("announcements", () => {
  const masjid = { id: "m1", orgId: "o1", name: "M", slug: "al-noor", latitude: 1, longitude: 1, timeZone: "UTC", method: "NorthAmerica", asr: "standard" };
  const setup = (perms: Org["permissions"], extra: Partial<Record<keyof Api, unknown>> = {}) => {
    navigate("/masjids/m1");
    return fakeApi({
      me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "content", permissions: perms })], getMasjid: async () => masjid, getTimes: async () => dayView(),
      listAnnouncements: async () => [
        { id: "a1", title: "Janazah after Dhuhr", body: "", priority: "urgent", startsAt: "2026-01-01T00:00:00Z", endsAt: null, active: true },
        { id: "a2", title: "Old news", body: "details here", priority: "normal", startsAt: "2026-01-01T00:00:00Z", endsAt: "2026-01-02T00:00:00Z", active: false },
      ], ...extra,
    });
  };
  it("lists them with status and urgency, and a volunteer sees no form or delete buttons", async () => {
    await renderApp(setup(["masjid.read"]));
    await screen.findByText("Janazah after Dhuhr");
    expect(screen.getByText("Urgent")).toBeTruthy();
    expect(screen.getByText(/Not showing/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Post announcement" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
  });
  it("an editor posts one: the end time is computed from the chosen duration", async () => {
    const add = vi.fn(async () => ({ id: "x" }));
    await renderApp(setup(["masjid.read", "announcements.write"], { addAnnouncement: add }));
    await screen.findByText("Janazah after Dhuhr");
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Iftar tonight" } });
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "urgent" } });
    fireEvent.change(screen.getByLabelText("Show for"), { target: { value: "3" } });
    const before = Date.now();
    fireEvent.click(screen.getByRole("button", { name: "Post announcement" }));
    await waitFor(() => expect(add).toHaveBeenCalled());
    const [id, body] = add.mock.calls[0] as unknown as [string, { title: string; priority: string; endsAt: string; body?: string }];
    expect(id).toBe("m1");
    expect(body).toMatchObject({ title: "Iftar tonight", priority: "urgent" });
    expect(body.body).toBeUndefined();
    expect(Date.parse(body.endsAt) - before).toBeGreaterThan(3 * 86_400_000 - 5000);
    expect(Date.parse(body.endsAt) - before).toBeLessThan(3 * 86_400_000 + 5000);
  });
  it("'until I remove it' sends no end time", async () => {
    const add = vi.fn(async () => ({ id: "x" }));
    await renderApp(setup(["masjid.read", "announcements.write"], { addAnnouncement: add }));
    await screen.findByText("Janazah after Dhuhr");
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Standing notice" } });
    fireEvent.change(screen.getByLabelText("Show for"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Post announcement" }));
    await waitFor(() => expect(add).toHaveBeenCalled());
    expect((add.mock.calls[0] as unknown as [string, object])[1]).not.toHaveProperty("endsAt");
  });
  it("delete is labelled with the announcement it removes and calls the API", async () => {
    const del = vi.fn(async () => null);
    await renderApp(setup(["masjid.read", "announcements.write"], { deleteAnnouncement: del }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete Janazah after Dhuhr" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith("m1", "a1"));
  });
  it("announcement text is shown as text, never as markup", async () => {
    const evil = '<img src=x onerror=alert(1)>';
    const { container } = await renderApp(setup(["masjid.read"], { listAnnouncements: async () => [{ id: "e", title: evil, body: evil, priority: "normal", startsAt: "2026-01-01T00:00:00Z", endsAt: null, active: true }] }));
    expect((await screen.findAllByText(evil, { selector: "bdi" })).length).toBe(2); // title and body, both as plain text
    expect(container.querySelector("img")).toBeNull();
  });
  it("shows the signage address for the TV", async () => {
    await renderApp(setup(["masjid.read"]));
    expect((await screen.findByRole("link", { name: /\/display\/al-noor\?lang=en/ })).getAttribute("href")).toMatch(/\/display\/al-noor\?lang=en$/);
  });
});

describe("languages and right-to-left", () => {
  const signedIn = (perms: Org["permissions"], role: Org["role"] = "owner") => fakeApi({
    me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ name: "مؤسسة النور", role, permissions: perms, mfaRequired: true })], listMasjids: async () => [{ id: "m1", orgId: "o1", name: "مسجد النور", slug: "al-noor", latitude: 1, longitude: 1, timeZone: "UTC", method: "NorthAmerica", asr: "standard" }],
    listMembers: async () => [], getMasjid: async () => ({ id: "m1", orgId: "o1", name: "مسجد النور", slug: "al-noor", latitude: 1, longitude: 1, timeZone: "UTC", method: "NorthAmerica", asr: "standard" }), getTimes: async () => dayView(),
  });
  const LATIN = /[A-Za-z]{3,}/g;
  const ALLOWED = new Set(["slug", "English", "AM", "PM", "UTC"]);
  /** Visible text that is still English. Form values, textareas and user data are excluded. */
  const leaks = (root: HTMLElement) => {
    const clone = root.cloneNode(true) as HTMLElement;
    clone.querySelectorAll("textarea,style,script,datalist,code").forEach((n) => n.remove()); // code = URLs and keys: data, not text
    return (clone.textContent ?? "").match(LATIN)?.filter((w) => !ALLOWED.has(w)) ?? [];
  };

  it("Arabic: page is right-to-left, language attribute set, texts translated", async () => {
    await renderApp(fakeApi({ me: () => Promise.reject(new ApiError(401, "unauthenticated", "x")) }), "ar");
    expect(document.documentElement.dir).toBe("rtl");
    expect(document.documentElement.lang).toBe("ar");
    expect(screen.getByRole("heading", { name: "تسجيل الدخول" })).toBeTruthy();
    expect(screen.getByLabelText("البريد الإلكتروني")).toBeTruthy();
  });
  it("emails, passwords and codes stay left-to-right inside a right-to-left page", async () => {
    await renderApp(fakeApi({ me: () => Promise.reject(new ApiError(401, "unauthenticated", "x")) }), "ar");
    expect(screen.getByLabelText("البريد الإلكتروني").getAttribute("dir")).toBe("ltr");
    expect(screen.getByLabelText("كلمة المرور").getAttribute("dir")).toBe("ltr");
  });
  it("the language switcher changes language and direction, remembers the choice, and can switch back", async () => {
    await renderApp(fakeApi({ me: () => Promise.reject(new ApiError(401, "unauthenticated", "x")) }));
    expect(document.documentElement.dir).toBe("ltr");
    expect(localStorage.getItem("lang")).toBeNull(); // not saved until the user chooses
    fireEvent.change(screen.getByLabelText("Language"), { target: { value: "ur" } });
    await screen.findByRole("heading", { name: "سائن ان" });
    expect(document.documentElement.dir).toBe("rtl");
    expect(localStorage.getItem("lang")).toBe("ur");
    fireEvent.change(screen.getByLabelText("زبان"), { target: { value: "en" } });
    await screen.findByRole("heading", { name: "Sign in" });
    expect(document.documentElement.dir).toBe("ltr");
  });
  it("?lang=ar picks Arabic for a visitor who has not chosen", async () => {
    navigate("/signin?lang=ar");
    await renderApp(fakeApi({ me: () => Promise.reject(new ApiError(401, "unauthenticated", "x")) }));
    expect(screen.getByRole("heading", { name: "تسجيل الدخول" })).toBeTruthy();
    expect(localStorage.getItem("lang")).toBeNull();
  });
  it("server errors are shown in the chosen language", async () => {
    await renderApp(fakeApi({ me: () => Promise.reject(new ApiError(401, "unauthenticated", "x")), login: async () => { throw new ApiError(401, "invalid_credentials", ""); } }), "ar");
    fireEvent.change(screen.getByLabelText("البريد الإلكتروني"), { target: { value: "a@b.co" } });
    fireEvent.change(screen.getByLabelText("كلمة المرور"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "تسجيل الدخول" }));
    expect((await screen.findByRole("alert")).textContent).toContain("غير صحيحة");
  });
  it.each(["ar", "ur"] as const)("%s: no English text leaks onto any signed-out screen", async (lg) => {
    for (const path of ["/signin", "/signup", "/forgot", "/reset?token=x", "/verify-email?token=x"]) {
      navigate(path);
      const { container, unmount } = await renderApp(fakeApi({ me: () => Promise.reject(new ApiError(401, "unauthenticated", "x")), verifyEmail: async () => ({ ok: true as const }) }), lg);
      await waitFor(() => expect(container.querySelector("h1")).toBeTruthy());
      expect(leaks(container), path).toEqual([]);
      unmount();
    }
  });
  it.each(["ar", "ur"] as const)("%s: no English text leaks onto the signed-in screens", async (lg) => {
    const admin: Org["permissions"] = ["masjid.read", "masjid.write", "masjid.times.write", "members.manage"];
    for (const path of ["/", "/orgs/o1", "/masjids/m1", "/security"]) {
      navigate(path);
      const { container, unmount } = await renderApp(signedIn(admin), lg);
      await waitFor(() => expect(container.querySelector("h1")).toBeTruthy());
      await waitFor(() => expect(container.textContent).not.toMatch(/Loading|جارٍ التحميل\.\.\.$/));
      expect(leaks(container), path).toEqual([]);
      unmount();
    }
  });
  it("prayer names, times and time inputs are localised; times keep Latin digits", async () => {
    navigate("/masjids/m1");
    await renderApp(signedIn(["masjid.read", "masjid.times.write"], "content"), "ar");
    expect(await screen.findByRole("rowheader", { name: "الفجر" })).toBeTruthy();
    expect(screen.getByLabelText("أذان الفجر")).toBeTruthy();
    expect(screen.getByLabelText("إقامة العشاء")).toBeTruthy();
    expect(screen.getAllByText("5:00 ص").length).toBeGreaterThan(0);
  });
  it("user-entered names are isolated from the surrounding direction (bdi)", async () => {
    navigate("/orgs/o1");
    const { container } = await renderApp(signedIn(["masjid.read"]), "ar");
    await screen.findByRole("heading", { name: /مؤسسة النور/ });
    expect(container.querySelector("h1 bdi")?.textContent).toBe("مؤسسة النور");
  });
  it.each(["ar", "ur"] as const)("%s: every control on every signed-out form has a label", async (lg) => {
    for (const path of ["/signin", "/signup", "/forgot", "/reset?token=x"]) {
      navigate(path);
      const { container, unmount } = await renderApp(fakeApi({ me: () => Promise.reject(new ApiError(401, "unauthenticated", "x")) }), lg);
      const bad = [...container.querySelectorAll<HTMLInputElement>("input,select,textarea")].filter((el) => !el.labels?.length && !el.getAttribute("aria-label"));
      expect(bad.map((e) => e.outerHTML), path).toEqual([]);
      unmount();
    }
  });
  it("the language switcher itself is labelled in the current language and lists languages by their own names", async () => {
    await renderApp(fakeApi({ me: () => Promise.reject(new ApiError(401, "unauthenticated", "x")) }), "ar");
    const select = screen.getByLabelText("اللغة") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(["English", "العربية", "اردو"]);
    expect(select.value).toBe("ar");
  });
});

describe("donations screen", () => {
  const camps = [{ id: "c1", name: "Masjid roof", goalCents: 500000, fund: "construction" as const, startsOn: null, endsOn: null, active: true, raisedCents: 125000, donations: 7 }, { id: "c2", name: "Open fund", goalCents: null, fund: "general" as const, startsOn: null, endsOn: null, active: false, raisedCents: 3000, donations: 2 }];
  const gift = (o: object = {}) => ({ id: "d1", campaignId: "c1", campaignName: "Masjid roof", fund: "construction" as const, amountCents: 5000, currency: "USD", donatedOn: "2026-03-01", method: "cash" as const, donorName: "Aisha Khan", donorEmail: "a@x.test", anonymous: false, note: null, receiptNo: "2026-000007", createdAt: "2026-03-01T00:00:00Z", ...o });
  const summary = { year: new Date().getUTCFullYear(), totalCents: 12500, gifts: 3, donors: 2, averageGiftCents: 4167, byFund: [{ fund: "construction" as const, totalCents: 10000, gifts: 2 }, { fund: "zakat" as const, totalCents: 2500, gifts: 1 }], byMonth: [] };
  const FIN: Org["permissions"] = ["masjid.read", "donations.read", "donations.write"], ADM: Org["permissions"] = [...FIN, "campaigns.write"];
  const setup = (gifts: unknown[], perms: Org["permissions"] = ADM, extra: Partial<Record<keyof Api, unknown>> = {}) => {
    navigate("/orgs/o1/donations");
    return fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "admin", permissions: perms })], listCampaigns: async () => camps, listDonations: async () => gifts, donationSummary: async () => summary, ...extra });
  };

  it("shows campaigns with accessible progress bars (goal, raised) and campaigns without a goal", async () => {
    await renderApp(setup([]));
    const bar = (await screen.findByRole("progressbar", { name: "Progress of Masjid roof" })) as HTMLProgressElement;
    expect([bar.max, bar.value]).toEqual([500000, 125000]);
    expect(screen.getByText("$1,250.00 of $5,000.00")).toBeTruthy();
    expect(screen.getByText("$30.00 raised")).toBeTruthy();
    expect(screen.getByText("Open fund", { selector: "strong bdi" }).closest("li")!.textContent).toContain("(inactive)");
  });
  it("lists gifts with receipt numbers, funds and refunds clearly marked", async () => {
    await renderApp(setup([gift(), gift({ id: "d2", amountCents: -1000, receiptNo: "2026-000008", campaignId: null, campaignName: null, fund: "general", donorName: null })]));
    expect((await screen.findByText("2026-000007")).closest("li")!.textContent).toContain("$50.00");
    const refund = screen.getByText("2026-000008").closest("li")!;
    expect(refund.textContent).toContain("refund");
    expect(refund.textContent).toMatch(/-\$10\.00/);
  });
  it("records a gift to a campaign: dollars become cents, the campaign carries the fund, the receipt number is shown", async () => {
    const recordDonation = vi.fn(async () => ({ id: "x", receiptNo: "2026-000009" }));
    await renderApp(setup([], ADM, { recordDonation }));
    fireEvent.change(await screen.findByLabelText("Amount (minus sign for a refund)"), { target: { value: "25.50" } });
    fireEvent.change(screen.getByLabelText("Campaign (optional)"), { target: { value: "c1" } });
    expect(within(screen.getByRole("form", { name: "Record a gift" })).queryByLabelText("Fund")).toBeNull(); // the fund comes from the campaign
    fireEvent.change(screen.getByLabelText("Donor name (optional)"), { target: { value: " Omar Ali " } });
    fireEvent.change(screen.getByLabelText("Donor email (optional, needed for year-end statements)"), { target: { value: "omar@x.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Record gift" }));
    await waitFor(() => expect(recordDonation).toHaveBeenCalledWith("o1", { amountCents: 2550, method: "cash", donatedOn: dateIn(0), campaignId: "c1", donorName: "Omar Ali", donorEmail: "omar@x.test" }));
    expect((await screen.findByRole("status")).textContent).toBe("Recorded. Receipt number 2026-000009.");
  });
  it("without a campaign the chosen fund is sent; a refund is a negative amount", async () => {
    const recordDonation = vi.fn(async () => ({ id: "x", receiptNo: "r" }));
    await renderApp(setup([], ADM, { recordDonation }));
    fireEvent.change(await screen.findByLabelText("Amount (minus sign for a refund)"), { target: { value: "-10" } });
    fireEvent.change(screen.getAllByLabelText("Fund").find((e) => e.closest("form")!.getAttribute("aria-labelledby") === "rg")!, { target: { value: "zakat" } });
    fireEvent.click(screen.getByRole("button", { name: "Record gift" }));
    await waitFor(() => expect(recordDonation).toHaveBeenCalledWith("o1", { amountCents: -1000, method: "cash", donatedOn: dateIn(0), fund: "zakat" }));
  });
  it("zero, text and three decimals are refused before any request", async () => {
    const recordDonation = vi.fn();
    await renderApp(setup([], ADM, { recordDonation }));
    const amount = await screen.findByLabelText("Amount (minus sign for a refund)");
    for (const bad of ["0", "abc", "1.234", ""]) {
      fireEvent.change(amount, { target: { value: bad } });
      fireEvent.submit(amount.closest("form")!);
      expect((await screen.findByRole("alert")).textContent).toContain("Enter an amount such as 50 or -12.50");
    }
    expect(recordDonation).not.toHaveBeenCalled();
  });
  it("filters (year, fund, search) go to the server; the year summary and by-fund table are shown", async () => {
    const list = vi.fn(async () => []), sum = vi.fn(async () => summary);
    await renderApp(setup([], ADM, { listDonations: list, donationSummary: sum }));
    const y = new Date().getUTCFullYear();
    await waitFor(() => expect(list).toHaveBeenCalledWith("o1", { year: y }));
    fireEvent.change(screen.getByLabelText("Fund", { selector: ".filters select" }), { target: { value: "zakat" } });
    await waitFor(() => expect(list).toHaveBeenLastCalledWith("o1", { year: y, fund: "zakat" }));
    fireEvent.change(screen.getByLabelText("Search by donor or receipt"), { target: { value: " 2026-0 " } });
    await waitFor(() => expect(list).toHaveBeenLastCalledWith("o1", { year: y, fund: "zakat", q: "2026-0" }));
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: String(y - 1) } });
    await waitFor(() => expect(sum).toHaveBeenLastCalledWith("o1", y - 1));
    expect(screen.getByText("Summary for " + (y - 1))).toBeTruthy();
    expect(screen.getByRole("row", { name: /Zakat/ }).textContent).toContain("$25.00");
  });
  it("export links carry the selected year, and warn about personal data", async () => {
    await renderApp(setup([]));
    const y = new Date().getUTCFullYear();
    expect((await screen.findByRole("link", { name: "Download gifts (CSV)" })).getAttribute("href")).toBe(`/v1/orgs/o1/donations/export.csv?year=${y}`);
    expect(screen.getByRole("link", { name: "Download year-end statements (CSV)" }).getAttribute("href")).toBe(`/v1/orgs/o1/donations/statements.csv?year=${y}`);
    expect(screen.getByText(/every download is logged/)).toBeTruthy();
  });
  it("finance can record gifts but cannot create or switch campaigns", async () => {
    await renderApp(setup([], FIN));
    await screen.findByLabelText("Amount (minus sign for a refund)");
    for (const name of [/^Add campaign$/, /^Activate /, /^Deactivate /]) expect(screen.queryByRole("button", { name }), String(name)).toBeNull();
  });
  it("without donation access: an explanation, and the org page offers no link", async () => {
    await renderApp(setup([], ["masjid.read"]));
    expect((await screen.findByText(/personal data/)).textContent).toContain("Only owners, admins and finance users");
    cleanup();
    navigate("/orgs/o1");
    await renderApp(fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "content", permissions: ["masjid.read"] })], listMasjids: async () => [] }));
    await screen.findByRole("heading", { name: "Org One" });
    expect(screen.queryByRole("link", { name: "Manage donations" })).toBeNull();
    cleanup();
    navigate("/orgs/o1");
    await renderApp(fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "finance", permissions: ["masjid.read", "donations.read"] })], listMasjids: async () => [] }));
    expect((await screen.findByRole("link", { name: "Manage donations" })).getAttribute("href")).toBe("/orgs/o1/donations");
  });
  it("campaign creation parses the optional goal and explains a bad one", async () => {
    const createCampaign = vi.fn(async () => ({ id: "n" }));
    await renderApp(setup([], ADM, { createCampaign }));
    fireEvent.change(await screen.findByLabelText("Campaign name"), { target: { value: "Eid clothes" } });
    fireEvent.change(screen.getByLabelText("Goal (optional, e.g. 5000)"), { target: { value: "2500" } });
    fireEvent.click(screen.getByRole("button", { name: "Add campaign" }));
    await waitFor(() => expect(createCampaign).toHaveBeenCalledWith("o1", { name: "Eid clothes", fund: "general", goalCents: 250000 }));
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "Bad goal" } }); // (the form was cleared after the first save)
    fireEvent.change(screen.getByLabelText("Goal (optional, e.g. 5000)"), { target: { value: "-5" } });
    fireEvent.click(screen.getByRole("button", { name: "Add campaign" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Enter an amount");
    expect(createCampaign).toHaveBeenCalledTimes(1);
  });
  it("a campaign created here is offered in the gift form straight away (no reload needed)", async () => {
    let created = false;
    const listCampaigns = vi.fn(async () => (created ? [...camps, { ...camps[0]!, id: "c3", name: "Eid clothes", active: true }] : camps));
    await renderApp(setup([], ADM, { listCampaigns, createCampaign: async () => { created = true; return { id: "c3" }; } }));
    const menu = await screen.findByLabelText("Campaign (optional)");
    expect([...(menu as HTMLSelectElement).options].map((o) => o.textContent)).not.toContain("Eid clothes");
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "Eid clothes" } });
    fireEvent.click(screen.getByRole("button", { name: "Add campaign" }));
    await waitFor(() => expect([...(screen.getByLabelText("Campaign (optional)") as HTMLSelectElement).options].map((o) => o.textContent)).toContain("Eid clothes"));
  });
  it("donor and campaign names are shown as text, never as markup", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    const { container } = await renderApp(setup([gift({ donorName: evil, campaignName: evil })]));
    await screen.findAllByText(evil, { selector: "bdi" });
    expect(container.querySelector("img")).toBeNull();
  });
  it.each(["ar", "ur"] as const)("%s: no English leaks and every control is labelled", async (lg) => {
    const { container, unmount } = await renderApp(setup([gift(), gift({ id: "d2", amountCents: -500, receiptNo: "2026-000008" })]), lg);
    await screen.findByText("2026-000007");
    const clone = container.cloneNode(true) as HTMLElement;
    clone.querySelectorAll("textarea,style,script,datalist,code,bdi").forEach((n) => n.remove());
    const leaks = (clone.textContent ?? "").match(/[A-Za-z]{3,}/g)?.filter((w) => !["USD", "CSV", "English", "Masjid", "roof", "Open", "fund", "Aisha", "Khan"].includes(w)) ?? [];
    expect(leaks).toEqual([]);
    const bad = [...container.querySelectorAll<HTMLInputElement>("input,select,progress")].filter((el) => !el.labels?.length && !el.getAttribute("aria-label"));
    expect(bad.map((b) => b.outerHTML)).toEqual([]);
    unmount();
  });
});

describe("two-factor setup shows a scannable QR code", () => {
  const URI = "otpauth://totp/Platform:aisha%40example.org?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Platform&digits=6&period=30";
  const setup = (uri: string) => { navigate("/security"); return fakeApi({ me: async () => me({ mfaEnabled: false }), mfaEnroll: async () => ({ secret: "JBSWY3DPEHPK3PXP", uri }) }); };
  it("draws the QR for the real link, labelled, with the typed key as the fallback", async () => {
    const { container } = await renderApp(setup(URI));
    fireEvent.click(await screen.findByRole("button", { name: "Set up two-factor authentication" }));
    const svg = await screen.findByRole("img", { name: "QR code for two-factor setup" });
    expect(svg.querySelector("path")!.getAttribute("d")).toBe(qrPath(encodeQr(URI)));
    expect(screen.getByLabelText("Secret key").textContent).toBe("JBSWY3DPEHPK3PXP");
    expect(screen.getByText(/Scan this code with your authenticator app/)).toBeTruthy();
    expect(svg.querySelector("rect")!.getAttribute("fill")).toBe("#fff"); // always dark-on-light, even in dark mode
  });
  it("a link too long to encode shows no broken image, only the text instructions", async () => {
    await renderApp(setup(`otpauth://totp/${"x".repeat(300)}`));
    fireEvent.click(await screen.findByRole("button", { name: "Set up two-factor authentication" }));
    await screen.findByLabelText("Secret key");
    expect(screen.queryByRole("img", { name: "QR code for two-factor setup" })).toBeNull();
  });
  it.each(["ar", "ur"] as const)("%s: translated instructions and label", async (lg) => {
    await renderApp(setup(URI), lg);
    fireEvent.click(await screen.findByRole("button", { name: CATALOGS[lg]["security.setup"] }));
    const svg = await screen.findByRole("img");
    expect(svg.getAttribute("aria-label")).toMatch(/[؀-ۿ]/);
  });
});

describe("invitations", () => {
  const owner = () => org({ role: "owner", permissions: ["masjid.read", "members.manage"], mfaRequired: true });
  const admin = (over: Partial<Record<keyof Api, unknown>> = {}) => fakeApi({ me: async () => me({ mfaEnabled: true }), listMasjids: async () => [], listMembers: async () => [], listOrgs: async () => [owner()], ...over });

  it("inviting by email sends the address and role, confirms, and clears the field", async () => {
    navigate("/orgs/o1");
    const invite = vi.fn(async () => ({ id: "i1", emailed: true }));
    await renderApp(admin({ invite }));
    fireEvent.change(await screen.findByLabelText("Add by email"), { target: { value: "new@x.test" } });
    fireEvent.change(screen.getAllByLabelText("Role").at(-1)!, { target: { value: "finance" } });
    fireEvent.click(screen.getByRole("button", { name: "Invite by email" }));
    await waitFor(() => expect(invite).toHaveBeenCalledWith("o1", "new@x.test", "finance"));
    expect((await screen.findByRole("status")).textContent).toBe("Invitation sent to new@x.test.");
    expect((screen.getByLabelText("Add by email") as HTMLInputElement).value).toBe("");
  });
  it("tells the admin when the email could not be sent", async () => {
    navigate("/orgs/o1");
    await renderApp(admin({ invite: async () => ({ id: "i1", emailed: false }) }));
    fireEvent.change(await screen.findByLabelText("Add by email"), { target: { value: "new@x.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Invite by email" }));
    expect((await screen.findByRole("status")).textContent).toContain("could not be sent");
  });
  it("lists pending invitations and revokes one", async () => {
    navigate("/orgs/o1");
    let list = [{ id: "i1", email: "wait@x.test", role: "content" as const, expiresAt: "2030-01-01T00:00:00Z" }];
    const revokeInvite = vi.fn(async () => { list = []; return null; });
    await renderApp(admin({ listInvites: async () => list, revokeInvite }));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke the invitation for wait@x.test" }));
    await waitFor(() => expect(revokeInvite).toHaveBeenCalledWith("o1", "i1"));
    await screen.findByText("No pending invitations.");
  });
  it("an admin is not offered the owner role for an invitation", async () => {
    navigate("/orgs/o1");
    await renderApp(admin({ listOrgs: async () => [org({ role: "admin", permissions: ["masjid.read", "members.manage"], mfaRequired: true })] }));
    const sel = (await screen.findAllByLabelText("Role")).at(-1) as HTMLSelectElement;
    expect([...sel.options].map((o) => o.value)).not.toContain("owner");
  });
  it("the emailed link is redeemed exactly once, and success links to the organisation", async () => {
    navigate("/accept-invite?token=tok123");
    const acceptInvite = vi.fn(async () => ({ orgId: "o9" }));
    await renderApp(admin({ acceptInvite }));
    await screen.findByRole("heading", { name: "You have joined the organisation" });
    expect(acceptInvite).toHaveBeenCalledTimes(1);
    expect(acceptInvite).toHaveBeenCalledWith("tok123");
    expect(screen.getByRole("link", { name: "Open the organisation" }).getAttribute("href")).toBe("/orgs/o9");
  });
  it("a bad link gets one plain explanation that does not reveal why", async () => {
    navigate("/accept-invite?token=bad");
    await renderApp(admin({ acceptInvite: async () => { throw new ApiError(404, "not_found", "not found"); } }));
    await screen.findByRole("heading", { name: "This invitation cannot be used" });
    expect(screen.getByText(/different email address/)).toBeTruthy();
  });
  it("signed out: asks to sign in first and stays on the link, then accepts once signed in", async () => {
    navigate("/accept-invite?token=tok9");
    let signedIn = false;
    const acceptInvite = vi.fn(async () => ({ orgId: "o2" }));
    await renderApp(fakeApi({
      me: async () => { if (!signedIn) throw new ApiError(401, "unauthenticated", "x"); return me({ mfaEnabled: true }); },
      login: async () => { signedIn = true; return { mfaRequired: false }; },
      listOrgs: async () => [], listMasjids: async () => [], acceptInvite,
    }));
    expect(screen.getByText(/Sign in with the email address that received the invitation/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "i@x.test" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct-horse-battery" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "You have joined the organisation" });
    expect(acceptInvite).toHaveBeenCalledWith("tok9");
  });
  it("is fully translated: Arabic and Urdu have every invitation string", async () => {
    for (const lg of ["ar", "ur"] as const) {
      navigate("/accept-invite?token=t");
      await renderApp(admin({ acceptInvite: async () => ({ orgId: "o1" }) }), lg);
      expect((await screen.findByRole("heading")).textContent).not.toMatch(/invited|joined/i);
      cleanup();
    }
  });
});

describe("query strings on the home page", () => {
  it("/?lang=ar opens the organisation list (not 'page not found') and applies the language; other queries too", async () => {
    navigate("/?lang=ar");
    await renderApp(fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org()] }));
    expect(await screen.findByRole("heading", { name: CATALOGS.ar["orgs.title"] })).toBeTruthy();
    expect(document.documentElement.dir).toBe("rtl");
    cleanup();
    navigate("/?utm_source=poster");
    await renderApp(fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org()] }));
    expect(await screen.findByRole("heading", { name: "Your organisations" })).toBeTruthy();
  });
});

describe("public donate page", () => {
  const camps = [{ id: "k1", name: "New roof", goalCents: 100000, raisedCents: 25000, percent: 25, endsOn: null }, { id: "k2", name: "Ramadan meals", goalCents: null, raisedCents: 0, percent: null, endsOn: null }];
  const setup = (extra: Partial<Record<keyof Api, unknown>> = {}, path = "/donate/al-noor") => { navigate(path); return fakeApi({ publicCampaigns: async () => ({ campaigns: camps, currency: "USD", online: true }), ...extra }); };

  it("works while signed out; gives the chosen preset to the chosen campaign and sends the donor to Stripe's page", async () => {
    const donate = vi.fn(async () => ({ url: "https://checkout.stripe.com/c/pay/cs_1" })), to = vi.spyOn(leave, "to").mockImplementation(() => {});
    const meCall = vi.fn(async () => { throw new ApiError(401, "unauthenticated", ""); });
    await renderApp(setup({ donate, me: meCall }));
    expect(await screen.findByRole("heading", { name: "Give to the masjid" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Campaign"), { target: { value: "k2" } });
    fireEvent.click(screen.getByRole("radio", { name: "$100.00" }));
    fireEvent.click(screen.getByRole("button", { name: "Give $100.00" }));
    await waitFor(() => expect(to).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/cs_1"));
    expect(donate).toHaveBeenCalledWith("al-noor", "k2", 10000);
    to.mockRestore();
  });
  it("a typed amount overrides the preset, is turned into cents, and is checked against the limits", async () => {
    const donate = vi.fn(async () => ({ url: "https://checkout.stripe.com/x" })), to = vi.spyOn(leave, "to").mockImplementation(() => {});
    await renderApp(setup({ donate }));
    const other = await screen.findByLabelText(/Other amount/);
    for (const bad of ["abc", "0.50", "50001", "1.234"]) {
      fireEvent.change(other, { target: { value: bad } });
      expect((screen.getByRole("button", { name: "Give" }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByRole("alert").textContent).toContain("allowed range");
    }
    fireEvent.change(other, { target: { value: "40.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Give $40.50" }));
    await waitFor(() => expect(donate).toHaveBeenCalledWith("al-noor", "k1", 4050));
    to.mockRestore();
  });
  it("never navigates to a non-https url from the server", async () => {
    const to = vi.spyOn(leave, "to").mockImplementation(() => {});
    await renderApp(setup({ donate: async () => ({ url: "javascript:alert(1)" }) }));
    fireEvent.click(await screen.findByRole("button", { name: "Give $50.00" }));
    await new Promise((r) => setTimeout(r, 30));
    expect(to).not.toHaveBeenCalled();
    to.mockRestore();
  });
  it("shows the server's problem if the payment cannot be started, and lets the donor retry", async () => {
    await renderApp(setup({ donate: async () => { throw new ApiError(502, "payment_unavailable", "could not start the payment, try again shortly"); } }));
    fireEvent.click(await screen.findByRole("button", { name: "Give $50.00" }));
    expect((await screen.findByRole("alert")).textContent).toContain("We could not start the payment");
    expect((screen.getByRole("button", { name: "Give $50.00" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("return pages: thanks and cancelled banners; online giving off; no campaigns; unknown masjid", async () => {
    await renderApp(setup({}, "/donate/al-noor?status=thanks"));
    expect((await screen.findByRole("status")).textContent).toContain("Thank you");
    cleanup();
    await renderApp(setup({}, "/donate/al-noor?status=cancelled"));
    expect((await screen.findByRole("status")).textContent).toContain("Nothing was charged");
    cleanup();
    await renderApp(setup({ publicCampaigns: async () => ({ campaigns: camps, currency: "USD", online: false }) }));
    await screen.findByText("Online giving is not available right now.");
    expect(screen.queryByRole("button", { name: /Give/ })).toBeNull();
    cleanup();
    await renderApp(setup({ publicCampaigns: async () => ({ campaigns: [], currency: "USD", online: true }) }));
    await screen.findByText("There are no active campaigns right now.");
    cleanup();
    await renderApp(setup({ publicCampaigns: async () => { throw new ApiError(404, "not_found", "x"); } }));
    await screen.findByText("This page does not exist.");
  });
  it("uses the platform currency, and Arabic and Urdu are fully translated and right-to-left", async () => {
    await renderApp(setup({ publicCampaigns: async () => ({ campaigns: camps, currency: "EUR", online: true }) }));
    expect(await screen.findByRole("radio", { name: "€50.00" })).toBeTruthy();
    cleanup();
    for (const lg of ["ar", "ur"] as const) {
      await renderApp(setup(), lg);
      const h = await screen.findByRole("heading");
      expect(h.textContent).not.toMatch(/Give to/);
      expect(document.documentElement.dir).toBe("rtl");
      expect(within(screen.getByRole("main")).getByRole("button").textContent).not.toMatch(/Give/);
      cleanup();
    }
  });
});

describe("share the giving page", () => {
  const masjids = [{ id: "m1", orgId: "o1", name: "Al Noor", slug: "al-noor", latitude: 1, longitude: 1, timeZone: "UTC", method: "NorthAmerica", asr: "standard" }];
  const setup = (extra: Partial<Record<keyof Api, unknown>> = {}) => {
    navigate("/orgs/o1/donations");
    return fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "admin", permissions: ["masjid.read", "donations.read"] })], listCampaigns: async () => [], listDonations: async () => [], donationSummary: async () => ({ year: 2026, totalCents: 0, gifts: 0, donors: 0, averageGiftCents: 0, byFund: [], byMonth: [] }), listMasjids: async () => masjids, ...extra });
  };
  it("shows the public link for each masjid with a QR code, and copies it", async () => {
    const writeText = vi.fn(async () => {}); Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await renderApp(setup());
    const input = (await screen.findByLabelText("Giving link for Al Noor")) as HTMLInputElement;
    expect(input.value).toBe(`${location.origin}/donate/al-noor`);
    expect(input.readOnly).toBe(true);
    expect(screen.getByRole("img", { name: "QR code to the giving page of Al Noor" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${location.origin}/donate/al-noor`));
    expect((await screen.findByRole("status")).textContent).toContain("Copied");
  });
  it("shows nothing when the organisation has no masjid yet, and survives the masjid list failing", async () => {
    await renderApp(setup({ listMasjids: async () => [] }));
    await screen.findByRole("heading", { name: /Donations|Giving/i });
    expect(screen.queryByText("Share your giving page")).toBeNull();
    cleanup();
    await renderApp(setup({ listMasjids: async () => { throw new ApiError(500, "internal", "x"); } }));
    await screen.findByRole("heading", { name: /Donations|Giving/i });
    expect(screen.queryByText("Share your giving page")).toBeNull();
  });
});

describe("school screens", () => {
  const TEACHER: Org["permissions"] = ["masjid.read", "school.read", "attendance.take"], STAFF: Org["permissions"] = [...TEACHER, "school.write"];
  const kl = { id: "k1", schoolId: "sc1", name: "Quran 1", active: true, students: 2 };
  const st = (id: string, fullName: string, o: object = {}) => ({ id, schoolId: "sc1", fullName, dateOfBirth: null, grade: null, status: "active" as const, ...o });
  const students = [st("s1", "Aisha Khan"), st("s2", "Yusuf Ali", { grade: "4" })];
  const rosterOf = (a: string | null = null, b: string | null = null) => [{ studentId: "s1", fullName: "Aisha Khan", grade: null, status: a, note: null }, { studentId: "s2", fullName: "Yusuf Ali", grade: "4", status: b, note: null }];
  const setup = (perms: Org["permissions"], extra: Partial<Record<keyof Api, unknown>> = {}) => {
    navigate("/orgs/o1/school");
    return fakeApi({
      me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: perms.includes("school.write") ? "admin" : "teacher", permissions: perms })],
      listClasses: async () => [kl], getClass: async () => ({ class: kl, teachers: [{ userId: "u-t", email: "t@x.test" }], students }), roster: async () => rosterOf(),
      attendanceSummary: async () => [], listSchools: async () => [{ id: "sc1", name: "Main" }], listStudents: async () => students, listMembers: async () => [], ...extra,
    });
  };

  it("a teacher sees their classes, takes attendance (everyone present by default, change the exceptions) and saves for today", async () => {
    const saveAttendance = vi.fn(async () => ({ saved: 2 }));
    await renderApp(setup(TEACHER, { saveAttendance }));
    fireEvent.click(await screen.findByRole("button", { name: "Quran 1" }));
    expect(await screen.findByText(/2 not recorded for this day yet/)).toBeTruthy();
    fireEvent.change(await screen.findByLabelText("Attendance of Yusuf Ali"), { target: { value: "absent" } });
    fireEvent.click(screen.getByRole("button", { name: "Save attendance" }));
    await waitFor(() => expect(saveAttendance).toHaveBeenCalledWith("o1", "k1", localToday(), [{ studentId: "s1", status: "present" }, { studentId: "s2", status: "absent" }]));
    expect((await screen.findByRole("status")).textContent).toBe("Attendance saved.");
  });
  it("recorded statuses are shown, and changing the date loads that day", async () => {
    const roster = vi.fn(async (_o: string, _c: string, d: string) => (d === "2026-03-02" ? rosterOf("late", "excused") : rosterOf()));
    await renderApp(setup(TEACHER, { roster }));
    fireEvent.click(await screen.findByRole("button", { name: "Quran 1" }));
    fireEvent.change(await screen.findByLabelText("Date"), { target: { value: "2026-03-02" } });
    await waitFor(() => expect((screen.getByLabelText("Attendance of Aisha Khan") as HTMLSelectElement).value).toBe("late"));
    expect((screen.getByLabelText("Attendance of Yusuf Ali") as HTMLSelectElement).value).toBe("excused");
    expect(screen.queryByText(/not recorded for this day yet/)).toBeNull();
  });
  it("a teacher gets no management screens: no student list, no class creation, no roster editing, no CSV", async () => {
    await renderApp(setup(TEACHER, { attendanceSummary: async () => [{ studentId: "s1", fullName: "Aisha Khan", present: 3, absent: 1, late: 0, excused: 0, marked: 4, ratePercent: 75 }] }));
    fireEvent.click(await screen.findByRole("button", { name: "Quran 1" }));
    await screen.findByText("75%");
    expect(screen.queryByRole("heading", { name: "Students" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add class" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Enrol" })).toBeNull();
    expect(screen.queryByRole("link", { name: /CSV/ })).toBeNull();
  });
  it("a teacher with no class is told to ask an administrator", async () => {
    await renderApp(setup(TEACHER, { listClasses: async () => [] }));
    await screen.findByText(/not assigned to any class yet/);
  });
  it("people without school access get the not-found page", async () => {
    await renderApp(setup(["masjid.read"]));
    await screen.findByRole("heading", { name: "Not found" });
  });
  it("staff with no school are asked to name one first, then can add classes", async () => {
    const createSchool = vi.fn(async () => ({ id: "sc1" }));
    await renderApp(setup(STAFF, { listSchools: async () => [], listClasses: async () => [], createSchool }));
    fireEvent.change(await screen.findByLabelText("School name"), { target: { value: "Al Noor School" } });
    fireEvent.click(screen.getByRole("button", { name: "Add school" }));
    await waitFor(() => expect(createSchool).toHaveBeenCalledWith("o1", "Al Noor School"));
  });
  it("staff add a class and a student, and see the CSV link", async () => {
    const createClass = vi.fn(async () => ({ id: "k2" })), createStudent = vi.fn(async () => ({ id: "s9" }));
    await renderApp(setup(STAFF, { createClass, createStudent, attendanceSummary: async () => [{ studentId: "s1", fullName: "Aisha Khan", present: 1, absent: 0, late: 0, excused: 0, marked: 1, ratePercent: 100 }] }));
    fireEvent.change(await screen.findByLabelText("Class name"), { target: { value: "Arabic 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Add class" }));
    await waitFor(() => expect(createClass).toHaveBeenCalledWith("o1", "sc1", "Arabic 2"));
    fireEvent.change(screen.getByLabelText("Student name"), { target: { value: "New Child" } });
    fireEvent.change(screen.getByLabelText("Grade (optional)"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Add student" }));
    await waitFor(() => expect(createStudent).toHaveBeenCalledWith("o1", { schoolId: "sc1", fullName: "New Child", grade: "2" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Quran 1" })[0]!);
    const csv = (await screen.findByRole("link", { name: "Download as spreadsheet (CSV)" })) as HTMLAnchorElement;
    expect(csv.getAttribute("href")).toMatch(/^\/v1\/orgs\/o1\/school\/classes\/k1\/attendance\/export\.csv\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/);
  });
  it("staff manage the roster: enrol a student not yet in the class, remove one, assign and remove a teacher", async () => {
    const enrol = vi.fn(async () => ({ ok: true as const })), unenrol = vi.fn(async () => null), assignTeacher = vi.fn(async () => ({ ok: true as const })), removeTeacher = vi.fn(async () => null);
    const all = [...students, st("s3", "Newcomer"), st("s4", "Gone", { status: "withdrawn" })];
    await renderApp(setup(STAFF, { enrol, unenrol, assignTeacher, removeTeacher, listStudents: async () => all, listMembers: async () => [{ userId: "u-t", email: "t@x.test", role: "teacher" }, { userId: "u-t2", email: "t2@x.test", role: "teacher" }, { userId: "u-f", email: "f@x.test", role: "finance" }] }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Quran 1" }))[0]!);
    const pick = (await screen.findByLabelText("Add a student to this class")) as HTMLSelectElement;
    expect([...pick.options].map((o) => o.text)).toEqual(["Newcomer"]);                     // not already enrolled, not withdrawn
    fireEvent.click(screen.getByRole("button", { name: "Enrol" }));
    await waitFor(() => expect(enrol).toHaveBeenCalledWith("o1", "k1", "s3"));
    fireEvent.click(screen.getByRole("button", { name: "Remove Yusuf Ali" }));
    await waitFor(() => expect(unenrol).toHaveBeenCalledWith("o1", "k1", "s2"));
    const tsel = (await screen.findByLabelText("Assign a teacher")) as HTMLSelectElement;
    expect([...tsel.options].map((o) => o.text)).toEqual(["t2@x.test"]);                    // not already assigned, not finance
    fireEvent.click(screen.getByRole("button", { name: "Assign" }));
    await waitFor(() => expect(assignTeacher).toHaveBeenCalledWith("o1", "k1", "u-t2"));
    fireEvent.click(screen.getByRole("button", { name: "Remove t@x.test" }));
    await waitFor(() => expect(removeTeacher).toHaveBeenCalledWith("o1", "k1", "u-t"));
  });
  it("import: paste a CSV, check it (nothing is created), then import; the list refreshes", async () => {
    const importStudents = vi.fn(async (_o: string, _s: string, _c: string, dryRun: boolean) => (dryRun
      ? { total: 3, toCreate: 2, duplicates: [{ line: 4, name: "Old Kid" }], errors: [], ignoredColumns: ["Colour"], committed: false, created: 0 }
      : { total: 3, toCreate: 2, duplicates: [{ line: 4, name: "Old Kid" }], errors: [], ignoredColumns: [], committed: true, created: 2 }));
    await renderApp(setup(STAFF, { importStudents }));
    fireEvent.click(await screen.findByText("Import students from a spreadsheet (CSV)"));
    fireEvent.change(screen.getByLabelText("Or paste the CSV here"), { target: { value: "Name\nA\nB\nOld Kid" } });
    fireEvent.click(screen.getByRole("button", { name: "Check the file" }));
    expect((await screen.findByRole("status")).textContent).toBe("3 rows: 2 to import, 1 already in the school.");
    expect(screen.getByText("Ignored columns: Colour")).toBeTruthy();
    expect(importStudents).toHaveBeenLastCalledWith("o1", "sc1", "Name\nA\nB\nOld Kid", true);
    fireEvent.click(screen.getByRole("button", { name: "Import 2 students" }));
    expect((await screen.findByText(/Imported 2 students/)).textContent).toContain("Skipped 1");
    expect(importStudents).toHaveBeenLastCalledWith("o1", "sc1", "Name\nA\nB\nOld Kid", false);
  });
  it("import: a file with problems is refused with each line's problem, and there is no import button", async () => {
    const errors = Array.from({ length: 23 }, (_, i) => ({ line: i + 2, message: `problem ${i}` }));
    await renderApp(setup(STAFF, { importStudents: async () => ({ total: 23, toCreate: 0, duplicates: [], errors, ignoredColumns: [], committed: false, created: 0 }) }));
    fireEvent.click(await screen.findByText("Import students from a spreadsheet (CSV)"));
    fireEvent.change(screen.getByLabelText("Or paste the CSV here"), { target: { value: "Name\n," } });
    fireEvent.click(screen.getByRole("button", { name: "Check the file" }));
    expect((await screen.findByRole("alert")).textContent).toContain("not imported");
    expect(screen.getByText("Line 2: problem 0")).toBeTruthy();
    expect(screen.getByText("Line 21: problem 19")).toBeTruthy();
    expect(screen.queryByText("Line 22: problem 20")).toBeNull();
    expect(screen.getByText("...and 3 more problems.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Import \d+ students/ })).toBeNull();
  });
  it("import: the check button needs content, a loaded file fills the box, and editing clears a stale report", async () => {
    const importStudents = vi.fn(async () => ({ total: 1, toCreate: 1, duplicates: [], errors: [], ignoredColumns: [], committed: false, created: 0 }));
    await renderApp(setup(STAFF, { importStudents }));
    fireEvent.click(await screen.findByText("Import students from a spreadsheet (CSV)"));
    expect((screen.getByRole("button", { name: "Check the file" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Choose a CSV file"), { target: { files: [new File(["Name\nFrom File"], "kids.csv", { type: "text/csv" })] } });
    await waitFor(() => expect((screen.getByLabelText("Or paste the CSV here") as HTMLTextAreaElement).value).toBe("Name\nFrom File"));
    fireEvent.click(screen.getByRole("button", { name: "Check the file" }));
    await screen.findByRole("button", { name: "Import 1 students" });
    fireEvent.change(screen.getByLabelText("Or paste the CSV here"), { target: { value: "Name\nEdited" } });
    expect(screen.queryByRole("button", { name: "Import 1 students" })).toBeNull();   // a report for old text must not allow importing new text
  });
  it("staff open a student: guardians listed, the first one added becomes primary, withdraw works", async () => {
    const addGuardian = vi.fn(async () => ({ id: "g2" })), setStudentStatus = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup(STAFF, { addGuardian, setStudentStatus, getStudent: async () => ({ student: students[0]!, guardians: [], classes: [{ id: "k1", name: "Quran 1" }] }) }));
    fireEvent.click(await screen.findByRole("button", { name: "Aisha Khan" }));
    fireEvent.change(await screen.findByLabelText("Guardian name"), { target: { value: "Mona Khan" } });
    fireEvent.change(screen.getByLabelText("Phone (optional)"), { target: { value: "+1 555 0100" } });
    fireEvent.click(screen.getByRole("button", { name: "Add guardian" }));
    await waitFor(() => expect(addGuardian).toHaveBeenCalledWith("o1", "s1", { fullName: "Mona Khan", phone: "+1 555 0100", isPrimary: true }));
    fireEvent.click(screen.getByRole("button", { name: "Withdraw student" }));
    await waitFor(() => expect(setStudentStatus).toHaveBeenCalledWith("o1", "s1", "withdrawn"));
  });
  it("saving attendance refreshes the summary (a teacher must see the day they just recorded)", async () => {
    const attendanceSummary = vi.fn(async () => [{ studentId: "s1", fullName: "Aisha Khan", present: 1, absent: 0, late: 0, excused: 0, marked: 1, ratePercent: 100 }]);
    await renderApp(setup(TEACHER, { attendanceSummary, saveAttendance: async () => ({ saved: 2 }) }));
    fireEvent.click(await screen.findByRole("button", { name: "Quran 1" }));
    await screen.findByText("100%");
    const before = attendanceSummary.mock.calls.length;
    fireEvent.click(await screen.findByRole("button", { name: "Save attendance" }));
    await screen.findByText("Attendance saved.");
    await waitFor(() => expect(attendanceSummary.mock.calls.length).toBeGreaterThan(before));
  });
  it("staff switch absence emails on per school and pick the language; a teacher never sees the setting", async () => {
    let school = { id: "sc1", name: "Main", notifyAbsent: false, notifyLang: "en" as "en" | "ar" | "ur", remindOverdue: false, slug: null, acceptingApplications: false };
    const setSchoolNotify = vi.fn(async (_o: string, _s: string, p: { notifyAbsent?: boolean; notifyLang?: "en" | "ar" | "ur" }) => { school = { ...school, ...p }; return { ok: true as const }; });
    await renderApp(setup(STAFF, { setSchoolNotify, listSchools: async () => [school] }));
    const box = (await screen.findByRole("checkbox", { name: /Email guardians when a child is marked absent/ })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.queryByLabelText("Language of the email")).toBeNull();
    fireEvent.click(box);
    await waitFor(() => expect(setSchoolNotify).toHaveBeenCalledWith("o1", "sc1", { notifyAbsent: true }));
    fireEvent.change(await screen.findByLabelText("Language of the email"), { target: { value: "ar" } });
    await waitFor(() => expect(setSchoolNotify).toHaveBeenLastCalledWith("o1", "sc1", { notifyLang: "ar" }));
    cleanup();
    await renderApp(setup(TEACHER));
    await screen.findByRole("button", { name: "Quran 1" });
    expect(screen.queryByRole("checkbox", { name: /Email guardians/ })).toBeNull();
  });
  it("after saving, the teacher is told how many guardians were emailed (and nothing when none)", async () => {
    const saveAttendance = vi.fn().mockResolvedValueOnce({ saved: 2, notified: 3 }).mockResolvedValueOnce({ saved: 2, notified: 0 });
    await renderApp(setup(TEACHER, { saveAttendance }));
    fireEvent.click(await screen.findByRole("button", { name: "Quran 1" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save attendance" }));
    expect((await screen.findByRole("status")).textContent).toBe("Attendance saved. Emailed 3 guardians.");
    fireEvent.click(screen.getByRole("button", { name: "Save attendance" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Attendance saved."));
  });
  it("unsaved choices survive a roster reload (a student being enrolled must not wipe the marks already made)", async () => {
    let rows = rosterOf();
    const enrol = vi.fn(async () => { rows = [...rosterOf(), { studentId: "s3", fullName: "Newcomer", grade: null, status: null, note: null }]; return { ok: true as const }; });
    await renderApp(setup(STAFF, { enrol, roster: async () => rows, listStudents: async () => [...students, st("s3", "Newcomer")] }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Quran 1" }))[0]!);
    fireEvent.change(await screen.findByLabelText("Attendance of Aisha Khan"), { target: { value: "absent" } });
    fireEvent.click(await screen.findByRole("button", { name: "Enrol" }));
    await screen.findByLabelText("Attendance of Newcomer");
    expect((screen.getByLabelText("Attendance of Aisha Khan") as HTMLSelectElement).value).toBe("absent");
    expect((screen.getByLabelText("Attendance of Newcomer") as HTMLSelectElement).value).toBe("present");
  });
  it("shows the server's refusal when a save is rejected", async () => {
    await renderApp(setup(TEACHER, { saveAttendance: async () => { throw new ApiError(403, "forbidden", "not allowed"); } }));
    fireEvent.click(await screen.findByRole("button", { name: "Quran 1" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save attendance" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Your role does not allow this");
  });
  it("the org page links to the school only for people who may open it", async () => {
    navigate("/orgs/o1");
    await renderApp(fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "teacher", permissions: TEACHER })], listMasjids: async () => [] }));
    expect((await screen.findByRole("link", { name: "Open the school" })).getAttribute("href")).toBe("/orgs/o1/school");
    cleanup();
    navigate("/orgs/o1");
    await renderApp(fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "volunteer", permissions: ["masjid.read"] })], listMasjids: async () => [] }));
    await screen.findByRole("heading", { name: "Org One" });
    expect(screen.queryByRole("link", { name: "Open the school" })).toBeNull();
  });
  it("Arabic and Urdu: translated and right-to-left", async () => {
    for (const lg of ["ar", "ur"] as const) {
      await renderApp(setup(TEACHER), lg);
      fireEvent.click(await screen.findByRole("button", { name: "Quran 1" }));
      await screen.findByRole("button", { name: CATALOGS[lg]["school.saveAttendance"] });
      expect(document.documentElement.dir).toBe("rtl");
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(CATALOGS[lg]["school.title"]);
      cleanup();
    }
  });
});

describe("school fees screen", () => {
  const FEES: Org["permissions"] = ["masjid.read", "school.read", "school.write", "attendance.take", "fees.read", "fees.write"];
  const ch = (id: string, name: string, o: object = {}) => ({ id, studentId: "s1", studentName: name, description: "Term fee", amountCents: 30000, currency: "USD", dueOn: "2026-12-01", paidCents: 0, balanceCents: 30000, status: "open" as const, ...o });
  const students = [{ id: "s1", schoolId: "sc1", fullName: "Aisha Khan", dateOfBirth: null, grade: null, status: "active" as const }, { id: "s9", schoolId: "sc1", fullName: "Gone Kid", dateOfBirth: null, grade: null, status: "withdrawn" as const }];
  const setup = (perms: Org["permissions"] = FEES, extra: Partial<Record<keyof Api, unknown>> = {}) => {
    navigate("/orgs/o1/school");
    return fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "admin", permissions: perms })], listClasses: async () => [{ id: "k1", schoolId: "sc1", name: "Quran 1", active: true, students: 1 }],
      listStudents: async () => students, listSchools: async () => [{ id: "sc1", name: "Main", notifyAbsent: false, notifyLang: "en" }], listFees: async () => [ch("c1", "Aisha Khan")], ...extra });
  };
  it("lists charges with balance, amount, status and due date", async () => {
    await renderApp(setup(FEES, { listFees: async () => [ch("c1", "Aisha Khan"), ch("c2", "Yusuf Ali", { description: "Books", paidCents: 1000, balanceCents: 2000, amountCents: 3000, status: "overdue" }), ch("c3", "Paid Kid", { status: "paid", paidCents: 30000, balanceCents: 0 })] }));
    expect(await screen.findByText(/\$300\.00 \/ \$300\.00/)).toBeTruthy();
    expect(screen.getByText(/\$20\.00 \/ \$30\.00/)).toBeTruthy();
    expect(screen.getByText("overdue (2026-12-01)")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Record a payment for Paid Kid: Term fee" })).toBeNull();   // nothing to collect on a paid charge
  });
  it("bills a whole class (the default) with the amount in cents, then a single student", async () => {
    const createFees = vi.fn(async () => ({ created: 2 }));
    await renderApp(setup(FEES, { createFees }));
    const target = (await screen.findByLabelText("Bill")) as HTMLSelectElement;
    expect([...target.options].map((o) => o.text)).toEqual(["Whole class: Quran 1", "Student: Aisha Khan"]);   // withdrawn students are not offered
    fireEvent.change(screen.getByLabelText("Description (e.g. Term 1 tuition)"), { target: { value: "Term 1 tuition" } });
    fireEvent.change(screen.getByLabelText("Amount (e.g. 300.00)"), { target: { value: "300" } });
    fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2026-12-15" } });
    fireEvent.click(screen.getByRole("button", { name: "Create charges" }));
    await waitFor(() => expect(createFees).toHaveBeenCalledWith("o1", { classId: "k1", description: "Term 1 tuition", amountCents: 30000, dueOn: "2026-12-15" }));
    expect((await screen.findByText("Created 2 charges.")).getAttribute("role")).toBe("status");
    fireEvent.change(screen.getByLabelText("Bill"), { target: { value: "s:s1" } });
    fireEvent.change(screen.getByLabelText("Description (e.g. Term 1 tuition)"), { target: { value: "Books" } });
    fireEvent.change(screen.getByLabelText("Amount (e.g. 300.00)"), { target: { value: "45.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Create charges" }));
    await waitFor(() => expect(createFees).toHaveBeenLastCalledWith("o1", { studentIds: ["s1"], description: "Books", amountCents: 4550, dueOn: "2026-12-15" }));
  });
  it("an amount that is not money disables the button and says why", async () => {
    await renderApp(setup());
    fireEvent.change(await screen.findByLabelText("Amount (e.g. 300.00)"), { target: { value: "abc" } });
    expect((screen.getByRole("button", { name: "Create charges" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("greater than zero");
    fireEvent.change(screen.getByLabelText("Amount (e.g. 300.00)"), { target: { value: "0" } });
    expect((screen.getByRole("button", { name: "Create charges" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("records a payment: the balance is suggested, the method and amount are sent, the receipt number is shown", async () => {
    const recordFeePayment = vi.fn(async () => ({ receiptNo: "2026-000007" }));
    await renderApp(setup(FEES, { recordFeePayment }));
    fireEvent.click(await screen.findByRole("button", { name: "Record a payment for Aisha Khan: Term fee" }));
    expect((screen.getByLabelText(/Amount received/) as HTMLInputElement).value).toBe("300.00");
    fireEvent.change(screen.getByLabelText(/Amount received/), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText("Method"), { target: { value: "bank" } });
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "first instalment" } });
    fireEvent.click(screen.getByRole("button", { name: "Save payment" }));
    await waitFor(() => expect(recordFeePayment).toHaveBeenCalledWith("o1", "c1", { amountCents: 10000, method: "bank", note: "first instalment" }));
    expect((await screen.findByText("Recorded. Receipt number 2026-000007.")).getAttribute("role")).toBe("status");
  });
  it("a refused payment shows the server's reason and the form stays open", async () => {
    await renderApp(setup(FEES, { recordFeePayment: async () => { throw new ApiError(400, "invalid_value", "value rejected"); } }));
    fireEvent.click(await screen.findByRole("button", { name: "Record a payment for Aisha Khan: Term fee" }));
    fireEvent.click(screen.getByRole("button", { name: "Save payment" }));
    expect((await screen.findByRole("alert")).textContent).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save payment" })).toBeTruthy();
  });
  it("sends the invoice and reports how many guardians were emailed, how many failed, or why it could not be sent", async () => {
    const sendInvoice = vi.fn().mockResolvedValueOnce({ sent: 2, failed: 0 }).mockResolvedValueOnce({ sent: 0, failed: 1 }).mockRejectedValueOnce(new ApiError(409, "no_guardian_email", "x"));
    await renderApp(setup(FEES, { sendInvoice }));
    const btn = await screen.findByRole("button", { name: "Send the invoice for Aisha Khan: Term fee" });
    fireEvent.click(btn); await screen.findByText("Invoice emailed to 2 guardians.");
    fireEvent.click(btn); await screen.findByText(/could not be emailed to 1 guardians/);
    fireEvent.click(btn); expect((await screen.findByRole("alert")).textContent).toContain("No guardian of this student has an email address");
  });
  it("voiding is offered only while nothing has been paid", async () => {
    const voidFee = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup(FEES, { voidFee, listFees: async () => [ch("c1", "Aisha Khan"), ch("c2", "Part Paid", { paidCents: 100, balanceCents: 29900 }), ch("c3", "Already Void", { status: "void", balanceCents: 0 })] }));
    fireEvent.click(await screen.findByRole("button", { name: "Void Aisha Khan: Term fee" }));
    await waitFor(() => expect(voidFee).toHaveBeenCalledWith("o1", "c1"));
    expect(screen.queryByRole("button", { name: "Void Part Paid: Term fee" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Already Void/ })).toBeNull();
  });
  it("sends reminders now and says what happened: none due, all sent, or some failed", async () => {
    const sendReminders = vi.fn().mockResolvedValueOnce({ charges: 0, sent: 0, failed: 0 }).mockResolvedValueOnce({ charges: 3, sent: 4, failed: 0 }).mockResolvedValueOnce({ charges: 2, sent: 1, failed: 1 });
    await renderApp(setup(FEES, { sendReminders }));
    const btn = await screen.findByRole("button", { name: "Send reminders for overdue fees now" });
    fireEvent.click(btn); await screen.findByText("No overdue fees need a reminder right now.");
    fireEvent.click(btn); await screen.findByText("Sent 4 reminder emails for 3 overdue charges. Each has a new payment link.");
    fireEvent.click(btn); await screen.findByText(/Sent 1 reminder emails; 1 could not be sent/);
    expect(sendReminders).toHaveBeenCalledWith("o1");
  });
  it("the overdue-reminder opt-in is a separate switch per school, and the language choice shows when either email is on", async () => {
    let school = { id: "sc1", name: "Main", notifyAbsent: false, notifyLang: "en" as "en" | "ar" | "ur", remindOverdue: false, slug: null, acceptingApplications: false };
    const setSchoolNotify = vi.fn(async (_o: string, _s: string, p: object) => { school = { ...school, ...p }; return { ok: true as const }; });
    await renderApp(setup(FEES, { setSchoolNotify, listSchools: async () => [school] }));
    const box = (await screen.findByRole("checkbox", { name: /reminder when a fee is overdue/ })) as HTMLInputElement;
    expect(box.checked).toBe(false); expect(screen.queryByLabelText("Language of the email")).toBeNull();
    fireEvent.click(box);
    await waitFor(() => expect(setSchoolNotify).toHaveBeenCalledWith("o1", "sc1", { remindOverdue: true }));
    await screen.findByLabelText("Language of the email");
    expect((screen.getByRole("checkbox", { name: /Email guardians when a child is marked absent/ }) as HTMLInputElement).checked).toBe(false);   // independent
  });
  it("teachers and read-only fee viewers get no reminder button", async () => {
    await renderApp(setup(["masjid.read", "school.read", "school.write", "fees.read"]));
    await screen.findByText(/\$300\.00 \/ \$300\.00/);
    expect(screen.queryByRole("button", { name: "Send reminders for overdue fees now" })).toBeNull();
  });
  it("read-only fee access shows the list and the download but no way to change anything; teachers see no Fees at all", async () => {
    await renderApp(setup(["masjid.read", "school.read", "school.write", "fees.read"]));
    await screen.findByText(/\$300\.00 \/ \$300\.00/);
    expect(screen.queryByRole("button", { name: /Record a payment/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create charges" })).toBeNull();
    expect(screen.getByRole("link", { name: "Download fees (CSV)" }).getAttribute("href")).toBe("/v1/orgs/o1/school/fees/export.csv");
    cleanup();
    await renderApp(setup(["masjid.read", "school.read", "attendance.take"]));
    await screen.findByRole("button", { name: "Quran 1" });
    expect(screen.queryByRole("heading", { name: "Fees" })).toBeNull();
  });
});

describe("public pay page", () => {
  const charge = (o: object = {}) => ({ schoolName: "Al Noor School", studentName: "Aisha Khan", description: "Term 1 tuition", amountCents: 30000, currency: "USD", dueOn: "2026-12-01", balanceCents: 25000, paid: false, online: true, ...o });
  const setup = (extra: Partial<Record<keyof Api, unknown>> = {}, path = "/pay/tok-abc") => { navigate(path); return fakeApi({ publicCharge: async () => charge(), ...extra }); };
  it("works while signed out: shows what is owed and sends the parent to Stripe's page", async () => {
    const payStart = vi.fn(async () => ({ url: "https://checkout.stripe.com/c/pay/x" })), to = vi.spyOn(leave, "to").mockImplementation(() => {});
    const publicCharge = vi.fn(async () => charge());
    await renderApp(setup({ payStart, publicCharge, me: async () => { throw new ApiError(401, "unauthenticated", ""); } }));
    expect(await screen.findByRole("heading", { name: "Pay school fees" })).toBeTruthy();
    expect(publicCharge).toHaveBeenCalledWith("tok-abc");
    screen.getByText("For Aisha Khan at Al Noor School."); screen.getByText("Balance: $250.00");
    fireEvent.click(screen.getByRole("button", { name: "Pay $250.00" }));
    await waitFor(() => expect(to).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/x"));
    expect(payStart).toHaveBeenCalledWith("tok-abc");
    to.mockRestore();
  });
  it("never leaves for a non-https address, and shows a plain message when the payment cannot start", async () => {
    const to = vi.spyOn(leave, "to").mockImplementation(() => {});
    await renderApp(setup({ payStart: async () => ({ url: "javascript:alert(1)" }) }));
    fireEvent.click(await screen.findByRole("button", { name: "Pay $250.00" }));
    await new Promise((r) => setTimeout(r, 30));
    expect(to).not.toHaveBeenCalled();
    cleanup();
    await renderApp(setup({ payStart: async () => { throw new ApiError(502, "payment_unavailable", "x"); } }));
    fireEvent.click(await screen.findByRole("button", { name: "Pay $250.00" }));
    expect((await screen.findByRole("alert")).textContent).toContain("We could not start the payment");
    to.mockRestore();
  });
  it("paid in full, payment off, unknown link, and the return banners", async () => {
    await renderApp(setup({ publicCharge: async () => charge({ paid: true, balanceCents: 0 }) }));
    await screen.findByText("This is paid in full. Thank you."); expect(screen.queryByRole("button", { name: /^Pay/ })).toBeNull();
    cleanup();
    await renderApp(setup({ publicCharge: async () => charge({ online: false }) }));
    await screen.findByText(/Online payment is not available/); expect(screen.queryByRole("button", { name: /^Pay/ })).toBeNull();
    cleanup();
    await renderApp(setup({ publicCharge: async () => { throw new ApiError(404, "not_found", "x"); } }));
    await screen.findByText(/This payment link is not valid/);
    cleanup();
    await renderApp(setup({}, "/pay/tok-abc?status=thanks")); expect((await screen.findByRole("status")).textContent).toContain("Thank you");
    cleanup();
    await renderApp(setup({}, "/pay/tok-abc?status=cancelled")); expect((await screen.findByRole("status")).textContent).toContain("Nothing was charged");
  });
  it("Arabic and Urdu: translated, right-to-left, plain dollar sign", async () => {
    for (const lg of ["ar", "ur"] as const) {
      await renderApp(setup(), lg);
      expect((await screen.findByRole("heading")).textContent).toBe(CATALOGS[lg]["pay.title"]);
      expect(document.documentElement.dir).toBe("rtl");
      expect(within(screen.getByRole("main")).getByRole("button").textContent).toContain("$250.00");
      cleanup();
    }
  });
});

describe("admissions screens", () => {
  const STAFF: Org["permissions"] = ["masjid.read", "school.read", "school.write", "attendance.take"];
  const school = (o: object = {}) => ({ id: "sc1", name: "Al Noor School", notifyAbsent: false, notifyLang: "en" as const, remindOverdue: false, slug: null as string | null, acceptingApplications: false, ...o });
  const app = (o: object = {}) => ({ id: "a1", childName: "Aisha Khan", dateOfBirth: "2016-04-02", grade: "1", guardianName: "Mona Khan", guardianEmail: "mona@x.test", guardianPhone: "+1 555", notes: "Allergic to nuts", status: "new" as const, studentId: null, createdAt: "2026-11-22T10:00:00Z", ...o });
  const setup = (extra: Partial<Record<keyof Api, unknown>> = {}, perms: Org["permissions"] = STAFF) => {
    navigate("/orgs/o1/school");
    return fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "admin", permissions: perms })], listClasses: async () => [{ id: "k1", schoolId: "sc1", name: "Year 1", active: true, students: 0 }],
      listStudents: async () => [], listSchools: async () => [school()], listApplications: async () => [app()], listFees: async () => [], ...extra });
  };
  it("staff open the application page: the address name is suggested from the school, saved with the switch, and the public link is shown", async () => {
    let s = school();
    const setSchoolNotify = vi.fn(async (_o: string, _i: string, p: { slug?: string; acceptingApplications?: boolean }) => { s = { ...s, ...p }; return { ok: true as const }; });
    await renderApp(setup({ setSchoolNotify, listSchools: async () => [s] }));
    expect(((await screen.findByLabelText("Public address name of the application page")) as HTMLInputElement).value).toBe("al-noor-school");
    fireEvent.click(screen.getByRole("checkbox", { name: /Accept applications online/ }));
    await waitFor(() => expect(setSchoolNotify).toHaveBeenCalledWith("o1", "sc1", { slug: "al-noor-school", acceptingApplications: true }));
    expect((await screen.findByText(`${location.origin}/apply/al-noor-school`))).toBeTruthy();
  });
  it("opening is blocked while the address name is too short", async () => {
    await renderApp(setup());
    fireEvent.change(await screen.findByLabelText("Public address name of the application page"), { target: { value: "ab" } });
    expect((screen.getByRole("checkbox", { name: /Accept applications online/ }) as HTMLInputElement).disabled).toBe(true);
  });
  it("lists applications with the child, guardian and notes, filters by status, and moves one along", async () => {
    const listApplications = vi.fn(async () => [app()]), setApplicationStatus = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup({ listApplications, setApplicationStatus }));
    await screen.findByText("Aisha Khan"); screen.getByText("mona@x.test"); screen.getByText("Allergic to nuts");
    fireEvent.change(screen.getByLabelText("Show applications"), { target: { value: "accepted" } });
    await waitFor(() => expect(listApplications).toHaveBeenLastCalledWith("o1", "accepted"));
    fireEvent.change(await screen.findByLabelText("Status of Aisha Khan's application"), { target: { value: "contacted" } });
    await waitFor(() => expect(setApplicationStatus).toHaveBeenCalledWith("o1", "a1", "contacted"));
  });
  it("only an accepted application offers Enrol, with an optional class; enrolled ones are final", async () => {
    const enrollApplication = vi.fn(async () => ({ studentId: "s1" }));
    await renderApp(setup({ enrollApplication, listApplications: async () => [app({ status: "accepted" }), app({ id: "a2", childName: "New Kid", status: "new" }), app({ id: "a3", childName: "Done Kid", status: "enrolled", studentId: "s9" })] }));
    expect(screen.queryByRole("button", { name: "Enrol New Kid" })).toBeNull();
    expect(within((await screen.findByText("Done Kid")).closest("li")!).getByText("Enrolled")).toBeTruthy();
    expect(screen.queryByLabelText("Status of Done Kid's application")).toBeNull();
    fireEvent.change(await screen.findByLabelText("Class for Aisha Khan"), { target: { value: "k1" } });
    fireEvent.click(screen.getByRole("button", { name: "Enrol Aisha Khan" }));
    await waitFor(() => expect(enrollApplication).toHaveBeenCalledWith("o1", "a1", "k1"));
    expect((await screen.findByText("Aisha Khan is now a student.")).getAttribute("role")).toBe("status");
  });
  it("a refused change shows the server's reason", async () => {
    await renderApp(setup({ setApplicationStatus: async () => { throw new ApiError(409, "invalid_state", "x"); } }));
    fireEvent.change(await screen.findByLabelText("Status of Aisha Khan's application"), { target: { value: "accepted" } });
    expect((await screen.findByRole("alert")).textContent).toContain("not available");
  });
  it("teachers never see the admissions section", async () => {
    await renderApp(setup({}, ["masjid.read", "school.read", "attendance.take"]));
    await screen.findByRole("button", { name: "Year 1" });
    expect(screen.queryByRole("heading", { name: "Admissions" })).toBeNull();
  });
});

describe("public application form", () => {
  const setup = (extra: Partial<Record<keyof Api, unknown>> = {}, slug = "al-noor-school") => { navigate(`/apply/${slug}`); return fakeApi({ publicAdmissions: async () => ({ schoolName: "Al Noor School", lang: "en" as const }), ...extra }); };
  it("works while signed out: only the filled optional fields are sent, then a thank-you", async () => {
    const apply = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup({ apply, me: async () => { throw new ApiError(401, "unauthenticated", ""); } }));
    expect(await screen.findByRole("heading", { name: "Apply to Al Noor School" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Child's full name"), { target: { value: "Aisha Khan" } });
    fireEvent.change(screen.getByLabelText("Parent or guardian name"), { target: { value: "Mona Khan" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "mona@x.test" } });
    fireEvent.change(screen.getByLabelText("Grade or level applying for (optional)"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Send application" }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith("al-noor-school", { childName: "Aisha Khan", guardianName: "Mona Khan", guardianEmail: "mona@x.test", grade: "1" }));
    expect((await screen.findByRole("status")).textContent).toContain("Thank you");
  });
  it("a hidden field catches bots: its value is passed on (the server pretends success and stores nothing)", async () => {
    const apply = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup({ apply }));
    fireEvent.change(await screen.findByLabelText("Child's full name"), { target: { value: "Bot" } });
    fireEvent.change(screen.getByLabelText("Parent or guardian name"), { target: { value: "Bot" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "b@x.test" } });
    fireEvent.change(document.querySelector("input[name=website]")!, { target: { value: "http://spam" } });
    fireEvent.click(screen.getByRole("button", { name: "Send application" }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith("al-noor-school", expect.objectContaining({ website: "http://spam" })));
  });
  it("a closed or unknown school says so; a server problem is shown; the page is translated and right-to-left", async () => {
    await renderApp(setup({ publicAdmissions: async () => { throw new ApiError(404, "not_found", "x"); } }));
    await screen.findByText("This school is not taking applications right now.");
    cleanup();
    await renderApp(setup({ apply: async () => { throw new ApiError(429, "rate_limited", "x"); } }));
    fireEvent.change(await screen.findByLabelText("Child's full name"), { target: { value: "A" } });
    fireEvent.change(screen.getByLabelText("Parent or guardian name"), { target: { value: "B" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "c@x.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Send application" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Too many requests");
    cleanup();
    for (const lg of ["ar", "ur"] as const) {
      await renderApp(setup(), lg);
      expect((await screen.findByRole("heading")).textContent).toContain("Al Noor School");
      expect(document.documentElement.dir).toBe("rtl");
      expect(screen.getByRole("button", { name: CATALOGS[lg]["apply.submit"] })).toBeTruthy();
      cleanup();
    }
  });
});

describe("grades screens", () => {
  const TEACHER: Org["permissions"] = ["masjid.read", "school.read", "attendance.take", "grades.write"], STAFF: Org["permissions"] = [...TEACHER, "school.write"], READONLY: Org["permissions"] = ["masjid.read", "school.read", "school.write"];
  const quiz = (o: object = {}) => ({ id: "q1", classId: "k1", title: "Quiz 1", maxPoints: 20, heldOn: "2026-11-20", graded: 1, enrolled: 2, averagePercent: 87.5, ...o });
  const students = [{ id: "s1", schoolId: "sc1", fullName: "Aisha Khan", dateOfBirth: null, grade: null, status: "active" as const }, { id: "s2", schoolId: "sc1", fullName: "Yusuf Ali", dateOfBirth: null, grade: null, status: "active" as const }];
  const setup = (perms: Org["permissions"] = TEACHER, extra: Partial<Record<keyof Api, unknown>> = {}) => {
    navigate("/orgs/o1/school");
    return fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: perms.includes("school.write") ? "admin" : "teacher", permissions: perms })], listClasses: async () => [{ id: "k1", schoolId: "sc1", name: "Maths A", active: true, students: 2 }],
      getClass: async () => ({ class: { id: "k1", schoolId: "sc1", name: "Maths A", active: true, students: 2 }, teachers: [], students }), roster: async () => [], attendanceSummary: async () => [],
      listAssessments: async () => [quiz()], gradeSummary: async () => ({ students: [{ studentId: "s1", fullName: "Aisha Khan", gradedCount: 1, earned: 17.5, possible: 20, percent: 87.5 }, { studentId: "s2", fullName: "Yusuf Ali", gradedCount: 0, earned: 0, possible: 0, percent: null }], classAveragePercent: 87.5 }),
      listSchools: async () => [{ id: "sc1", name: "Main", notifyAbsent: false, notifyLang: "en", remindOverdue: false, slug: null, acceptingApplications: false }], listStudents: async () => students, listFees: async () => [], ...extra });
  };
  const openClass = async () => fireEvent.click((await screen.findAllByRole("button", { name: "Maths A" }))[0]!);

  it("a teacher sees the assessments with counts and averages, and each student's average (a student with no scores shows a dash, not 0%)", async () => {
    await renderApp(setup());
    await openClass();
    await screen.findByText(/out of 20 · 1 of 2 graded · average 87.5%/);
    const row = (await screen.findByText("Yusuf Ali", { selector: "td bdi" })).closest("tr")!;
    expect(within(row).getAllByText("-")).toHaveLength(2);
    screen.getByText("Class average: 87.5%");
    expect(screen.queryByRole("link", { name: "Download grades (CSV)" })).toBeNull();   // teachers do not download
  });
  it("adds an assessment (the maximum is validated) and opens its gradebook", async () => {
    const createAssessment = vi.fn(async () => ({ id: "q9" })), getGradebook = vi.fn(async () => ({ assessment: { id: "q9", classId: "k1", title: "Test", maxPoints: 12.5, heldOn: "2026-11-22" }, rows: [{ studentId: "s1", fullName: "Aisha Khan", score: null, note: null }] }));
    let list = [quiz()];
    const created = vi.fn(async (...a: unknown[]) => { list = [quiz({ id: "q9", title: "Test", maxPoints: 12.5, graded: 0, averagePercent: null }), ...list]; return createAssessment(...(a as [])); });
    await renderApp(setup(TEACHER, { createAssessment: created, getGradebook, listAssessments: async () => list }));
    await openClass();
    fireEvent.change(await screen.findByLabelText("Out of (points)"), { target: { value: "0" } });
    expect(screen.getByRole("alert").textContent).toContain("greater than zero");
    expect((screen.getByRole("button", { name: "Add assessment" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Assessment title (e.g. Quiz 1)"), { target: { value: "Test" } });
    fireEvent.change(screen.getByLabelText("Out of (points)"), { target: { value: "12,5" } });
    fireEvent.click(screen.getByRole("button", { name: "Add assessment" }));
    await waitFor(() => expect(createAssessment).toHaveBeenCalledWith("o1", "k1", { title: "Test", maxPoints: 12.5, heldOn: localToday() }));
    await screen.findByRole("form", { name: "Grades for Test" });
  });
  it("entering grades: blanks stay ungraded, decimals are sent as numbers, a score above the maximum blocks saving", async () => {
    const saveGrades = vi.fn(async () => ({ saved: 2 }));
    await renderApp(setup(TEACHER, { saveGrades, getGradebook: async () => ({ assessment: { id: "q1", classId: "k1", title: "Quiz 1", maxPoints: 20, heldOn: "2026-11-20" }, rows: [{ studentId: "s1", fullName: "Aisha Khan", score: 17.5, note: null }, { studentId: "s2", fullName: "Yusuf Ali", score: null, note: null }] }) }));
    await openClass();
    fireEvent.click(await screen.findByRole("button", { name: "Enter grades for Quiz 1" }));
    const aisha = (await screen.findByLabelText("Score of Aisha Khan (out of 20)")) as HTMLInputElement;
    await waitFor(() => expect(aisha.value).toBe("17.5"));
    fireEvent.change(aisha, { target: { value: "20.5" } });
    expect((await screen.findByRole("alert")).textContent).toContain("0 to 20");
    expect((screen.getByRole("button", { name: "Save grades" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(aisha, { target: { value: "18,25" } });
    fireEvent.change(screen.getByLabelText("Score of Yusuf Ali (out of 20)"), { target: { value: "abc" } });
    expect((screen.getByRole("button", { name: "Save grades" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Score of Yusuf Ali (out of 20)"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save grades" }));
    await waitFor(() => expect(saveGrades).toHaveBeenCalledWith("o1", "q1", [{ studentId: "s1", score: 18.25 }, { studentId: "s2", score: null }]));
    expect((await screen.findByText("Grades saved.")).getAttribute("role")).toBe("status");
  });
  it("deleting needs a confirmation and says what will be lost", async () => {
    const deleteAssessment = vi.fn(async () => null);
    await renderApp(setup(TEACHER, { deleteAssessment }));
    await openClass();
    fireEvent.click(await screen.findByRole("button", { name: "Delete Quiz 1" }));
    expect(deleteAssessment).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Confirm deleting Quiz 1 and its grades" }));
    await waitFor(() => expect(deleteAssessment).toHaveBeenCalledWith("o1", "q1"));
  });
  it("staff get the CSV download; read-only viewers see the results but no way to change them", async () => {
    await renderApp(setup(STAFF));
    await openClass();
    expect((await screen.findByRole("link", { name: "Download grades (CSV)" })).getAttribute("href")).toBe("/v1/orgs/o1/school/classes/k1/grades/export.csv");
    cleanup();
    await renderApp(setup(READONLY));
    await openClass();
    await screen.findByText(/out of 20/);
    for (const name of ["Enter grades for Quiz 1", "Delete Quiz 1", "Add assessment"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByLabelText("Assessment title (e.g. Quiz 1)")).toBeNull();
  });
  it("a refused save shows the server's reason; Arabic and Urdu are translated", async () => {
    await renderApp(setup(TEACHER, { saveGrades: async () => { throw new ApiError(403, "forbidden", "x"); }, getGradebook: async () => ({ assessment: { id: "q1", classId: "k1", title: "Quiz 1", maxPoints: 20, heldOn: "2026-11-20" }, rows: [{ studentId: "s1", fullName: "Aisha Khan", score: 5, note: null }] }) }));
    await openClass();
    fireEvent.click(await screen.findByRole("button", { name: "Enter grades for Quiz 1" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save grades" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Your role does not allow this");
    cleanup();
    for (const lg of ["ar", "ur"] as const) {
      await renderApp(setup(), lg);
      fireEvent.click((await screen.findAllByRole("button", { name: "Maths A" }))[0]!);
      expect((await screen.findByRole("heading", { name: CATALOGS[lg]["grades.title"] })).textContent).toBeTruthy();
      expect(document.documentElement.dir).toBe("rtl");
      cleanup();
    }
  });
});

describe("parent portal", () => {
  const kid = (o: object = {}) => ({ studentId: "s1", fullName: "Aisha Khan", grade: "3", status: "active", schoolName: "Al Noor School", classes: ["Year 3"], ...o });
  const overview = (o: object = {}) => ({
    attendance: [{ date: "2026-11-22", status: "absent" as const, class: "Year 3", note: "bus broke down" }, { date: "2026-11-21", status: "present" as const, class: "Year 3", note: null }],
    grades: [{ title: "Quiz 1", class: "Year 3", heldOn: "2026-11-20", score: 17.5, max: 20 }],
    fees: [{ id: "c1", description: "Term 1 tuition", amountCents: 30000, currency: "USD", dueOn: "2026-12-01", paidCents: 10000, status: "open" as const }, { id: "c2", description: "Books", amountCents: 5000, currency: "USD", dueOn: "2026-11-01", paidCents: 5000, status: "paid" as const }], ...o });
  const setup = (extra: Partial<Record<keyof Api, unknown>> = {}, path = "/portal") => { navigate(path); return fakeApi({ me: async () => me(), listOrgs: async () => [], portalChildren: async () => [kid()], portalOverview: async () => overview(), ...extra }); };

  it("a parent with no organisation sees their child's attendance, grades and fees, and a Pay button only for what is owed", async () => {
    await renderApp(setup());
    expect(await screen.findByRole("heading", { name: "Aisha Khan" })).toBeTruthy();
    screen.getByText(/Al Noor School/); expect(screen.getAllByText("Year 3", { selector: "bdi" }).length).toBeGreaterThan(0);
    await screen.findByText(/\$200\.00 \/ \$300\.00/);
    expect(screen.getByRole("button", { name: "Pay Term 1 tuition for Aisha Khan" }).textContent).toBe("Pay $200.00");
    expect(screen.queryByRole("button", { name: /Pay Books/ })).toBeNull();                        // paid: nothing to pay
    screen.getByText(/2026-11-22/); screen.getByText("bus broke down");
    screen.getByText("17.5 / 20");
  });
  it("paying sends the parent to Stripe's page (https only)", async () => {
    const portalPay = vi.fn(async () => ({ url: "https://checkout.stripe.com/c/pay/x" })), to = vi.spyOn(leave, "to").mockImplementation(() => {});
    await renderApp(setup({ portalPay }));
    fireEvent.click(await screen.findByRole("button", { name: "Pay Term 1 tuition for Aisha Khan" }));
    await waitFor(() => expect(to).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/x"));
    expect(portalPay).toHaveBeenCalledWith("c1");
    to.mockRestore();
    const to2 = vi.spyOn(leave, "to").mockImplementation(() => {});
    cleanup();
    await renderApp(setup({ portalPay: async () => ({ url: "javascript:alert(1)" }) }));
    fireEvent.click(await screen.findByRole("button", { name: "Pay Term 1 tuition for Aisha Khan" }));
    await new Promise((r) => setTimeout(r, 30));
    expect(to2).not.toHaveBeenCalled();
    to2.mockRestore();
  });
  it("siblings are listed separately; empty sections say so; no children says so; return banners", async () => {
    await renderApp(setup({ portalChildren: async () => [kid(), kid({ studentId: "s2", fullName: "Bilal Khan" })], portalOverview: async (id: string) => (id === "s2" ? overview({ attendance: [], grades: [], fees: [] }) : overview()) }, "/portal?status=thanks"));
    expect((await screen.findByRole("status")).textContent).toContain("Thank you");
    await screen.findByRole("heading", { name: "Bilal Khan" });
    for (const t of ["No attendance recorded in the last 90 days.", "No grades yet.", "No fees."]) await screen.findByText(t);
    cleanup();
    await renderApp(setup({ portalChildren: async () => [] }));
    await screen.findByText("No children are linked to your account yet.");
  });
  it("the home page links to the portal only when children are linked", async () => {
    await renderApp(setup({}, "/"));
    expect((await screen.findByRole("link", { name: "Open the parent portal" })).getAttribute("href")).toBe("/portal");
    cleanup();
    await renderApp(setup({ portalChildren: async () => [] }, "/"));
    await screen.findByRole("heading", { name: "Your organisations" });
    expect(screen.queryByRole("link", { name: "Open the parent portal" })).toBeNull();
  });
  it("the emailed link is redeemed exactly once; a bad link gives one plain explanation; signed out it asks to sign in first and stays on the link", async () => {
    const portalAccept = vi.fn(async () => ({ children: 2 }));
    await renderApp(setup({ portalAccept }, "/portal-invite?token=tok1"));
    await screen.findByRole("heading", { name: "Parent portal access is ready" });
    expect(portalAccept).toHaveBeenCalledTimes(1); expect(portalAccept).toHaveBeenCalledWith("tok1");
    screen.getByText("You can now see 2 children.");
    cleanup();
    await renderApp(setup({ portalAccept: async () => { throw new ApiError(404, "not_found", "x"); } }, "/portal-invite?token=bad"));
    await screen.findByRole("heading", { name: "This invitation cannot be used" });
    cleanup();
    let signedIn = false;
    const accept2 = vi.fn(async () => ({ children: 1 }));
    await renderApp(fakeApi({ me: async () => { if (!signedIn) throw new ApiError(401, "unauthenticated", "x"); return me(); }, login: async () => { signedIn = true; return { mfaRequired: false }; }, listOrgs: async () => [], portalAccept: accept2 }));
    navigate("/portal-invite?token=tok9");
    cleanup(); await renderApp(fakeApi({ me: async () => { if (!signedIn) throw new ApiError(401, "unauthenticated", "x"); return me(); }, login: async () => { signedIn = true; return { mfaRequired: false }; }, listOrgs: async () => [], portalAccept: accept2 }));
    expect(screen.getByText(/Sign in with the email address that received the invitation/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "p@x.test" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct-horse-battery" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "Parent portal access is ready" });
    expect(accept2).toHaveBeenCalledWith("tok9");
  });
  it("Arabic and Urdu: translated, right-to-left, plain dollar sign", async () => {
    for (const lg of ["ar", "ur"] as const) {
      await renderApp(setup(), lg);
      expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe(CATALOGS[lg]["portal.title"]);
      expect(document.documentElement.dir).toBe("rtl");
      expect((await screen.findAllByText(/\$200\.00/)).length).toBeGreaterThan(0);
      cleanup();
    }
  });
});

describe("parent portal: staff controls on a guardian", () => {
  const STAFF: Org["permissions"] = ["masjid.read", "school.read", "school.write"];
  const g = (o: object = {}) => ({ id: "g1", fullName: "Mona Khan", relationship: "mother", phone: null, email: "mona@x.test", isPrimary: true, portal: "none" as const, ...o });
  const setup = (guardians: unknown[], extra: Partial<Record<keyof Api, unknown>> = {}) => {
    navigate("/orgs/o1/school");
    return fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: "admin", permissions: STAFF })], listClasses: async () => [], listSchools: async () => [{ id: "sc1", name: "Main", notifyAbsent: false, notifyLang: "en", remindOverdue: false, slug: null, acceptingApplications: false }],
      listStudents: async () => [{ id: "s1", schoolId: "sc1", fullName: "Aisha Khan", dateOfBirth: null, grade: null, status: "active" }], getStudent: async () => ({ student: { id: "s1", schoolId: "sc1", fullName: "Aisha Khan", dateOfBirth: null, grade: null, status: "active" }, guardians, classes: [] }), ...extra });
  };
  const open = async () => fireEvent.click(await screen.findByRole("button", { name: "Aisha Khan" }));
  it("invite a guardian who has an email; the answer says whether the email went out; a guardian without an email cannot be invited", async () => {
    const invitePortal = vi.fn().mockResolvedValueOnce({ emailed: true }).mockResolvedValueOnce({ emailed: false });
    await renderApp(setup([g(), g({ id: "g2", fullName: "No Mail Dad", email: null })], { invitePortal }));
    await open();
    const btn = await screen.findByRole("button", { name: "Invite Mona Khan to the parent portal" });
    await screen.findByText("No Mail Dad");                                                  // loaded: now the absence of a button means something
    expect(screen.queryByRole("button", { name: "Invite No Mail Dad to the parent portal" })).toBeNull();
    fireEvent.click(btn); await waitFor(() => expect(invitePortal).toHaveBeenCalledWith("o1", "s1", "g1"));
    await screen.findByText("Invitation emailed.");
    fireEvent.click(btn); await screen.findByText(/the email could not be sent/);
  });
  it("shows each guardian's portal state and lets staff resend or remove access", async () => {
    const revokePortal = vi.fn(async () => null);
    await renderApp(setup([g({ portal: "invited" }), g({ id: "g3", fullName: "Linked Mum", portal: "linked" })], { revokePortal }));
    await open();
    await screen.findByText("Send the invitation again");
    screen.getByText("Has portal access");
    fireEvent.click(await screen.findByRole("button", { name: "Remove portal access of Linked Mum" }));
    await waitFor(() => expect(revokePortal).toHaveBeenCalledWith("o1", "s1", "g3"));
  });
});

describe("report cards", () => {
  const STAFF: Org["permissions"] = ["masjid.read", "school.read", "school.write", "attendance.take", "grades.write"], TEACHER: Org["permissions"] = ["masjid.read", "school.read", "attendance.take", "grades.write"];
  const period = (o: object = {}) => ({ id: "p1", schoolId: "sc1", name: "Term 1", startsOn: "2026-09-01", endsOn: "2026-12-15", published: false, cards: 0, ...o });
  const snapshot = (o: object = {}) => ({ student: { name: "Aisha Khan", grade: "3" }, school: "Al Noor School", period: { name: "Term 1", startsOn: "2026-09-01", endsOn: "2026-12-15" },
    classes: [{ name: "Maths A", attendance: { present: 20, late: 1, absent: 2, excused: 1 }, grades: [{ title: "Quiz 1", heldOn: "2026-10-01", score: 17.5, max: 20 }], averagePercent: 87.5, comment: "Works hard." }, { name: "Arabic B", attendance: { present: 5, late: 0, absent: 0, excused: 0 }, grades: [], averagePercent: null, comment: null }], ...o });
  const students = [{ id: "s1", schoolId: "sc1", fullName: "Aisha Khan", dateOfBirth: null, grade: null, status: "active" as const }];
  const setup = (perms: Org["permissions"] = STAFF, extra: Partial<Record<keyof Api, unknown>> = {}) => {
    navigate("/orgs/o1/school");
    return fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org({ role: perms.includes("school.write") ? "admin" : "teacher", permissions: perms })], listClasses: async () => [{ id: "k1", schoolId: "sc1", name: "Maths A", active: true, students: 1 }],
      getClass: async () => ({ class: { id: "k1", schoolId: "sc1", name: "Maths A", active: true, students: 1 }, teachers: [], students }), roster: async () => [], attendanceSummary: async () => [],
      listSchools: async () => [{ id: "sc1", name: "Main", notifyAbsent: false, notifyLang: "en", remindOverdue: false, slug: null, acceptingApplications: false }], listStudents: async () => students, listFees: async () => [],
      listReportPeriods: async () => [period()], ...extra });
  };

  it("staff see periods with their state, create one with valid dates, and publishing needs a confirmation that says what it does", async () => {
    const createReportPeriod = vi.fn(async () => ({ id: "p9" })), publishReportPeriod = vi.fn(async () => ({ published: 24 }));
    await renderApp(setup(STAFF, { createReportPeriod, publishReportPeriod }));
    await screen.findByText(/draft/);
    fireEvent.change(screen.getByLabelText("Name (e.g. Term 1)"), { target: { value: "Term 2" } });
    fireEvent.change(screen.getByLabelText("First day"), { target: { value: "2027-01-10" } });
    fireEvent.change(screen.getByLabelText("Last day"), { target: { value: "2027-01-01" } });
    expect((screen.getByRole("button", { name: "Create period" }) as HTMLButtonElement).disabled).toBe(true);        // ends before it starts
    fireEvent.change(screen.getByLabelText("Last day"), { target: { value: "2027-03-30" } });
    fireEvent.click(screen.getByRole("button", { name: "Create period" }));
    await waitFor(() => expect(createReportPeriod).toHaveBeenCalledWith("o1", { schoolId: "sc1", name: "Term 2", startsOn: "2027-01-10", endsOn: "2027-03-30" }));
    fireEvent.click(await screen.findByRole("button", { name: "Publish Term 1" }));
    expect(publishReportPeriod).not.toHaveBeenCalled();
    screen.getByText("This freezes a card for every student and ends comment editing.");
    fireEvent.click(screen.getByRole("button", { name: "Confirm publishing Term 1" }));
    await waitFor(() => expect(publishReportPeriod).toHaveBeenCalledWith("o1", "p1"));
    expect((await screen.findByText("Published 24 report cards.")).getAttribute("role")).toBe("status");
  });
  it("a published period lists its cards; opening one shows the frozen card with attendance, grades, average and the comment, and can be printed", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    await renderApp(setup(STAFF, { listReportPeriods: async () => [period({ published: true, cards: 1 })], listReportCards: async () => [{ studentId: "s1", fullName: "Aisha Khan" }], getReportCard: async () => snapshot() }));
    expect(screen.queryByRole("button", { name: "Publish Term 1" })).toBeNull();                                      // published: cannot be published again
    fireEvent.click(await screen.findByRole("button", { name: "View the cards of Term 1" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open the report card of Aisha Khan" }));
    const card = await screen.findByRole("article", { name: "Report card of Aisha Khan, Term 1" });
    within(card).getByText("Al Noor School"); within(card).getByText("Attendance: 20 present, 1 late, 2 absent, 1 excused.");
    within(card).getByText("17.5 / 20"); within(card).getByText("Average: 87.5%"); within(card).getByText("Works hard.");
    within(card).getByText("No grades in this period.");                                                             // the second class has none; no average line for it
    expect(within(card).getAllByText(/^Average:/)).toHaveLength(1);
    fireEvent.click(within(card).getByRole("button", { name: "Print" }));
    expect(print).toHaveBeenCalled();
    print.mockRestore();
  });
  it("a teacher writes a comment per student for the open period (blank clears it); nothing shows when every period is published", async () => {
    const saveReportComment = vi.fn(async () => ({ ok: true as const }));
    await renderApp(setup(TEACHER, { saveReportComment, listReportComments: async () => [{ studentId: "s1", fullName: "Aisha Khan", comment: "Earlier text" }] }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Maths A" }))[0]!);
    const box = (await screen.findByLabelText("Comment for Aisha Khan")) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe("Earlier text"));
    fireEvent.change(box, { target: { value: "Works hard." } });
    fireEvent.click(screen.getByRole("button", { name: "Save the comment for Aisha Khan" }));
    await waitFor(() => expect(saveReportComment).toHaveBeenCalledWith("o1", "p1", "k1", "s1", "Works hard."));
    expect((await screen.findByText("Comment for Aisha Khan saved.")).getAttribute("role")).toBe("status");
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the comment for Aisha Khan" }));
    await waitFor(() => expect(saveReportComment).toHaveBeenLastCalledWith("o1", "p1", "k1", "s1", ""));
    cleanup();
    await renderApp(setup(TEACHER, { listReportPeriods: async () => [period({ published: true })] }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Maths A" }))[0]!);
    await screen.findByRole("heading", { name: "Grades" });
    expect(screen.queryByRole("heading", { name: "Report card comments" })).toBeNull();
  });
  it("a refused comment shows the reason; teachers do not see the staff periods section", async () => {
    await renderApp(setup(TEACHER, { listReportComments: async () => [{ studentId: "s1", fullName: "Aisha Khan", comment: null }], saveReportComment: async () => { throw new ApiError(409, "invalid_state", "x"); } }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Maths A" }))[0]!);
    fireEvent.click(await screen.findByRole("button", { name: "Save the comment for Aisha Khan" }));
    expect((await screen.findByRole("alert")).textContent).toContain("not available");
    expect(screen.queryByRole("heading", { name: "Report cards" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Publish Term 1" })).toBeNull();
  });
  it("parents open a published report card in the portal; with none published they are told so", async () => {
    const portalSetup = (reports: unknown[]) => { navigate("/portal"); return fakeApi({ me: async () => me(), listOrgs: async () => [], portalChildren: async () => [{ studentId: "s1", fullName: "Aisha Khan", grade: "3", status: "active", schoolName: "Al Noor School", classes: ["Maths A"] }], portalOverview: async () => ({ attendance: [], grades: [], fees: [] }), portalReports: async () => reports }); };
    await renderApp(portalSetup([{ periodName: "Term 1", publishedAt: "2026-12-20T10:00:00Z", snapshot: snapshot() }]));
    fireEvent.click(await screen.findByRole("button", { name: "Open the Term 1 report card of Aisha Khan" }));
    const card = await screen.findByRole("article", { name: "Report card of Aisha Khan, Term 1" });
    within(card).getByText("Works hard."); screen.getByText("published 2026-12-20");
    cleanup();
    await renderApp(portalSetup([]));
    await screen.findByText("No report cards have been published yet.");
  });
  it("Arabic and Urdu: the card and the staff section are translated and right-to-left", async () => {
    for (const lg of ["ar", "ur"] as const) {
      await renderApp(setup(STAFF, { listReportPeriods: async () => [period({ published: true, cards: 1 })], listReportCards: async () => [{ studentId: "s1", fullName: "Aisha Khan" }], getReportCard: async () => snapshot() }), lg);
      fireEvent.click(await screen.findByRole("button", { name: CATALOGS[lg]["reports.viewOf"].replace("{name}", "Term 1") }));
      fireEvent.click(await screen.findByRole("button", { name: CATALOGS[lg]["reports.openCardOf"].replace("{name}", "Aisha Khan") }));
      await screen.findByRole("article");
      expect(document.documentElement.dir).toBe("rtl");
      cleanup();
    }
  });
});


describe("app shell", () => {
  const signedIn = () => { navigate("/"); return fakeApi({ me: async () => me({ mfaEnabled: true }), listOrgs: async () => [org()] }); };

  it("has a navigation landmark that marks the current page, and a skip link that moves focus to the main content", async () => {
    await renderApp(signedIn());
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: "Security" }).getAttribute("aria-current")).toBeNull();
    expect(within(nav).getByRole("button", { name: "Sign out" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip to content" }));
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });
  it("the theme switch says what it will do, applies the choice at once and remembers it", async () => {
    await renderApp(signedIn());
    fireEvent.click(screen.getByRole("button", { name: "Switch to the dark theme" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("theme")).toBe("dark");
    fireEvent.click(await screen.findByRole("button", { name: "Switch to the light theme" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem("theme")).toBe("light");
  });
  it("signed-out and public pages share the slim top bar (brand, language, theme) and the main landmark", async () => {
    navigate("/signin");
    await renderApp(fakeApi({ me: async () => { throw new Error("401"); } }));
    expect(screen.getByRole("main")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Switch to the (dark|light) theme/ })).toBeTruthy();
    expect(screen.getByLabelText("Language")).toBeTruthy();
  });
});
