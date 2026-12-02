import type { Pool } from "pg";
import { withUser } from "@platform/db";

export const ATTENDANCE_STATUSES = ["present", "absent", "late", "excused"] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];
export const STUDENT_STATUSES = ["active", "withdrawn"] as const;
export type StudentStatus = (typeof STUDENT_STATUSES)[number];

export class SchoolNotFoundError extends Error { constructor() { super("not found"); this.name = "SchoolNotFoundError"; } }

export interface School { id: string; name: string; notifyAbsent: boolean; notifyLang: "en" | "ar" | "ur"; remindOverdue: boolean; slug: string | null; acceptingApplications: boolean }
export interface Student { id: string; schoolId: string; fullName: string; dateOfBirth: string | null; grade: string | null; status: StudentStatus }
export interface StudentInput { schoolId: string; fullName: string; dateOfBirth?: string | null; grade?: string | null }
export interface Guardian { id: string; fullName: string; relationship: string | null; phone: string | null; email: string | null; isPrimary: boolean; portal: "none" | "invited" | "linked" }
export interface GuardianInput { fullName: string; relationship?: string | null; phone?: string | null; email?: string | null; isPrimary?: boolean }
export interface Klass { id: string; schoolId: string; name: string; active: boolean; students: number }
export interface RosterEntry { studentId: string; fullName: string; grade: string | null; status: AttendanceStatus | null; note: string | null }
export interface Mark { studentId: string; status: AttendanceStatus; note?: string | null }
export interface SummaryRow { studentId: string; fullName: string; present: number; absent: number; late: number; excused: number; marked: number; ratePercent: number | null }

interface StudentRow { id: string; school_id: string; full_name: string; date_of_birth: string | null; grade: string | null; status: StudentStatus }
const student = (r: StudentRow): Student => ({ id: r.id, schoolId: r.school_id, fullName: r.full_name, dateOfBirth: r.date_of_birth, grade: r.grade, status: r.status });
const COLS = "id, school_id, full_name, date_of_birth, grade, status";

// ---- schools -------------------------------------------------------------------------------------------------------------------
export function listSchools(pool: Pool, userId: string, orgId: string): Promise<School[]> {
  return withUser(pool, userId, async (c) => (await c.query("select id, name, notify_absent, notify_lang, remind_overdue, slug, accepting_applications from schools where org_id = $1 order by name", [orgId])).rows
    .map((r: { id: string; name: string; notify_absent: boolean; notify_lang: School["notifyLang"]; remind_overdue: boolean; slug: string | null; accepting_applications: boolean }) => ({ id: r.id, name: r.name, notifyAbsent: r.notify_absent, notifyLang: r.notify_lang, remindOverdue: r.remind_overdue, slug: r.slug, acceptingApplications: r.accepting_applications })));
}
export function createSchool(pool: Pool, userId: string, orgId: string, name: string): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query("insert into schools (org_id, name, created_by) values ($1,$2,$3) returning id", [orgId, name, userId])).rows[0].id as string);
}

// ---- students and guardians ----------------------------------------------------------------------------------------------------
export function createStudent(pool: Pool, userId: string, orgId: string, s: StudentInput): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query(
    "insert into students (org_id, school_id, full_name, date_of_birth, grade, created_by) values ($1,$2,$3,$4,$5,$6) returning id",
    [orgId, s.schoolId, s.fullName.trim(), s.dateOfBirth ?? null, s.grade?.trim() || null, userId])).rows[0].id as string);
}

export function listStudents(pool: Pool, userId: string, orgId: string, f: { schoolId?: string; status?: StudentStatus; q?: string; classId?: string } = {}): Promise<Student[]> {
  return withUser(pool, userId, async (c) => {
    const where = ["s.org_id = $1"], params: unknown[] = [orgId];
    if (f.schoolId) { params.push(f.schoolId); where.push(`s.school_id = $${params.length}`); }
    if (f.status) { params.push(f.status); where.push(`s.status = $${params.length}`); }
    if (f.classId) { params.push(f.classId); where.push(`s.id in (select student_id from class_students where class_id = $${params.length})`); }
    if (f.q) { params.push(`%${f.q.replace(/[\\%_]/g, "\\$&")}%`); where.push(`s.full_name ilike $${params.length}`); }
    return (await c.query(`select ${COLS.replace(/(\w+)/g, "s.$1")} from students s where ${where.join(" and ")} order by s.full_name limit 500`, params)).rows.map(student);
  });
}

