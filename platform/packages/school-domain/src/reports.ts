import type { Pool } from "pg";
import { withUser } from "@platform/db";
import { SchoolNotFoundError } from "./school.ts";

export interface ReportPeriod { id: string; schoolId: string; name: string; startsOn: string; endsOn: string; published: boolean; cards: number }
export interface ReportCardSnapshot {
  student: { name: string; grade: string | null };
  school: string;
  period: { name: string; startsOn: string; endsOn: string };
  classes: { name: string; attendance: { present: number; late: number; absent: number; excused: number }; grades: { title: string; heldOn: string; score: number | string; max: number | string }[]; averagePercent: number | string | null; comment: string | null }[];
}
export interface CommentRow { studentId: string; fullName: string; comment: string | null }

const num = (x: number | string) => Number(x);
/** Numeric columns come back from jsonb as numbers or strings depending on their form: normalise once. */
export function normaliseSnapshot(s: ReportCardSnapshot): ReportCardSnapshot {
  return { ...s, classes: s.classes.map((c) => ({ ...c, averagePercent: c.averagePercent === null ? null : num(c.averagePercent), grades: c.grades.map((g) => ({ ...g, score: num(g.score), max: num(g.max) })) })) };
}

export async function createReportPeriod(pool: Pool, userId: string, schoolId: string, p: { name: string; startsOn: string; endsOn: string }): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query("select create_report_period($1,$2,$3,$4) as id", [schoolId, p.name, p.startsOn, p.endsOn])).rows[0].id as string);
}
export function listReportPeriods(pool: Pool, userId: string, orgId: string): Promise<ReportPeriod[]> {
  return withUser(pool, userId, async (c) => (await c.query(
    `select p.id, p.school_id, p.name, p.starts_on, p.ends_on, p.published_at is not null as published, (select count(*) from report_cards rc where rc.period_id = p.id)::int as cards
       from report_periods p where p.org_id = $1 order by p.ends_on desc, p.name`, [orgId],
  )).rows.map((r: { id: string; school_id: string; name: string; starts_on: string; ends_on: string; published: boolean; cards: number }) => ({ id: r.id, schoolId: r.school_id, name: r.name, startsOn: r.starts_on, endsOn: r.ends_on, published: r.published, cards: r.cards })));
}
/** The students of a class with the comment written so far for this period. */
export async function listComments(pool: Pool, userId: string, periodId: string, classId: string): Promise<CommentRow[]> {
  return withUser(pool, userId, async (c) => (await c.query(
    `select s.id, s.full_name, rc.comment from class_students cs join students s on s.id = cs.student_id
       left join report_comments rc on rc.period_id = $1 and rc.class_id = cs.class_id and rc.student_id = s.id
      where cs.class_id = $2 and s.status = 'active' order by s.full_name`, [periodId, classId],
  )).rows.map((r: { id: string; full_name: string; comment: string | null }) => ({ studentId: r.id, fullName: r.full_name, comment: r.comment })));
}
export async function setReportComment(pool: Pool, userId: string, periodId: string, classId: string, studentId: string, comment: string): Promise<void> {
  await withUser(pool, userId, (c) => c.query("select set_report_comment($1,$2,$3,$4)", [periodId, classId, studentId, comment]));
}
export async function publishReportPeriod(pool: Pool, userId: string, periodId: string): Promise<number> {
  return withUser(pool, userId, async (c) => (await c.query("select publish_report_period($1) as n", [periodId])).rows[0].n as number);
}
export function listCards(pool: Pool, userId: string, periodId: string): Promise<{ studentId: string; fullName: string }[]> {
  return withUser(pool, userId, async (c) => (await c.query("select rc.student_id, s.full_name from report_cards rc join students s on s.id = rc.student_id where rc.period_id = $1 order by s.full_name", [periodId]))
    .rows.map((r: { student_id: string; full_name: string }) => ({ studentId: r.student_id, fullName: r.full_name })));
}
export async function getCard(pool: Pool, userId: string, periodId: string, studentId: string): Promise<ReportCardSnapshot> {
  return withUser(pool, userId, async (c) => {
    const r = (await c.query("select snapshot from report_cards where period_id = $1 and student_id = $2", [periodId, studentId])).rows[0];
    if (!r) throw new SchoolNotFoundError();
    return normaliseSnapshot(r.snapshot as ReportCardSnapshot);
  });
}
export async function portalReportCards(pool: Pool, userId: string, studentId: string): Promise<{ periodName: string; publishedAt: string; snapshot: ReportCardSnapshot }[]> {
  return withUser(pool, userId, async (c) => (await c.query("select * from portal_report_cards($1)", [studentId])).rows
    .map((r: { period_name: string; published_at: Date; snapshot: ReportCardSnapshot }) => ({ periodName: r.period_name, publishedAt: r.published_at.toISOString(), snapshot: normaliseSnapshot(r.snapshot) })));
}
