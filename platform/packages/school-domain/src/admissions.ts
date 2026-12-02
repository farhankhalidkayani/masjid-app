import type { Pool } from "pg";
import { withUser } from "@platform/db";
import { SchoolNotFoundError } from "./school.ts";

export const APPLICATION_STATUSES = ["new", "contacted", "accepted", "rejected", "enrolled"] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];
export interface Application { id: string; childName: string; dateOfBirth: string | null; grade: string | null; guardianName: string; guardianEmail: string; guardianPhone: string | null; notes: string | null; status: ApplicationStatus; studentId: string | null; createdAt: string }
export interface ApplicationInput { childName: string; dateOfBirth?: string; grade?: string; guardianName: string; guardianEmail: string; guardianPhone?: string; notes?: string }

/** Staff: open or close the public application page of a school (needs a public address name). */
export async function setSchoolAdmissions(pool: Pool, userId: string, orgId: string, schoolId: string, p: { acceptingApplications?: boolean; slug?: string }): Promise<void> {
  const sets: [string, unknown][] = [];
  if (p.slug !== undefined) sets.push(["slug", p.slug]);
  if (p.acceptingApplications !== undefined) sets.push(["accepting_applications", p.acceptingApplications]);
  if (!sets.length) return;
  const n = await withUser(pool, userId, async (c) => (await c.query(`update schools set ${sets.map(([k], i) => `${k} = $${i + 3}`).join(", ")} where id = $1 and org_id = $2`, [schoolId, orgId, ...sets.map(([, v]) => v)])).rowCount);
  if (!n) throw new SchoolNotFoundError();
}

/** Public: the school behind an application page, or null when it is not taking applications. */
export async function publicAdmissions(pool: Pool, slug: string): Promise<{ schoolName: string; lang: "en" | "ar" | "ur" } | null> {
  const r = (await withUser(pool, null, (c) => c.query("select * from public_admissions($1)", [slug]))).rows[0];
  return r ? { schoolName: r.school_name, lang: r.lang } : null;
}
/** Public: submit an application. `created` is false when the same child and guardian email already have an open application. Throws P0002 when closed. */
export async function submitApplication(pool: Pool, slug: string, i: ApplicationInput): Promise<{ id: string; created: boolean; schoolName: string; lang: "en" | "ar" | "ur" }> {
  const r = (await withUser(pool, null, (c) => c.query("select * from submit_application($1,$2,$3,$4,$5,$6,$7,$8)", [slug, i.childName, i.dateOfBirth ?? null, i.grade ?? null, i.guardianName, i.guardianEmail, i.guardianPhone ?? null, i.notes ?? null]))).rows[0];
  return { id: r.application_id, created: r.created, schoolName: r.school_name, lang: r.lang };
}

export function listApplications(pool: Pool, userId: string, orgId: string, status?: ApplicationStatus): Promise<Application[]> {
  return withUser(pool, userId, async (c) => (await c.query(
    `select id, child_name, date_of_birth, grade, guardian_name, guardian_email, guardian_phone, notes, status, student_id, created_at from applications where org_id = $1 ${status ? "and status = $2" : ""} order by created_at desc limit 500`, status ? [orgId, status] : [orgId],
  )).rows.map((r: { id: string; child_name: string; date_of_birth: string | null; grade: string | null; guardian_name: string; guardian_email: string; guardian_phone: string | null; notes: string | null; status: ApplicationStatus; student_id: string | null; created_at: Date }) =>
    ({ id: r.id, childName: r.child_name, dateOfBirth: r.date_of_birth, grade: r.grade, guardianName: r.guardian_name, guardianEmail: r.guardian_email, guardianPhone: r.guardian_phone, notes: r.notes, status: r.status, studentId: r.student_id, createdAt: r.created_at.toISOString() })));
}
export async function setApplicationStatus(pool: Pool, userId: string, applicationId: string, status: Exclude<ApplicationStatus, "enrolled">): Promise<void> {
  await withUser(pool, userId, (c) => c.query("select set_application_status($1,$2)", [applicationId, status]));
}
export async function enrollApplication(pool: Pool, userId: string, applicationId: string, classId?: string): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query("select enroll_application($1,$2) as id", [applicationId, classId ?? null])).rows[0].id as string);
}
