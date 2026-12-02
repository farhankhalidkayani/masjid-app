import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { withUser } from "@platform/db";
import { csvCell, SchoolNotFoundError } from "./school.ts";

export const FEE_METHODS = ["cash", "check", "bank", "card", "other"] as const;
export type FeeMethod = (typeof FEE_METHODS)[number];
export const CHARGE_STATUSES = ["open", "overdue", "paid", "void"] as const;
export type ChargeStatus = (typeof CHARGE_STATUSES)[number];

export interface Charge { id: string; studentId: string; studentName: string; description: string; amountCents: number; currency: string; dueOn: string; paidCents: number; balanceCents: number; status: ChargeStatus }
export interface PublicCharge { chargeId: string; schoolName: string; studentName: string; description: string; amountCents: number; currency: string; dueOn: string; balanceCents: number }

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
interface Row { id: string; student_id: string; full_name: string; description: string; amount_cents: number; currency: string; due_on: string; paid: number; status: ChargeStatus }
const charge = (r: Row): Charge => ({ id: r.id, studentId: r.student_id, studentName: r.full_name, description: r.description, amountCents: r.amount_cents, currency: r.currency, dueOn: r.due_on, paidCents: r.paid, balanceCents: r.status === "void" ? 0 : r.amount_cents - r.paid, status: r.status });

export function listCharges(pool: Pool, userId: string, orgId: string, f: { studentId?: string; classId?: string; status?: ChargeStatus } = {}): Promise<Charge[]> {
  return withUser(pool, userId, async (c) => {
    const where = ["c.org_id = $1"], params: unknown[] = [orgId];
    if (f.studentId) { params.push(f.studentId); where.push(`c.student_id = $${params.length}`); }
    if (f.classId) { params.push(f.classId); where.push(`c.student_id in (select student_id from class_students where class_id = $${params.length})`); }
    const sql = `select * from (
        select c.id, c.student_id, s.full_name, c.description, c.amount_cents, c.currency, c.due_on, c.due_on as d,
               coalesce((select sum(p.amount_cents) from charge_payments p where p.charge_id = c.id), 0)::int as paid,
               case when c.voided_at is not null then 'void'
                    when coalesce((select sum(p.amount_cents) from charge_payments p where p.charge_id = c.id), 0) >= c.amount_cents then 'paid'
                    when c.due_on < current_date then 'overdue' else 'open' end as status
          from charges c join students s on s.id = c.student_id where ${where.join(" and ")}) x
        ${f.status ? `where status = $${params.push(f.status)}` : ""} order by d, full_name limit 500`;
    return (await c.query(sql, params)).rows.map(charge);
  });
}

/** Bills each listed student, or every active student enrolled in `classId`. Returns how many charges were created. */
export function createCharges(pool: Pool, userId: string, orgId: string, i: { studentIds?: string[]; classId?: string; description: string; amountCents: number; currency?: string; dueOn: string }): Promise<number> {
  return withUser(pool, userId, async (c) => {
    let ids = i.studentIds ?? [];
    if (i.classId) {
      ids = (await c.query("select s.id from class_students cs join students s on s.id = cs.student_id where cs.class_id = $1 and cs.org_id = $2 and s.status = 'active'", [i.classId, orgId])).rows.map((r: { id: string }) => r.id);
      if (!ids.length) throw new SchoolNotFoundError();
    }
    return (await c.query("select create_charges($1,$2::uuid[],$3,$4,$5,$6) as n", [orgId, ids, i.description, i.amountCents, i.currency ?? null, i.dueOn])).rows[0].n as number;
  });
}

export async function recordPayment(pool: Pool, userId: string, chargeId: string, p: { amountCents: number; method: FeeMethod; paidOn: string; note?: string }): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query("select record_charge_payment($1,$2,$3,$4,$5) as r", [chargeId, p.amountCents, p.method, p.paidOn, p.note ?? null])).rows[0].r as string);
}
export async function voidCharge(pool: Pool, userId: string, chargeId: string): Promise<void> {
  await withUser(pool, userId, (c) => c.query("select void_charge($1)", [chargeId]));
}

