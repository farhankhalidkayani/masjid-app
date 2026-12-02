import type { Pool } from "pg";
import { withUser } from "@platform/db";
import { NotFoundError } from "./repo.ts";

export type MemberStatus = "pending" | "active" | "expired" | "cancelled";
export type CategoryKind = "individual" | "family" | "group";
export type Period = "year" | "month" | "once" | "none";
export type PayMethod = "cash" | "check" | "bank" | "other";

export interface Category { id: string; name: string; kind: CategoryKind; feeCents: number; currency: string; period: Period; active: boolean }
export type CategoryInput = Omit<Category, "id">;
export interface MemberRow {
  id: string; categoryId: string; categoryName: string; fullName: string; email: string | null; phone: string | null; householdSize: number;
  /** What it is today: an active member whose renewal date has passed is shown as expired without any job running. */
  status: MemberStatus; storedStatus: MemberStatus; startedOn: string | null; renewsOn: string | null; notes: string; source: "admin" | "online";
  paidCents: number; lastPaidOn: string | null; createdAt: string;
}
export interface Payment { id: string; amountCents: number; currency: string; paidOn: string; method: PayMethod; reference: string | null; createdAt: string }

const EFFECTIVE = "case when m.status = 'active' and m.renews_on is not null and m.renews_on < current_date then 'expired' else m.status end";
interface CatRow { id: string; name: string; kind: CategoryKind; fee_cents: number; currency: string; period: Period; active: boolean }
const cat = (r: CatRow): Category => ({ id: r.id, name: r.name, kind: r.kind, feeCents: r.fee_cents, currency: r.currency, period: r.period, active: r.active });
const date = (d: string | null) => d;

export function listCategories(pool: Pool, userId: string, orgId: string): Promise<Category[]> {
  return withUser(pool, userId, async (c) => (await c.query("select * from membership_categories where org_id = $1 order by active desc, name", [orgId])).rows.map(cat));
}
export function createCategory(pool: Pool, userId: string, orgId: string, i: CategoryInput): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query(
    "insert into membership_categories (org_id, name, kind, fee_cents, currency, period, active, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id",
    [orgId, i.name, i.kind, i.feeCents, i.currency, i.period, i.active, userId])).rows[0].id);
}
export async function updateCategory(pool: Pool, userId: string, orgId: string, id: string, p: Partial<CategoryInput>): Promise<void> {
  const map: Record<string, string> = { name: "name", kind: "kind", feeCents: "fee_cents", currency: "currency", period: "period", active: "active" };
  const sets = Object.entries(p).filter(([k, v]) => k in map && v !== undefined);
  if (!sets.length) return;
  const n = await withUser(pool, userId, async (c) => (await c.query(`update membership_categories set ${sets.map(([k], i) => `${map[k]} = $${i + 3}`).join(", ")} where id = $1 and org_id = $2`, [id, orgId, ...sets.map(([, v]) => v)])).rowCount);
  if (!n) throw new NotFoundError("category");
}

export interface MemberFilter { status?: MemberStatus; q?: string; expiringInDays?: number }

/** Members of an org with their effective status and payment totals. Search matches name or email (wildcards in the text are literal). */
export function listMemberRecords(pool: Pool, userId: string, orgId: string, f: MemberFilter = {}): Promise<MemberRow[]> {
  return withUser(pool, userId, async (c) => {
    const where = ["m.org_id = $1"], params: unknown[] = [orgId];
    if (f.q) { params.push(`%${f.q.replace(/[\\%_]/g, "\\$&")}%`); where.push(`(m.full_name ilike $${params.length} or m.email ilike $${params.length})`); }
    if (f.status) { params.push(f.status); where.push(`${EFFECTIVE} = $${params.length}`); }
    if (f.expiringInDays !== undefined) { params.push(f.expiringInDays); where.push(`m.status = 'active' and m.renews_on between current_date and current_date + $${params.length}::int`); }
    const rows = (await c.query(
      `select m.*, ${EFFECTIVE} as eff, c.name as category_name,
              coalesce((select sum(amount_cents) from member_payments p where p.member_id = m.id), 0)::int as paid_cents,
              (select max(paid_on) from member_payments p where p.member_id = m.id) as last_paid
         from member_records m join membership_categories c on c.id = m.category_id
        where ${where.join(" and ")} order by m.created_at desc limit 200`, params)).rows;
    interface Row { id: string; category_id: string; category_name: string; full_name: string; email: string | null; phone: string | null; household_size: number; eff: MemberStatus; status: MemberStatus;
      started_on: string | null; renews_on: string | null; notes: string; source: "admin" | "online"; paid_cents: number; last_paid: string | null; created_at: Date }
    return rows.map((r: Row): MemberRow => ({
      id: r.id, categoryId: r.category_id, categoryName: r.category_name, fullName: r.full_name, email: r.email, phone: r.phone, householdSize: r.household_size,
      status: r.eff, storedStatus: r.status, startedOn: date(r.started_on), renewsOn: date(r.renews_on), notes: r.notes, source: r.source,
      paidCents: r.paid_cents, lastPaidOn: date(r.last_paid), createdAt: r.created_at.toISOString(),
    }));
  });
}

