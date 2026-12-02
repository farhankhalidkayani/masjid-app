import type { Pool } from "pg";
import { withUser } from "@platform/db";
import { csvCell } from "./membership.ts";
import { NotFoundError } from "./repo.ts";

export const FUNDS = ["general", "zakat", "sadaqah", "ramadan", "construction", "emergency", "other"] as const;
export type Fund = (typeof FUNDS)[number];
export const DONATION_METHODS = ["cash", "check", "bank", "card", "other"] as const;
export type DonationMethod = (typeof DONATION_METHODS)[number];

export interface Campaign { id: string; name: string; goalCents: number | null; fund: Fund; startsOn: string | null; endsOn: string | null; active: boolean; raisedCents: number; donations: number }
export type CampaignInput = { name: string; goalCents?: number | null; fund?: Fund; startsOn?: string | null; endsOn?: string | null; active?: boolean };
export interface Donation {
  id: string; campaignId: string | null; campaignName: string | null; fund: Fund; amountCents: number; currency: string; donatedOn: string; method: DonationMethod;
  donorName: string | null; donorEmail: string | null; anonymous: boolean; note: string | null; receiptNo: string; createdAt: string;
}
export interface DonationInput { campaignId?: string; fund?: Fund; amountCents: number; currency?: string; donatedOn?: string; method: DonationMethod; donorName?: string; donorEmail?: string; anonymous?: boolean; note?: string }
export interface DonationFilter { fund?: Fund; campaignId?: string; year?: number; q?: string }

interface CampRow { id: string; name: string; goal_cents: number | null; fund: Fund; starts_on: string | null; ends_on: string | null; active: boolean; raised?: string | number | null; n?: string | number | null }
interface DonationRow { id: string; campaign_id: string | null; campaign_name: string | null; fund: Fund; amount_cents: number; currency: string; donated_on: string; method: DonationMethod; donor_name: string | null; donor_email: string | null; anonymous: boolean; note: string | null; receipt_no: string; created_at: Date }
const camp = (r: CampRow): Campaign => ({ id: r.id, name: r.name, goalCents: r.goal_cents, fund: r.fund, startsOn: r.starts_on, endsOn: r.ends_on, active: r.active, raisedCents: Number(r.raised ?? 0), donations: Number(r.n ?? 0) });

export function listCampaigns(pool: Pool, userId: string, orgId: string): Promise<Campaign[]> {
  return withUser(pool, userId, async (c) => (await c.query(
    `select c.*, coalesce((select sum(amount_cents) from donations d where d.campaign_id = c.id), 0) as raised, (select count(*) from donations d where d.campaign_id = c.id) as n
       from campaigns c where c.org_id = $1 order by c.active desc, c.name`, [orgId])).rows.map(camp));
}
export function createCampaign(pool: Pool, userId: string, orgId: string, i: CampaignInput): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query("insert into campaigns (org_id, name, goal_cents, fund, starts_on, ends_on, active, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id",
    [orgId, i.name, i.goalCents ?? null, i.fund ?? "general", i.startsOn ?? null, i.endsOn ?? null, i.active ?? true, userId])).rows[0].id);
}
export async function updateCampaign(pool: Pool, userId: string, orgId: string, id: string, p: Partial<CampaignInput>): Promise<void> {
  const map: Record<string, string> = { name: "name", goalCents: "goal_cents", fund: "fund", startsOn: "starts_on", endsOn: "ends_on", active: "active" };
  const sets = Object.entries(p).filter(([k, v]) => k in map && v !== undefined);
  if (!sets.length) return;
  const n = await withUser(pool, userId, async (c) => (await c.query(`update campaigns set ${sets.map(([k], i) => `${map[k]} = $${i + 3}`).join(", ")} where id = $1 and org_id = $2`, [id, orgId, ...sets.map(([, v]) => v)])).rowCount);
  if (!n) throw new NotFoundError("campaign");
}