export async function getStudent(pool: Pool, userId: string, orgId: string, id: string): Promise<{ student: Student; guardians: Guardian[]; classes: { id: string; name: string }[] }> {
  return withUser(pool, userId, async (c) => {
    const s = (await c.query(`select ${COLS} from students where id = $1 and org_id = $2`, [id, orgId])).rows[0];
    if (!s) throw new SchoolNotFoundError();
    const g = (await c.query("select g.id, g.full_name, g.relationship, g.phone, g.email, g.is_primary, exists (select 1 from portal_links l where l.guardian_id = g.id) as linked, exists (select 1 from portal_invites i where i.guardian_id = g.id and i.accepted_at is null and i.expires_at > now()) as invited from guardians g where g.student_id = $1 order by g.is_primary desc, g.full_name", [id])).rows;
    const k = (await c.query("select k.id, k.name from class_students cs join classes k on k.id = cs.class_id where cs.student_id = $1 order by k.name", [id])).rows;
    return {
      student: student(s),
      guardians: g.map((r: { id: string; full_name: string; relationship: string | null; phone: string | null; email: string | null; is_primary: boolean; linked: boolean; invited: boolean }) => ({ id: r.id, fullName: r.full_name, relationship: r.relationship, phone: r.phone, email: r.email, isPrimary: r.is_primary, portal: r.linked ? "linked" as const : r.invited ? "invited" as const : "none" as const })),
      classes: k as { id: string; name: string }[],
    };
  });
}

export async function updateStudent(pool: Pool, userId: string, orgId: string, id: string, p: Partial<Pick<StudentInput, "fullName" | "dateOfBirth" | "grade">> & { status?: StudentStatus }): Promise<void> {
  const map: Record<string, string> = { fullName: "full_name", dateOfBirth: "date_of_birth", grade: "grade", status: "status" };
  const sets = Object.entries(p).filter(([k, v]) => v !== undefined && map[k]);
  if (!sets.length) return;
  const n = await withUser(pool, userId, async (c) => (await c.query(`update students set ${sets.map(([k], i) => `${map[k]} = $${i + 3}`).join(", ")} where id = $1 and org_id = $2`, [id, orgId, ...sets.map(([, v]) => (typeof v === "string" ? v.trim() : v))])).rowCount);
  if (!n) throw new SchoolNotFoundError();
}

export function addGuardian(pool: Pool, userId: string, orgId: string, studentId: string, g: GuardianInput): Promise<string> {
  return withUser(pool, userId, async (c) => {
    if (g.isPrimary) await c.query("update guardians set is_primary = false where student_id = $1 and org_id = $2", [studentId, orgId]);
    return (await c.query("insert into guardians (org_id, student_id, full_name, relationship, phone, email, is_primary) values ($1,$2,$3,$4,$5,$6,$7) returning id",
      [orgId, studentId, g.fullName.trim(), g.relationship?.trim() || null, g.phone?.trim() || null, g.email?.trim().toLowerCase() || null, g.isPrimary ?? false])).rows[0].id as string;
  });
}
export async function removeGuardian(pool: Pool, userId: string, orgId: string, studentId: string, id: string): Promise<void> {
  const n = await withUser(pool, userId, async (c) => (await c.query("delete from guardians where id = $1 and student_id = $2 and org_id = $3", [id, studentId, orgId])).rowCount);
  if (!n) throw new SchoolNotFoundError();
}

