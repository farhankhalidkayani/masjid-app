import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { withUser } from "@platform/db";

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const INVITE_TTL_SECS = 14 * 24 * 3600;

export interface PortalChild { studentId: string; fullName: string; grade: string | null; status: string; schoolName: string; classes: string[] }
export interface PortalOverview {
  attendance: { date: string; status: "present" | "absent" | "late" | "excused"; class: string; note: string | null }[];
  grades: { title: string; class: string; heldOn: string; score: number; max: number }[];
  fees: { id: string; description: string; amountCents: number; currency: string; dueOn: string; paidCents: number; status: "open" | "overdue" | "paid" | "void" }[];
}

/** Staff invite a guardian to the portal. Returns the one-time token (for the email) and what the email needs. Only the hash is stored. */
export async function invitePortalGuardian(pool: Pool, userId: string, guardianId: string): Promise<{ token: string; email: string; studentName: string; schoolName: string }> {
  const token = randomBytes(32).toString("base64url");
  const r = (await withUser(pool, userId, (c) => c.query("select * from create_portal_invite($1,$2,$3)", [guardianId, hashToken(token), INVITE_TTL_SECS]))).rows[0];
  return { token, email: r.email, studentName: r.student_name, schoolName: r.school_name };
}
export async function revokePortalAccess(pool: Pool, userId: string, guardianId: string): Promise<void> {
  await withUser(pool, userId, (c) => c.query("select revoke_portal_access($1)", [guardianId]));
}
/** The signed-in parent redeems the emailed token. Returns how many children were linked. Throws P0002 for every kind of failure. */
export async function acceptPortalInvite(pool: Pool, userId: string, token: string): Promise<number> {
  return withUser(pool, userId, async (c) => (await c.query("select accept_portal_invite($1) as n", [hashToken(token)])).rows[0].n as number);
}

export async function portalChildren(pool: Pool, userId: string): Promise<PortalChild[]> {
  return withUser(pool, userId, async (c) => (await c.query("select * from portal_children()")).rows
    .map((r: { student_id: string; full_name: string; grade: string | null; status: string; school_name: string; classes: string[] }) => ({ studentId: r.student_id, fullName: r.full_name, grade: r.grade, status: r.status, schoolName: r.school_name, classes: r.classes })));
}
export async function portalOverview(pool: Pool, userId: string, studentId: string): Promise<PortalOverview> {
  return withUser(pool, userId, async (c) => {
    const o = (await c.query("select portal_overview($1) as o", [studentId])).rows[0].o as PortalOverview & { grades: { score: string | number; max: string | number }[] };
    return { ...o, grades: o.grades.map((g) => ({ ...g, score: Number(g.score), max: Number(g.max) })) } as PortalOverview;
  });
}
/** The open balance of one of the caller's children's charges (for paying from the portal); null when not theirs or void. */
export async function portalCharge(pool: Pool, userId: string, chargeId: string): Promise<{ chargeId: string; studentName: string; description: string; balanceCents: number; currency: string } | null> {
  const r = (await withUser(pool, userId, (c) => c.query("select * from portal_charge($1)", [chargeId]))).rows[0];
  return r ? { chargeId: r.charge_id, studentName: r.student_name, description: r.description, balanceCents: r.balance_cents, currency: r.currency } : null;
}