/** Records a gift (or, with a negative amount, a refund) and returns its receipt number. Receipt numbers are sequential and gap-free per org per year. */
export async function recordDonation(pool: Pool, userId: string, orgId: string, d: DonationInput): Promise<{ id: string; receiptNo: string }> {
  const today = new Date().toISOString().slice(0, 10);
  const r = (await withUser(pool, userId, (c) => c.query("select * from record_donation($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
    [orgId, d.campaignId ?? null, d.fund ?? null, d.amountCents, d.currency ?? "USD", d.donatedOn ?? today, d.method, d.donorName ?? null, d.donorEmail ?? null, d.anonymous ?? false, d.note ?? null]))).rows[0];
  return { id: r.id, receiptNo: r.receipt_no };
}

export function listDonations(pool: Pool, userId: string, orgId: string, f: DonationFilter = {}): Promise<Donation[]> {
  return withUser(pool, userId, async (c) => {
    const where = ["d.org_id = $1"], params: unknown[] = [orgId];
    if (f.fund) { params.push(f.fund); where.push(`d.fund = $${params.length}`); }
    if (f.campaignId) { params.push(f.campaignId); where.push(`d.campaign_id = $${params.length}`); }
    if (f.year) { params.push(f.year); where.push(`extract(year from d.donated_on) = $${params.length}`); }
    if (f.q) { params.push(`%${f.q.replace(/[\\%_]/g, "\\$&")}%`); where.push(`(d.donor_name ilike $${params.length} or d.donor_email ilike $${params.length} or d.receipt_no ilike $${params.length})`); }
    return (await c.query(`select d.*, c.name as campaign_name from donations d left join campaigns c on c.id = d.campaign_id where ${where.join(" and ")} order by d.donated_on desc, d.receipt_no desc limit 200`, params)).rows.map((r: DonationRow): Donation => ({
      id: r.id, campaignId: r.campaign_id, campaignName: r.campaign_name, fund: r.fund, amountCents: r.amount_cents, currency: r.currency, donatedOn: r.donated_on, method: r.method,
      donorName: r.donor_name, donorEmail: r.donor_email, anonymous: r.anonymous, note: r.note, receiptNo: r.receipt_no, createdAt: r.created_at.toISOString(),
    }));
  });
}

export interface Summary { year: number; totalCents: number; gifts: number; byFund: { fund: Fund; totalCents: number; gifts: number }[]; byMonth: { month: number; totalCents: number }[]; donors: number; averageGiftCents: number }

/** Totals for a calendar year. Refunds (negative rows) reduce the totals; the average counts positive gifts only. */
export function summarize(pool: Pool, userId: string, orgId: string, year: number): Promise<Summary> {
  return withUser(pool, userId, async (c) => {
    const where = "org_id = $1 and extract(year from donated_on) = $2";
    const byFund = (await c.query(`select fund, sum(amount_cents)::int as t, count(*)::int as n from donations where ${where} group by fund order by fund`, [orgId, year])).rows;
    const byMonth = (await c.query(`select extract(month from donated_on)::int as m, sum(amount_cents)::int as t from donations where ${where} group by 1 order by 1`, [orgId, year])).rows;
    const x = (await c.query(`select coalesce(sum(amount_cents),0)::int as t, count(*)::int as n, count(distinct donor_email)::int as donors, coalesce(round(avg(amount_cents) filter (where amount_cents > 0)),0)::int as avg from donations where ${where}`, [orgId, year])).rows[0];
    return { year, totalCents: x.t, gifts: x.n, donors: x.donors, averageGiftCents: x.avg, byFund: byFund.map((r: { fund: Fund; t: number; n: number }) => ({ fund: r.fund, totalCents: r.t, gifts: r.n })), byMonth: byMonth.map((r: { m: number; t: number }) => ({ month: r.m, totalCents: r.t })) };
  });
}