/** Issues (replacing any earlier) the private pay link token for a charge and returns what is needed to email it. Only the token's hash is stored. */
export async function createPayLink(pool: Pool, userId: string, orgId: string, chargeId: string): Promise<{ token: string; studentName: string; schoolName: string; description: string; amountCents: number; balanceCents: number; currency: string; dueOn: string; emails: string[] }> {
  const token = randomBytes(32).toString("base64url");
  return withUser(pool, userId, async (c) => {
    const row = (await c.query(
      `select c.description, c.amount_cents, c.currency, c.due_on, s.full_name, sc.name as school, s.id as sid,
              coalesce((select sum(p.amount_cents) from charge_payments p where p.charge_id = c.id), 0)::int as paid
         from charges c join students s on s.id = c.student_id join schools sc on sc.id = s.school_id where c.id = $1 and c.org_id = $2`, [chargeId, orgId])).rows[0];
    if (!row) throw new SchoolNotFoundError();
    await c.query("select issue_pay_token($1,$2)", [chargeId, hashToken(token)]);
    const emails = (await c.query("select distinct email from guardians where student_id = $1 and email is not null order by 1", [row.sid])).rows.map((r: { email: string }) => r.email);
    return { token, studentName: row.full_name, schoolName: row.school, description: row.description, amountCents: row.amount_cents, balanceCents: row.amount_cents - row.paid, currency: row.currency, dueOn: row.due_on, emails };
  });
}

/** The public pay page's data, by secret token. Null for unknown or void. */
export async function publicCharge(pool: Pool, token: string): Promise<PublicCharge | null> {
  const r = (await withUser(pool, null, (c) => c.query("select * from public_charge($1)", [hashToken(token)]))).rows[0];
  return r ? { chargeId: r.charge_id, schoolName: r.school_name, studentName: r.student_name, description: r.description, amountCents: r.amount_cents, currency: r.currency, dueOn: r.due_on, balanceCents: r.balance_cents } : null;
}

export async function recordOnlineChargePayment(pool: Pool, p: { chargeId: string; amountCents: number; ref: string }): Promise<string> {
  return (await withUser(pool, null, (c) => c.query("select record_online_charge_payment($1,$2,$3) as r", [p.chargeId, p.amountCents, p.ref]))).rows[0].r as string;
}
export async function recordOnlineChargeRefund(pool: Pool, p: { chargeId: string; stripeChargeId: string; totalRefundedCents: number }): Promise<number> {
  return (await withUser(pool, null, (c) => c.query("select record_online_charge_refund($1,$2,$3) as r", [p.chargeId, p.stripeChargeId, p.totalRefundedCents]))).rows[0].r as number;
}

export function chargesCsv(rows: Charge[]): string {
  return [["Student", "Description", "Currency", "Amount (cents)", "Paid (cents)", "Balance (cents)", "Due", "Status"], ...rows.map((r) => [r.studentName, r.description, r.currency, r.amountCents, r.paidCents, r.balanceCents, r.dueOn, r.status])]
    .map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
export async function recordFeeExport(pool: Pool, userId: string, orgId: string, rows: number): Promise<void> {
  await withUser(pool, userId, (c) => c.query("insert into audit_log (org_id, actor_id, action, entity, data) values ($1,$2,'fees.export','charge',$3)", [orgId, userId, JSON.stringify({ rows })]));
}

export interface FeeReminder { chargeId: string; token: string; studentName: string; schoolName: string; lang: "en" | "ar" | "ur"; description: string; balanceCents: number; currency: string; dueOn: string; emails: string[] }
/** Atomically claims overdue charges to remind (each at most once a week) and issues each a fresh pay link. `orgId` null = the scheduled job (no user); otherwise staff "send now". */
export async function claimFeeReminders(pool: Pool, userId: string | null, orgId: string | null, limit = 100): Promise<FeeReminder[]> {
  return withUser(pool, userId, async (c) => (await c.query("select * from claim_fee_reminders($1,$2)", [orgId, limit])).rows
    .map((r: { charge_id: string; token: string; student_name: string; school_name: string; lang: FeeReminder["lang"]; description: string; balance_cents: number; currency: string; due_on: string; emails: string[] }) =>
      ({ chargeId: r.charge_id, token: r.token, studentName: r.student_name, schoolName: r.school_name, lang: r.lang, description: r.description, balanceCents: r.balance_cents, currency: r.currency, dueOn: r.due_on, emails: r.emails })));
}
export async function releaseFeeReminders(pool: Pool, userId: string | null, ids: string[]): Promise<void> {
  await withUser(pool, userId, (c) => c.query("select release_fee_reminders($1::uuid[])", [ids]));
}