// ---- classes -------------------------------------------------------------------------------------------------------------------
export function createClass(pool: Pool, userId: string, orgId: string, schoolId: string, name: string): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query("insert into classes (org_id, school_id, name) values ($1,$2,$3) returning id", [orgId, schoolId, name.trim()])).rows[0].id as string);
}
export function listClasses(pool: Pool, userId: string, orgId: string): Promise<Klass[]> {
  return withUser(pool, userId, async (c) => (await c.query(
    "select k.id, k.school_id, k.name, k.active, (select count(*) from class_students cs where cs.class_id = k.id)::int as n from classes k where k.org_id = $1 order by k.name", [orgId],
  )).rows.map((r: { id: string; school_id: string; name: string; active: boolean; n: number }) => ({ id: r.id, schoolId: r.school_id, name: r.name, active: r.active, students: r.n })));
}
export async function updateClass(pool: Pool, userId: string, orgId: string, id: string, p: { name?: string; active?: boolean }): Promise<void> {
  const sets: [string, unknown][] = [];
  if (p.name !== undefined) sets.push(["name", p.name.trim()]);
  if (p.active !== undefined) sets.push(["active", p.active]);
  if (!sets.length) return;
  const n = await withUser(pool, userId, async (c) => (await c.query(`update classes set ${sets.map(([k], i) => `${k} = $${i + 3}`).join(", ")} where id = $1 and org_id = $2`, [id, orgId, ...sets.map(([, v]) => v)])).rowCount);
  if (!n) throw new SchoolNotFoundError();
}
export async function getClass(pool: Pool, userId: string, orgId: string, id: string): Promise<{ class: Klass; teachers: { userId: string; email: string }[]; students: Student[] }> {
  return withUser(pool, userId, async (c) => {
    const k = (await c.query("select id, school_id, name, active, (select count(*) from class_students cs where cs.class_id = classes.id)::int as n from classes where id = $1 and org_id = $2", [id, orgId])).rows[0];
    if (!k) throw new SchoolNotFoundError();
    // users rows are visible to members of the org, so a teacher sees the e-mail addresses of the people they share a class with.
    const t = (await c.query("select u.id, u.email from class_teachers ct join users u on u.id = ct.user_id where ct.class_id = $1 order by u.email", [id])).rows;
    const s = (await c.query(`select ${COLS.replace(/(\w+)/g, "s.$1")} from class_students cs join students s on s.id = cs.student_id where cs.class_id = $1 order by s.full_name`, [id])).rows;
    return { class: { id: k.id, schoolId: k.school_id, name: k.name, active: k.active, students: k.n }, teachers: t.map((r: { id: string; email: string }) => ({ userId: r.id, email: r.email })), students: s.map(student) };
  });
}
const fn = (name: string, ...args: unknown[]) => (pool: Pool, userId: string) => withUser(pool, userId, (c) => c.query(`select ${name}(${args.map((_, i) => `$${i + 1}`).join(",")})`, args)).then(() => undefined);
export const enrolStudent = (pool: Pool, userId: string, classId: string, studentId: string) => fn("enrol_student", classId, studentId)(pool, userId);
export const unenrolStudent = (pool: Pool, userId: string, classId: string, studentId: string) => fn("unenrol_student", classId, studentId)(pool, userId);
export const assignTeacher = (pool: Pool, userId: string, classId: string, teacherId: string) => fn("assign_class_teacher", classId, teacherId)(pool, userId);
export const removeTeacher = (pool: Pool, userId: string, classId: string, teacherId: string) => fn("remove_class_teacher", classId, teacherId)(pool, userId);