export interface Statement { donorEmail: string; donorName: string | null; totalCents: number; gifts: number; firstOn: string; lastOn: string }
/** One line per donor (by email) for a year: what year-end tax statements are built from. Donors whose refunds cancel their gifts are left out. */
export function donorStatements(pool: Pool, userId: string, orgId: string, year: number): Promise<Statement[]> {
  return withUser(pool, userId, async (c) => (await c.query(
    `select donor_email, max(donor_name) as name, sum(amount_cents)::int as t, count(*)::int as n, min(donated_on) as first, max(donated_on) as last
       from donations where org_id = $1 and extract(year from donated_on) = $2 and donor_email is not null
      group by donor_email having sum(amount_cents) > 0 order by donor_email`, [orgId, year])).rows
    .map((r: { donor_email: string; name: string | null; t: number; n: number; first: string; last: string }): Statement => ({ donorEmail: r.donor_email, donorName: r.name, totalCents: r.t, gifts: r.n, firstOn: r.first, lastOn: r.last })));
}
const dollars = (c: number) => (c / 100).toFixed(2);
export function statementsCsv(rows: Statement[]): string {
  return [["Donor", "Email", "Total", "Gifts", "First gift", "Last gift"], ...rows.map((s) => [s.donorName, s.donorEmail, dollars(s.totalCents), s.gifts, s.firstOn, s.lastOn])].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
export function donationsCsv(rows: Donation[]): string {
  return [["Receipt", "Date", "Amount", "Currency", "Fund", "Campaign", "Method", "Donor", "Email", "Note"], ...rows.map((d) => [d.receiptNo, d.donatedOn, dollars(d.amountCents), d.currency, d.fund, d.campaignName, d.method, d.donorName, d.donorEmail, d.note])]
    .map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
export async function recordDonationExport(pool: Pool, userId: string, orgId: string, kind: string, rows: number): Promise<void> {
  await withUser(pool, userId, (c) => c.query("insert into audit_log (org_id, actor_id, action, entity, data) values ($1,$2,'donation.export','donation',$3)", [orgId, userId, JSON.stringify({ kind, rows })]));
}

export async function publicCampaigns(pool: Pool, slug: string): Promise<{ id: string; name: string; goalCents: number | null; raisedCents: number; percent: number | null; endsOn: string | null }[] | null> {
  if (!(await withUser(pool, null, (c) => c.query("select 1 from public_masjid($1)", [slug]))).rowCount) return null;
  return (await withUser(pool, null, (c) => c.query("select * from public_campaigns($1)", [slug]))).rows.map((r: { id: string; name: string; goal_cents: number | null; raised_cents: string | number; ends_on: string | null }) => ({
    id: r.id, name: r.name, goalCents: r.goal_cents, raisedCents: Number(r.raised_cents), endsOn: r.ends_on,
    percent: r.goal_cents ? Math.max(0, Math.min(100, Math.floor((Number(r.raised_cents) * 100) / r.goal_cents))) : null,
  }));
}

/** A paid online gift (called only after the processor's webhook signature has been verified). Idempotent per `ref`: returns the receipt. */
export async function recordOnlineDonation(pool: Pool, g: { campaignId: string; amountCents: number; currency: string; donorName?: string; donorEmail?: string; ref: string }): Promise<string> {
  return (await withUser(pool, null, (c) => c.query("select record_online_donation($1,$2,$3,$4,$5,$6) as r", [g.campaignId, g.amountCents, g.currency, g.donorName ?? null, g.donorEmail ?? null, g.ref]))).rows[0].r as string;
}
/** Records the not-yet-recorded part of a charge's refunds (`totalRefundedCents` is the running total). Returns the cents newly refunded. */
export async function recordOnlineRefund(pool: Pool, r: { campaignId: string; chargeId: string; totalRefundedCents: number; currency: string }): Promise<number> {
  return (await withUser(pool, null, (c) => c.query("select record_online_refund($1,$2,$3,$4) as r", [r.campaignId, r.chargeId, r.totalRefundedCents, r.currency]))).rows[0].r as number;
}
