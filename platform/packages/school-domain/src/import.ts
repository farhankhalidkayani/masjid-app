import type { Pool } from "pg";
import { withUser } from "@platform/db";
import { SchoolNotFoundError } from "./school.ts";

// Bulk student import from CSV: parse -> validate everything -> (dry run | all-or-nothing commit). No dependency: the parser
// handles quotes, doubled quotes, newlines inside quotes, CRLF, a BOM, and comma / semicolon / tab separators (Excel varies by locale).

export const MAX_IMPORT_ROWS = 500;

/** Splits CSV text into records. `lines[i]` is the 1-based file line where record i starts (for error messages). */
export function parseCsv(text: string): { rows: string[][]; lines: number[] } {
  const src = text.replace(/^﻿/, "");
  const first = src.split(/\r\n|\n|\r/, 1)[0] ?? "";
  const count = (ch: string) => { let n = 0, q = false; for (const c of first) { if (c === '"') q = !q; else if (!q && c === ch) n++; } return n; };
  const sep = [",", ";", "\t"].map((c) => [c, count(c)] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const rows: string[][] = [], lines: number[] = [];
  let row: string[] = [], cell = "", quoted = false, line = 1, start = 1, i = 0;
  const endCell = () => { row.push(cell); cell = ""; };
  const endRow = () => { endCell(); if (row.some((c) => c.trim() !== "")) { rows.push(row); lines.push(start); } row = []; start = line; };
  while (i < src.length) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else { if (c === "\n") line++; cell += c; }
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) endCell();
    else if (c === "\r" || c === "\n") { if (c === "\r" && src[i + 1] === "\n") i++; line++; endRow(); }
    else cell += c;
    i++;
  }
  if (cell !== "" || row.length) endRow();
  return { rows, lines };
}

const COLUMN_ALIASES: Record<string, string> = {
  name: "name", fullname: "name", studentname: "name", student: "name",
  grade: "grade", year: "grade", level: "grade",
  dateofbirth: "dob", dob: "dob", birthdate: "dob", birthday: "dob",
  guardian: "gname", guardianname: "gname", parent: "gname", parentname: "gname",
  relationship: "grel", guardianrelationship: "grel", relation: "grel",
  phone: "gphone", guardianphone: "gphone", parentphone: "gphone",
  email: "gemail", guardianemail: "gemail", parentemail: "gemail",
  class: "class", classname: "class",
};
const norm = (h: string) => h.toLowerCase().replace(/[\s_\-.]/g, "");

export interface PlannedStudent { line: number; fullName: string; grade: string | null; dateOfBirth: string | null; guardian: { fullName: string; relationship: string | null; phone: string | null; email: string | null } | null; classId: string | null }
export interface ImportReport { total: number; toCreate: number; duplicates: { line: number; name: string }[]; errors: { line: number; message: string }[]; ignoredColumns: string[]; committed: boolean; created: number }
export interface ImportContext { classes: Map<string, string>; existing: { fullName: string; dateOfBirth: string | null; grade: string | null }[] }

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
/** Same child = same name and birth date; without a birth date, same name and grade. */
const keyOf = (name: string, dob: string | null, grade: string | null) => `${name.trim().toLowerCase().replace(/\s+/g, " ")}|${dob ?? ""}|${dob ? "" : (grade ?? "").toLowerCase()}`;