// ---- attendance ----------------------------------------------------------------------------------------------------------------
/** Every enrolled student with the status recorded for that day (null = not yet marked). */
export function roster(pool: Pool, userId: string, classId: string, date: string): Promise<RosterEntry[]> {
  return withUser(pool, userId, async (c) => (await c.query(
    `select s.id, s.full_name, s.grade, a.status, a.note from class_students cs join students s on s.id = cs.student_id
       left join attendance a on a.class_id = cs.class_id and a.student_id = s.id and a.on_date = $2
      where cs.class_id = $1 and s.status = 'active' order by s.full_name`, [classId, date],
  )).rows.map((r: { id: string; full_name: string; grade: string | null; status: AttendanceStatus | null; note: string | null }) => ({ studentId: r.id, fullName: r.full_name, grade: r.grade, status: r.status, note: r.note })));
}
export function setAttendance(pool: Pool, userId: string, classId: string, date: string, marks: Mark[]): Promise<number> {
  return withUser(pool, userId, async (c) => (await c.query("select set_attendance($1,$2,$3::jsonb) as n", [classId, date, JSON.stringify(marks.map((m) => ({ studentId: m.studentId, status: m.status, note: m.note ?? null })))])).rows[0].n as number);
}
/** Per student over a date range. The rate counts present and late as attending; excused days are left out of the rate. */
export function attendanceSummary(pool: Pool, userId: string, classId: string, from: string, to: string): Promise<SummaryRow[]> {
  return withUser(pool, userId, async (c) => (await c.query(
    `select s.id, s.full_name,
            count(*) filter (where a.status = 'present')::int as present, count(*) filter (where a.status = 'absent')::int as absent,
            count(*) filter (where a.status = 'late')::int as late, count(*) filter (where a.status = 'excused')::int as excused, count(a.id)::int as marked
       from class_students cs join students s on s.id = cs.student_id
       left join attendance a on a.class_id = cs.class_id and a.student_id = s.id and a.on_date between $2 and $3
      where cs.class_id = $1 group by s.id, s.full_name order by s.full_name`, [classId, from, to],
  )).rows.map((r: { id: string; full_name: string; present: number; absent: number; late: number; excused: number; marked: number }) => {
    const counted = r.present + r.absent + r.late;
    return { studentId: r.id, fullName: r.full_name, present: r.present, absent: r.absent, late: r.late, excused: r.excused, marked: r.marked, ratePercent: counted ? Math.round(((r.present + r.late) * 100) / counted) : null };
  }));
}

/** CSV for spreadsheets: cells starting with = + - @ (or tab/CR) are prefixed with ' so a hostile name cannot run as a formula. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function attendanceCsv(rows: SummaryRow[]): string {
  return [["Student", "Present", "Late", "Absent", "Excused", "Marked days", "Attendance %"], ...rows.map((r) => [r.fullName, r.present, r.late, r.absent, r.excused, r.marked, r.ratePercent ?? ""])]
    .map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
export async function recordSchoolExport(pool: Pool, userId: string, orgId: string, kind: string, rows: number): Promise<void> {
  await withUser(pool, userId, (c) => c.query("insert into audit_log (org_id, actor_id, action, entity, data) values ($1,$2,'school.export','class',$3)", [orgId, userId, JSON.stringify({ kind, rows })]));
}

export async function setSchoolNotify(pool: Pool, userId: string, orgId: string, schoolId: string, p: { notifyAbsent?: boolean; notifyLang?: School["notifyLang"]; remindOverdue?: boolean }): Promise<void> {
  const sets: [string, unknown][] = [];
  if (p.notifyAbsent !== undefined) sets.push(["notify_absent", p.notifyAbsent]);
  if (p.notifyLang !== undefined) sets.push(["notify_lang", p.notifyLang]);
  if (p.remindOverdue !== undefined) sets.push(["remind_overdue", p.remindOverdue]);
  if (!sets.length) return;
  const n = await withUser(pool, userId, async (c) => (await c.query(`update schools set ${sets.map(([k], i) => `${k} = $${i + 3}`).join(", ")} where id = $1 and org_id = $2`, [schoolId, orgId, ...sets.map(([, v]) => v)])).rowCount);
  if (!n) throw new SchoolNotFoundError();
}

// ---- absence notices ---------------------------------------------------------------------------------------------------------
export interface AbsenceNotice { id: string; studentName: string; className: string; schoolName: string; lang: School["notifyLang"]; emails: string[] }
/** Atomically claims the absences of that day that still need an email (see migration 0015). Call `releaseAbsenceNotices` for any that fail to send. */
export async function claimAbsenceNotices(pool: Pool, userId: string, classId: string, date: string, limit = 100): Promise<AbsenceNotice[]> {
  return withUser(pool, userId, async (c) => (await c.query("select * from claim_absence_notices($1,$2,$3)", [classId, date, limit])).rows
    .map((r: { attendance_id: string; student_name: string; class_name: string; school_name: string; lang: School["notifyLang"]; emails: string[] }) => ({ id: r.attendance_id, studentName: r.student_name, className: r.class_name, schoolName: r.school_name, lang: r.lang, emails: r.emails })));
}
export async function releaseAbsenceNotices(pool: Pool, userId: string, ids: string[]): Promise<void> {
  await withUser(pool, userId, (c) => c.query("select release_absence_notices($1::uuid[])", [ids]));
}
