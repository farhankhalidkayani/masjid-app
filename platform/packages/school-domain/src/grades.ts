import type { Pool } from "pg";
import { withUser } from "@platform/db";
import { csvCell, SchoolNotFoundError } from "./school.ts";

export interface Assessment { id: string; classId: string; title: string; maxPoints: number; heldOn: string; graded: number; enrolled: number; averagePercent: number | null }
export interface GradeRow { studentId: string; fullName: string; score: number | null; note: string | null }
export interface GradeMark { studentId: string; score: number | null; note?: string | null }
export interface StudentAverage { studentId: string; fullName: string; gradedCount: number; earned: number; possible: number; percent: number | null }

const pct = (earned: number, possible: number) => (possible > 0 ? Math.round((earned * 1000) / possible) / 10 : null);   // one decimal place

export async function createAssessment(pool: Pool, userId: string, classId: string, a: { title: string; maxPoints: number; heldOn: string }): Promise<string> {
  return withUser(pool, userId, async (c) => (await c.query("select create_assessment($1,$2,$3,$4) as id", [classId, a.title, a.maxPoints, a.heldOn])).rows[0].id as string);
}

export function listAssessments(pool: Pool, userId: string, classId: string): Promise<Assessment[]> {
  return withUser(pool, userId, async (c) => (await c.query(
    `select a.id, a.class_id, a.title, a.max_points, a.held_on,
            (select count(*) from grades g where g.assessment_id = a.id and g.score is not null)::int as graded,
            (select count(*) from class_students cs where cs.class_id = a.class_id)::int as enrolled,
            (select avg(g.score / a.max_points * 100) from grades g where g.assessment_id = a.id and g.score is not null) as avg
       from assessments a where a.class_id = $1 order by a.held_on desc, a.created_at desc`, [classId],
  )).rows.map((r: { id: string; class_id: string; title: string; max_points: string; held_on: string; graded: number; enrolled: number; avg: string | null }) =>
    ({ id: r.id, classId: r.class_id, title: r.title, maxPoints: Number(r.max_points), heldOn: r.held_on, graded: r.graded, enrolled: r.enrolled, averagePercent: r.avg === null ? null : Math.round(Number(r.avg) * 10) / 10 })));
}

/** Every active enrolled student with the score saved for this assessment (null = not graded). */
export async function getGradebook(pool: Pool, userId: string, assessmentId: string): Promise<{ assessment: { id: string; classId: string; title: string; maxPoints: number; heldOn: string }; rows: GradeRow[] }> {
  return withUser(pool, userId, async (c) => {
    const a = (await c.query("select id, class_id, title, max_points, held_on from assessments where id = $1", [assessmentId])).rows[0];
    if (!a) throw new SchoolNotFoundError();
    const rows = (await c.query(
      `select s.id, s.full_name, g.score, g.note from class_students cs join students s on s.id = cs.student_id
         left join grades g on g.assessment_id = $1 and g.student_id = s.id where cs.class_id = $2 and s.status = 'active' order by s.full_name`, [assessmentId, a.class_id],
    )).rows.map((r: { id: string; full_name: string; score: string | null; note: string | null }) => ({ studentId: r.id, fullName: r.full_name, score: r.score === null ? null : Number(r.score), note: r.note }));
    return { assessment: { id: a.id, classId: a.class_id, title: a.title, maxPoints: Number(a.max_points), heldOn: a.held_on }, rows };
  });
}

export async function setGrades(pool: Pool, userId: string, assessmentId: string, marks: GradeMark[]): Promise<number> {
  return withUser(pool, userId, async (c) => (await c.query("select set_grades($1,$2::jsonb) as n", [assessmentId, JSON.stringify(marks.map((m) => ({ studentId: m.studentId, score: m.score, note: m.note ?? null })))])).rows[0].n as number);
}
export async function deleteAssessment(pool: Pool, userId: string, assessmentId: string): Promise<void> {
  await withUser(pool, userId, (c) => c.query("select delete_assessment($1)", [assessmentId]));
}

/** Per student: points earned over the points possible on the assessments they have a score for (ungraded ones are left out, not counted as zero). */
export function gradeSummary(pool: Pool, userId: string, classId: string): Promise<{ students: StudentAverage[]; classAveragePercent: number | null }> {
  return withUser(pool, userId, async (c) => {
    const rows = (await c.query(
      `select s.id, s.full_name, count(g.score)::int as n, coalesce(sum(g.score), 0) as earned, coalesce(sum(a.max_points) filter (where g.score is not null), 0) as possible
         from class_students cs join students s on s.id = cs.student_id
         left join grades g on g.student_id = s.id and g.class_id = cs.class_id left join assessments a on a.id = g.assessment_id
        where cs.class_id = $1 group by s.id, s.full_name order by s.full_name`, [classId],
    )).rows.map((r: { id: string; full_name: string; n: number; earned: string; possible: string }) => ({ studentId: r.id, fullName: r.full_name, gradedCount: r.n, earned: Number(r.earned), possible: Number(r.possible), percent: pct(Number(r.earned), Number(r.possible)) }));
    const withScores = rows.filter((r) => r.percent !== null);
    return { students: rows, classAveragePercent: withScores.length ? Math.round((withScores.reduce((s, r) => s + (r.percent as number), 0) * 10) / withScores.length) / 10 : null };
  });
}

export function gradesCsv(assessments: Assessment[], rows: { fullName: string; scores: (number | null)[]; percent: number | null }[]): string {
  return [["Student", ...assessments.map((a) => `${a.title} (/${a.maxPoints})`), "Average %"], ...rows.map((r) => [r.fullName, ...r.scores.map((s) => s ?? ""), r.percent ?? ""])]
    .map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
export async function gradesExportRows(pool: Pool, userId: string, classId: string): Promise<{ assessments: Assessment[]; rows: { fullName: string; scores: (number | null)[]; percent: number | null }[] }> {
  const assessments = (await listAssessments(pool, userId, classId)).reverse();
  const summary = await gradeSummary(pool, userId, classId);
  const scores = await withUser(pool, userId, async (c) => (await c.query("select assessment_id, student_id, score from grades where class_id = $1", [classId])).rows as { assessment_id: string; student_id: string; score: string | null }[]);
  const by = new Map(scores.map((s) => [`${s.assessment_id}:${s.student_id}`, s.score === null ? null : Number(s.score)]));
  return { assessments, rows: summary.students.map((s) => ({ fullName: s.fullName, scores: assessments.map((a) => by.get(`${a.id}:${s.studentId}`) ?? null), percent: s.percent })) };
}
export async function recordGradesExport(pool: Pool, userId: string, orgId: string, rows: number): Promise<void> {
  await withUser(pool, userId, (c) => c.query("insert into audit_log (org_id, actor_id, action, entity, data) values ($1,$2,'grades.export','class',$3)", [orgId, userId, JSON.stringify({ rows })]));
}