export function planImport(csv: string, ctx: ImportContext): { plan: PlannedStudent[]; report: Omit<ImportReport, "committed" | "created"> } {
  const { rows, lines } = parseCsv(csv);
  const report = { total: 0, toCreate: 0, duplicates: [] as { line: number; name: string }[], errors: [] as { line: number; message: string }[], ignoredColumns: [] as string[] };
  const plan: PlannedStudent[] = [];
  if (!rows.length) { report.errors.push({ line: 1, message: "the file is empty" }); return { plan, report }; }
  const cols: Record<string, number> = {};
  rows[0]!.forEach((h, i) => { const k = COLUMN_ALIASES[norm(h)]; if (k && !(k in cols)) cols[k] = i; else if (h.trim()) report.ignoredColumns.push(h.trim().slice(0, 50)); });
  if (!("name" in cols)) { report.errors.push({ line: lines[0]!, message: 'the first row must be a header with a "Name" column' }); return { plan, report }; }
  if (rows.length - 1 > MAX_IMPORT_ROWS) { report.errors.push({ line: 1, message: `too many rows: import at most ${MAX_IMPORT_ROWS} students at a time` }); return { plan, report }; }
  const seen = new Set(ctx.existing.map((s) => keyOf(s.fullName, s.dateOfBirth, s.grade)));
  const cell = (r: string[], k: string) => (k in cols ? (r[cols[k]!] ?? "").trim() : "");
  for (let n = 1; n < rows.length; n++) {
    const r = rows[n]!, line = lines[n]!;
    report.total++;
    const problems: string[] = [];
    const name = cell(r, "name"), grade = cell(r, "grade"), dob = cell(r, "dob"), gname = cell(r, "gname"), grel = cell(r, "grel"), gphone = cell(r, "gphone"), gemail = cell(r, "gemail").toLowerCase(), cls = cell(r, "class");
    if (!name) problems.push("name is empty");
    if (name.length > 200) problems.push("name is longer than 200 characters");
    if (grade.length > 50) problems.push("grade is longer than 50 characters");
    if (dob && !isDate(dob)) problems.push(`date of birth "${dob.slice(0, 20)}" must be a real date written YYYY-MM-DD`);
    if ((grel || gphone || gemail) && !gname) problems.push("guardian details need a guardian name");
    if (gname.length > 200) problems.push("guardian name is longer than 200 characters");
    if (grel.length > 50) problems.push("relationship is longer than 50 characters");
    if (gphone.length > 40) problems.push("phone is longer than 40 characters");
    if (gemail && (gemail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(gemail))) problems.push(`guardian email "${gemail.slice(0, 40)}" is not valid`);
    const classId = cls ? ctx.classes.get(cls.toLowerCase()) ?? null : null;
    if (cls && !classId) problems.push(`class "${cls.slice(0, 40)}" does not exist in this school (create it first)`);
    if (problems.length) { for (const m of problems) report.errors.push({ line, message: m }); continue; }
    const key = keyOf(name, dob || null, grade || null);
    if (seen.has(key)) { report.duplicates.push({ line, name }); continue; }
    seen.add(key);
    plan.push({ line, fullName: name, grade: grade || null, dateOfBirth: dob || null, classId, guardian: gname ? { fullName: gname, relationship: grel || null, phone: gphone || null, email: gemail || null } : null });
  }
  report.toCreate = plan.length;
  return { plan, report };
}

/** Dry run, or (when there are no errors) create everything in one transaction. Rejected files change nothing. */
export async function importStudents(pool: Pool, userId: string, orgId: string, schoolId: string, csv: string, opts: { dryRun: boolean }): Promise<ImportReport> {
  return withUser(pool, userId, async (c) => {
    if (!(await c.query("select 1 from schools where id = $1 and org_id = $2", [schoolId, orgId])).rowCount) throw new SchoolNotFoundError();
    const classes = new Map<string, string>((await c.query("select id, name from classes where school_id = $1", [schoolId])).rows.map((r: { id: string; name: string }) => [r.name.toLowerCase(), r.id]));
    const existing = (await c.query("select full_name, date_of_birth, grade from students where school_id = $1", [schoolId])).rows
      .map((r: { full_name: string; date_of_birth: string | null; grade: string | null }) => ({ fullName: r.full_name, dateOfBirth: r.date_of_birth, grade: r.grade }));
    const { plan, report } = planImport(csv, { classes, existing });
    if (opts.dryRun || report.errors.length) return { ...report, committed: false, created: 0 };
    for (const s of plan) {
      const id = (await c.query("insert into students (org_id, school_id, full_name, date_of_birth, grade, created_by) values ($1,$2,$3,$4,$5,$6) returning id", [orgId, schoolId, s.fullName, s.dateOfBirth, s.grade, userId])).rows[0].id as string;
      if (s.guardian) await c.query("insert into guardians (org_id, student_id, full_name, relationship, phone, email, is_primary) values ($1,$2,$3,$4,$5,$6,true)", [orgId, id, s.guardian.fullName, s.guardian.relationship, s.guardian.phone, s.guardian.email]);
      if (s.classId) await c.query("select enrol_student($1,$2)", [s.classId, id]);
    }
    await c.query("insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values ($1,$2,'student.import','school',$3,$4)", [orgId, userId, schoolId, JSON.stringify({ created: plan.length, duplicates: report.duplicates.length })]);
    return { ...report, committed: true, created: plan.length };
  });
}