export interface MemberInput { categoryId: string; fullName: string; email?: string; phone?: string; householdSize?: number; notes?: string; renewsOn?: string }
/** Admin-entered members start active. Applications from the public form start pending. */
export function createMemberRecord(pool: Pool, userId: string, orgId: string, i: MemberInput): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query("select create_member($1,$2,$3,$4,$5,$6,$7,$8) as id",
    [orgId, i.categoryId, i.fullName, i.email ?? null, i.phone ?? null, i.householdSize ?? 1, i.notes ?? "", i.renewsOn ?? null])).rows[0].id);
}
export async function updateMemberRecord(pool: Pool, userId: string, orgId: string, id: string, p: Partial<Omit<MemberInput, "renewsOn">>): Promise<void> {
  const map: Record<string, string> = { categoryId: "category_id", fullName: "full_name", email: "email", phone: "phone", householdSize: "household_size", notes: "notes" };
  const entries = Object.entries(p).filter(([k, v]) => k in map && v !== undefined).map(([k, v]) => [k, k === "email" ? (v ? String(v).toLowerCase() : null) : k === "phone" ? (v || null) : v] as const);
  if (!entries.length) return;
  const n = await withUser(pool, userId, async (c) => (await c.query(`update member_records set ${entries.map(([k], i) => `${map[k]} = $${i + 3}`).join(", ")} where id = $1 and org_id = $2`, [id, orgId, ...entries.map(([, v]) => v)])).rowCount);
  if (!n) throw new NotFoundError("member");
}
export const approveMember = (pool: Pool, userId: string, orgId: string, id: string, renewsOn?: string) => withUser(pool, userId, (c) => c.query("select approve_member($1,$2,$3)", [orgId, id, renewsOn ?? null])).then(() => undefined);
export const renewMember = (pool: Pool, userId: string, orgId: string, id: string, renewsOn: string) => withUser(pool, userId, (c) => c.query("select renew_member($1,$2,$3)", [orgId, id, renewsOn])).then(() => undefined);
export const cancelMember = (pool: Pool, userId: string, orgId: string, id: string) => withUser(pool, userId, (c) => c.query("select cancel_member($1,$2)", [orgId, id])).then(() => undefined);

export async function addPayment(pool: Pool, userId: string, orgId: string, memberId: string, p: { amountCents: number; currency?: string; paidOn?: string; method: PayMethod; reference?: string }): Promise<string> {
  return withUser(pool, userId, async (c) => {
    if (!(await c.query("select 1 from member_records where id = $1 and org_id = $2", [memberId, orgId])).rowCount) throw new NotFoundError("member");
    return (await c.query("insert into member_payments (org_id, member_id, amount_cents, currency, paid_on, method, reference, created_by) values ($1,$2,$3,$4,coalesce($5::date, current_date),$6,$7,$8) returning id",
      [orgId, memberId, p.amountCents, p.currency ?? "USD", p.paidOn ?? null, p.method, p.reference ?? null, userId])).rows[0].id;
  });
}
export function listPayments(pool: Pool, userId: string, orgId: string, memberId: string): Promise<Payment[]> {
  return withUser(pool, userId, async (c) => (await c.query("select * from member_payments where org_id = $1 and member_id = $2 order by paid_on desc, created_at desc", [orgId, memberId])).rows
    .map((r: { id: string; amount_cents: number; currency: string; paid_on: string; method: PayMethod; reference: string | null; created_at: Date }) => ({ id: r.id, amountCents: r.amount_cents, currency: r.currency, paidOn: date(r.paid_on)!, method: r.method, reference: r.reference, createdAt: r.created_at.toISOString() })));
}

/** Audit that an export happened (who, when, how many): exports of personal data are always on record. */
export async function recordExport(pool: Pool, userId: string, orgId: string, count: number): Promise<void> {
  await withUser(pool, userId, (c) => c.query("insert into audit_log (org_id, actor_id, action, entity, data) values ($1,$2,'member.export','member',$3)", [orgId, userId, JSON.stringify({ rows: count })]));
}

export const publicCategories = async (pool: Pool, slug: string): Promise<Omit<Category, "active">[] | null> => {
  if (!(await withUser(pool, null, (c) => c.query("select 1 from public_masjid($1)", [slug]))).rowCount) return null; // RLS hides masjids from anonymous readers: use the public function
  return (await withUser(pool, null, (c) => c.query("select * from public_membership_categories($1)", [slug]))).rows.map((r: Omit<CatRow, "active">) => ({ id: r.id, name: r.name, kind: r.kind, feeCents: r.fee_cents, currency: r.currency, period: r.period }));
};
export async function publicSignup(pool: Pool, slug: string, i: { categoryId: string; fullName: string; email?: string; phone?: string; householdSize?: number }): Promise<void> {
  await withUser(pool, null, (c) => c.query("select public_membership_signup($1,$2,$3,$4,$5,$6)", [slug, i.categoryId, i.fullName, i.email ?? null, i.phone ?? null, i.householdSize ?? 1]));
}

/** CSV for spreadsheets. Cells starting with = + - @ (or a tab/CR) are prefixed with ' so a hostile name cannot run as a formula. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function membersCsv(rows: MemberRow[]): string {
  const head = ["Name", "Email", "Phone", "Category", "Household", "Status", "Started", "Renews", "Paid (cents)", "Last payment", "Source", "Notes"];
  return [head, ...rows.map((m) => [m.fullName, m.email, m.phone, m.categoryName, m.householdSize, m.status, m.startedOn, m.renewsOn, m.paidCents, m.lastPaidOn, m.source, m.notes])]
    .map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
