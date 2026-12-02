import { useEffect, useState } from "react";
import { APPLICATION_STATUSES, ATTENDANCE_STATUSES, attendanceCsvUrl, FEE_METHODS, feesCsvUrl, gradesCsvUrl, type Application, type ApplicationStatus, type AttendanceStatus, type Charge, type FeeMethod, type ImportReport } from "../api.ts";
import { useT } from "../i18n.tsx";
import { dateIn, formatMoney, localToday, parseMoney, parseScore } from "../logic.ts";
import { Link } from "../router.tsx";
import { ReportCard } from "./reportcard.tsx";
import { ErrorText, Field, useApp, useAsync, useSubmit } from "../ui.tsx";

export function SchoolPage({ orgId }: { orgId: string }) {
  const { t } = useT();
  const { api } = useApp();
  const orgs = useAsync(() => api.listOrgs(), []);
  const org = orgs.data?.find((o) => o.id === orgId);
  const [version, setVersion] = useState(0);
  const [classId, setClassId] = useState<string | null>(null);
  if (orgs.loading) return <p>{t("common.loading")}</p>;
  if (!org || !org.permissions.includes("school.read")) return <section><h1>{t("org.notFoundTitle")}</h1><p><Link to="/">{t("common.back")}</Link></p></section>;
  const staff = org.permissions.includes("school.write");
  const bump = () => setVersion((v) => v + 1);
  return (
    <section aria-labelledby="h">
      <p><Link to={`/orgs/${orgId}`}><bdi>{org.name}</bdi></Link></p>
      <h1 id="h">{t("school.title")}</h1>
      <Classes orgId={orgId} staff={staff} version={version} selected={classId} onSelect={setClassId} onChanged={bump} />
      {classId && <ClassPanel key={classId} orgId={orgId} classId={classId} staff={staff} canTake={org.permissions.includes("attendance.take")} canGrade={org.permissions.includes("grades.write")} onChanged={bump} />}
      {staff && <Students orgId={orgId} version={version} onChanged={bump} />}
      {staff && <Admissions orgId={orgId} version={version} onChanged={bump} />}
      {staff && <ReportPeriods orgId={orgId} version={version} />}
      {org.permissions.includes("fees.read") && <Fees orgId={orgId} canWrite={org.permissions.includes("fees.write")} version={version} />}
    </section>
  );
}

function Classes({ orgId, staff, version, selected, onSelect, onChanged }: { orgId: string; staff: boolean; version: number; selected: string | null; onSelect: (id: string) => void; onChanged: () => void }) {
  const { t } = useT();
  const { api } = useApp();
  const classes = useAsync(() => api.listClasses(orgId), [orgId, version]);
  const schools = useAsync(() => (staff ? api.listSchools(orgId) : Promise.resolve([])), [orgId, version]);
  const [name, setName] = useState(""), [schoolName, setSchoolName] = useState(""), [schoolId, setSchoolId] = useState("");
  const addClass = useSubmit(async () => { await api.createClass(orgId, schoolId || schools.data![0]!.id, name); setName(""); onChanged(); });
  const addSchool = useSubmit(async () => { await api.createSchool(orgId, schoolName); setSchoolName(""); onChanged(); });
  return (
    <section aria-labelledby="ch">
      <h2 id="ch">{t("school.classes")}</h2>
      <ErrorText error={classes.error} />
      {classes.data?.length === 0 && <p>{t(staff ? "school.noClassesStaff" : "school.noClassesTeacher")}</p>}
      <ul>
        {classes.data?.map((k) => (
          <li key={k.id}>
            <button type="button" className="link" aria-pressed={selected === k.id} onClick={() => onSelect(k.id)}>{selected === k.id ? <strong><bdi>{k.name}</bdi></strong> : <bdi>{k.name}</bdi>}</button> <small>{t("school.studentCount", { n: String(k.students) })}</small>
          </li>
        ))}
      </ul>
      {staff && schools.data && schools.data.length > 0 && <Notify orgId={orgId} schools={schools.data} onChanged={onChanged} />}
      {staff && schools.data && (schools.data.length === 0
        ? <form onSubmit={addSchool.onSubmit()}>
            <p>{t("school.needSchool")}</p>
            <Field label={t("school.schoolName")}><input required maxLength={200} value={schoolName} onChange={(e) => setSchoolName(e.target.value)} /></Field>
            <ErrorText error={addSchool.error} />
            <button disabled={addSchool.busy}>{t("school.addSchool")}</button>
          </form>
        : <form onSubmit={addClass.onSubmit()}>
            {schools.data.length > 1 && <Field label={t("school.school")}><select value={schoolId || schools.data[0]!.id} onChange={(e) => setSchoolId(e.target.value)}>{schools.data.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>}
            <Field label={t("school.className")}><input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <ErrorText error={addClass.error} />
            <button disabled={addClass.busy}>{t("school.addClass")}</button>
          </form>)}
    </section>
  );
}

function ClassPanel({ orgId, classId, staff, canTake, canGrade, onChanged }: { orgId: string; classId: string; staff: boolean; canTake: boolean; canGrade: boolean; onChanged: () => void }) {
  const { t } = useT();
  const { api } = useApp();
  const [version, setVersion] = useState(0), [saves, setSaves] = useState(0); // `saves` refreshes the summary after attendance is saved
  const cls = useAsync(() => api.getClass(orgId, classId), [orgId, classId, version]);
  const reload = () => { setVersion((v) => v + 1); onChanged(); };
  if (cls.error) return <ErrorText error={cls.error} />;
  if (!cls.data) return <p>{t("common.loading")}</p>;
  return (
    <section aria-labelledby="kh">
      <h2 id="kh"><bdi>{cls.data.class.name}</bdi></h2>
      {canTake && <Attendance orgId={orgId} classId={classId} version={version} onSaved={() => setSaves((n) => n + 1)} />}
      <Summary orgId={orgId} classId={classId} staff={staff} version={version + saves} />
      <Grades orgId={orgId} classId={classId} staff={staff} canGrade={canGrade} students={cls.data.students.length} />
      {canGrade && <ReportComments orgId={orgId} classId={classId} />}
      {staff && <Roster orgId={orgId} classId={classId} data={cls.data} onChanged={reload} />}
    </section>
  );
}

function Attendance({ orgId, classId, version, onSaved }: { orgId: string; classId: string; version: number; onSaved: () => void }) {
  const { t } = useT();
  const { api } = useApp();
  const [date, setDate] = useState(localToday());
  const [saved, setSaved] = useState<number | null>(null); // null = not saved yet; otherwise how many guardians were emailed
  // The roster carries the date it was fetched for, so a slow answer for a day we have already left can never leak into another day.
  const roster = useAsync(async () => ({ date, rows: await api.roster(orgId, classId, date) }), [orgId, classId, date, version]);
  const [marks, setMarks] = useState<{ date: string; m: Record<string, AttendanceStatus> }>({ date, m: {} });
  useEffect(() => { // unmarked students start as present: the usual flow is "mark everyone present, then change the exceptions". A reload on the same day (e.g. a student was enrolled) keeps what the teacher already chose.
    const d = roster.data;
    if (!d || d.date !== date) return;
    setMarks((prev) => ({ date, m: Object.fromEntries(d.rows.map((r) => [r.studentId, (prev.date === date ? prev.m[r.studentId] : undefined) ?? r.status ?? "present"])) }));
  }, [roster.data, date]);
  const save = useSubmit(async () => { const r = await api.saveAttendance(orgId, classId, date, Object.entries(marks.m).map(([studentId, status]) => ({ studentId, status }))); setSaved(r.notified ?? 0); onSaved(); });
  const rows = roster.data?.date === date ? roster.data.rows : undefined;
  const unmarked = rows?.filter((r) => r.status === null).length ?? 0;
  return (
    <form onSubmit={save.onSubmit()} aria-labelledby="ah">
      <h3 id="ah">{t("school.attendance")}</h3>
      <Field label={t("school.date")}><input dir="ltr" type="date" required max={dateIn(1)} value={date} onChange={(e) => { setSaved(null); setDate(e.target.value || localToday()); }} /></Field>
      <ErrorText error={roster.error} />
      {rows?.length === 0 && <p>{t("school.emptyRoster")}</p>}
      {unmarked > 0 && saved === null && rows && rows.length > 0 && <p><small>{t("school.unmarked", { n: String(unmarked) })}</small></p>}
      <ul className="members">
        {rows?.map((r) => (
          <li key={r.studentId}>
            <bdi>{r.fullName}</bdi>
            <select aria-label={t("school.statusOf", { name: r.fullName })} value={marks.m[r.studentId] ?? "present"} onChange={(e) => { setSaved(null); setMarks({ date, m: { ...marks.m, [r.studentId]: e.target.value as AttendanceStatus } }); }}>
              {ATTENDANCE_STATUSES.map((s) => <option key={s} value={s}>{t(`school.status.${s}`)}</option>)}
            </select>
          </li>
        ))}
      </ul>
      <ErrorText error={save.error} />
      {saved !== null && <p role="status">{t("school.saved")}{saved > 0 && <> {t("school.notified", { n: String(saved) })}</>}</p>}
      {!!rows?.length && <button disabled={save.busy}>{t("school.saveAttendance")}</button>}
    </form>
  );
}

function Summary({ orgId, classId, staff, version }: { orgId: string; classId: string; staff: boolean; version: number }) {
  const { t } = useT();
  const { api } = useApp();
  const from = dateIn(-29, Date.parse(localToday())), to = localToday();
  const rows = useAsync(() => api.attendanceSummary(orgId, classId, from, to), [orgId, classId, version, from, to]);
  if (!rows.data?.length) return <ErrorText error={rows.error} />;
  return (
    <section aria-labelledby="sh">
      <h3 id="sh">{t("school.summary")}</h3>
      <table>
        <thead><tr><th>{t("school.student")}</th>{ATTENDANCE_STATUSES.map((s) => <th key={s}>{t(`school.status.${s}`)}</th>)}<th>{t("school.rate")}</th></tr></thead>
        <tbody>
          {rows.data.map((r) => (
            <tr key={r.studentId}><td><bdi>{r.fullName}</bdi></td><td>{r.present}</td><td>{r.late}</td><td>{r.absent}</td><td>{r.excused}</td><td>{r.ratePercent === null ? "-" : `${r.ratePercent}%`}</td></tr>
          ))}
        </tbody>
      </table>
      {staff && <p><a href={attendanceCsvUrl(orgId, classId, from, to)} download>{t("school.csv")}</a></p>}
    </section>
  );
}

function Roster({ orgId, classId, data, onChanged }: { orgId: string; classId: string; data: { teachers: { userId: string; email: string }[]; students: { id: string; fullName: string }[] }; onChanged: () => void }) {
  const { t } = useT();
  const { api } = useApp();
  const all = useAsync(() => api.listStudents(orgId), [orgId, data.students.length]);
  const members = useAsync(() => api.listMembers(orgId), [orgId]);
  const [pick, setPick] = useState(""), [teacher, setTeacher] = useState("");
  const inClass = new Set(data.students.map((s) => s.id)), assigned = new Set(data.teachers.map((x) => x.userId));
  const candidates = all.data?.filter((s) => s.status === "active" && !inClass.has(s.id)) ?? [];
  const teachers = members.data?.filter((m) => ["teacher", "admin", "owner"].includes(m.role) && !assigned.has(m.userId)) ?? [];
  const enrol = useSubmit(async () => { await api.enrol(orgId, classId, pick || candidates[0]!.id); setPick(""); onChanged(); });
  const unenrol = useSubmit(async (id: string) => { await api.unenrol(orgId, classId, id); onChanged(); });
  const assign = useSubmit(async () => { await api.assignTeacher(orgId, classId, teacher || teachers[0]!.userId); setTeacher(""); onChanged(); });
  const unassign = useSubmit(async (id: string) => { await api.removeTeacher(orgId, classId, id); onChanged(); });
  return (
    <section aria-labelledby="rh">
      <h3 id="rh">{t("school.rosterTitle")}</h3>
      <ul className="members">
        {data.students.map((s) => <li key={s.id}><bdi>{s.fullName}</bdi> <button type="button" className="link" aria-label={t("school.removeOf", { name: s.fullName })} disabled={unenrol.busy} onClick={() => void unenrol.run(s.id)}>{t("school.remove")}</button></li>)}
      </ul>
      {candidates.length > 0 && (
        <form onSubmit={enrol.onSubmit()}>
          <Field label={t("school.addStudentToClass")}><select value={pick || candidates[0]!.id} onChange={(e) => setPick(e.target.value)}>{candidates.map((s) => <option key={s.id} value={s.id}>{s.fullName}</option>)}</select></Field>
          <button disabled={enrol.busy}>{t("school.enrol")}</button>
        </form>
      )}
      <h3>{t("school.teachers")}</h3>
      <ul className="members">
        {data.teachers.map((x) => <li key={x.userId}><bdi>{x.email}</bdi> <button type="button" className="link" aria-label={t("school.removeOf", { name: x.email })} disabled={unassign.busy} onClick={() => void unassign.run(x.userId)}>{t("school.remove")}</button></li>)}
      </ul>
      {teachers.length > 0 && (
        <form onSubmit={assign.onSubmit()}>
          <Field label={t("school.assignTeacher")}><select value={teacher || teachers[0]!.userId} onChange={(e) => setTeacher(e.target.value)}>{teachers.map((m) => <option key={m.userId} value={m.userId}>{m.email}</option>)}</select></Field>
          <button disabled={assign.busy}>{t("school.assign")}</button>
        </form>
      )}
      <ErrorText error={enrol.error ?? unenrol.error ?? assign.error ?? unassign.error} />
    </section>
  );
}

function Students({ orgId, version, onChanged }: { orgId: string; version: number; onChanged: () => void }) {
  const { t } = useT();
  const { api } = useApp();
  const [q, setQ] = useState(""), [open, setOpen] = useState<string | null>(null);
  const students = useAsync(() => api.listStudents(orgId, q), [orgId, q, version]);
  const schools = useAsync(() => api.listSchools(orgId), [orgId, version]);
  const [name, setName] = useState(""), [grade, setGrade] = useState("");
  const add = useSubmit(async () => { await api.createStudent(orgId, { schoolId: schools.data![0]!.id, fullName: name, ...(grade && { grade }) }); setName(""); setGrade(""); onChanged(); });
  return (
    <section aria-labelledby="sth">
      <h2 id="sth">{t("school.students")}</h2>
      <Field label={t("school.search")}><input type="search" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
      <ErrorText error={students.error} />
      <ul className="members">
        {students.data?.map((s) => (
          <li key={s.id}>
            <button type="button" className="link" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}><bdi>{s.fullName}</bdi></button>
            {s.grade && <small> {t("school.gradeShort", { grade: s.grade })}</small>}
            {s.status === "withdrawn" && <small> {t("school.withdrawn")}</small>}
            {open === s.id && <StudentDetail orgId={orgId} id={s.id} onChanged={onChanged} />}
          </li>
        ))}
      </ul>
      {schools.data && schools.data.length > 0 && <ImportStudents orgId={orgId} schoolId={schools.data[0]!.id} onChanged={onChanged} />}
      {schools.data && schools.data.length > 0 && (
        <form onSubmit={add.onSubmit()}>
          <Field label={t("school.studentName")}><input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label={t("school.grade")}><input maxLength={50} value={grade} onChange={(e) => setGrade(e.target.value)} /></Field>
          <ErrorText error={add.error} />
          <button disabled={add.busy}>{t("school.addStudent")}</button>
        </form>
      )}
    </section>
  );
}

function StudentDetail({ orgId, id, onChanged }: { orgId: string; id: string; onChanged: () => void }) {
  const { t } = useT();
  const { api } = useApp();
  const d = useAsync(() => api.getStudent(orgId, id), [orgId, id]);
  const [name, setName] = useState(""), [rel, setRel] = useState(""), [phone, setPhone] = useState(""), [mail, setMail] = useState(""), [note, setNote] = useState<string | null>(null);
  const add = useSubmit(async () => { await api.addGuardian(orgId, id, { fullName: name, ...(rel && { relationship: rel }), ...(phone && { phone }), ...(mail && { email: mail }), isPrimary: !d.data!.guardians.length }); setName(""); setRel(""); setPhone(""); setMail(""); d.reload(); });
  const del = useSubmit(async (gid: string) => { await api.removeGuardian(orgId, id, gid); d.reload(); });
  const invite = useSubmit(async (g: { id: string }) => { const r = await api.invitePortal(orgId, id, g.id); setNote(r.emailed ? t("portal.staff.invited") : t("portal.staff.notEmailed")); d.reload(); });
  const revokePortal = useSubmit(async (g: { id: string }) => { await api.revokePortal(orgId, id, g.id); setNote(null); d.reload(); });
  const status = useSubmit(async (s: "active" | "withdrawn") => { await api.setStudentStatus(orgId, id, s); d.reload(); onChanged(); });
  if (d.error) return <ErrorText error={d.error} />;
  if (!d.data) return <p>{t("common.loading")}</p>;
  const w = d.data.student.status === "withdrawn";
  return (
    <div>
      <p><small>{t("school.inClasses")}: <bdi>{d.data.classes.map((c) => c.name).join(", ") || "-"}</bdi></small></p>
      <h4>{t("school.guardians")}</h4>
      <ul>
        {d.data.guardians.map((g) => (
          <li key={g.id}>
            <bdi>{g.fullName}</bdi>{g.relationship && <> ({g.relationship})</>}{g.isPrimary && <> *</>} <bdi dir="ltr">{g.phone}</bdi> <bdi dir="ltr">{g.email}</bdi>
            <button type="button" className="link" aria-label={t("school.removeOf", { name: g.fullName })} disabled={del.busy} onClick={() => void del.run(g.id)}>{t("school.remove")}</button>
            {g.email && <> <small>{t(`portal.staff.${g.portal}`)}</small> <button type="button" className="link" aria-label={t("portal.staff.inviteOf", { name: g.fullName })} disabled={invite.busy} onClick={() => { setNote(null); void invite.run(g); }}>{t(g.portal === "invited" ? "portal.staff.resend" : "portal.staff.invite")}</button></>}
            {g.portal !== "none" && <> <button type="button" className="link" aria-label={t("portal.staff.revokeOf", { name: g.fullName })} disabled={revokePortal.busy} onClick={() => void revokePortal.run(g)}>{t("portal.staff.revoke")}</button></>}
          </li>
        ))}
      </ul>
      <form onSubmit={add.onSubmit()}>
        <Field label={t("school.guardianName")}><input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t("school.relationship")}><input maxLength={50} value={rel} onChange={(e) => setRel(e.target.value)} /></Field>
        <Field label={t("school.phone")}><input dir="ltr" type="tel" maxLength={40} value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <Field label={t("school.email")}><input dir="ltr" type="email" value={mail} onChange={(e) => setMail(e.target.value)} /></Field>
        <button disabled={add.busy}>{t("school.addGuardian")}</button>
      </form>
      {note && <p role="status">{note}</p>}
      <ErrorText error={add.error ?? del.error ?? status.error ?? invite.error ?? revokePortal.error} />
      <button type="button" className="link" disabled={status.busy} onClick={() => void status.run(w ? "active" : "withdrawn")}>{t(w ? "school.reactivate" : "school.withdraw")}</button>
    </div>
  );
}

const SHOWN_ERRORS = 20;
/** Paste or load a CSV, check it (changes nothing), then import. A file with any error is refused whole. */
function ImportStudents({ orgId, schoolId, onChanged }: { orgId: string; schoolId: string; onChanged: () => void }) {
  const { t } = useT();
  const { api } = useApp();
  const [csv, setCsv] = useState(""), [report, setReport] = useState<ImportReport | null>(null);
  const check = useSubmit(async () => { setReport(await api.importStudents(orgId, schoolId, csv, true)); });
  const run = useSubmit(async () => { const r = await api.importStudents(orgId, schoolId, csv, false); setReport(r); if (r.committed) { setCsv(""); onChanged(); } });
  const load = (f: File | undefined) => { if (!f) return; const rd = new FileReader(); rd.onload = () => { setCsv(String(rd.result ?? "")); setReport(null); }; rd.readAsText(f); };
  const ok = !!report && !report.committed && report.errors.length === 0 && report.toCreate > 0;
  return (
    <details>
      <summary>{t("school.import.title")}</summary>
      <p>{t("school.import.hint")}</p>
      <p><code dir="ltr">Name, Grade, Date of Birth, Guardian, Relationship, Phone, Email, Class</code></p>
      <Field label={t("school.import.file")}><input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => load(e.target.files?.[0])} /></Field>
      <Field label={t("school.import.paste")}><textarea dir="ltr" rows={6} maxLength={90000} value={csv} onChange={(e) => { setCsv(e.target.value); setReport(null); }} /></Field>
      <ErrorText error={check.error ?? run.error} />
      <button type="button" disabled={!csv.trim() || check.busy || run.busy} onClick={() => void check.run()}>{t("school.import.check")}</button>
      {ok && <> <button type="button" disabled={run.busy} onClick={() => void run.run()}>{t("school.import.run", { n: String(report.toCreate) })}</button></>}
      {report?.committed && <p role="status">{t("school.import.done", { n: String(report.created), d: String(report.duplicates.length) })}</p>}
      {report && !report.committed && (
        <div>
          <p role="status">{t("school.import.summary", { total: String(report.total), n: String(report.toCreate), d: String(report.duplicates.length) })}</p>
          {report.ignoredColumns.length > 0 && <p><small>{t("school.import.ignored", { cols: report.ignoredColumns.join(", ") })}</small></p>}
          {report.errors.length > 0 && (
            <>
              <p role="alert">{t("school.import.refused")}</p>
              <ul>{report.errors.slice(0, SHOWN_ERRORS).map((e, i) => <li key={i}>{t("school.import.errorLine", { line: String(e.line), message: e.message })}</li>)}</ul>
              {report.errors.length > SHOWN_ERRORS && <p>{t("school.import.moreErrors", { n: String(report.errors.length - SHOWN_ERRORS) })}</p>}
            </>
          )}
        </div>
      )}
    </details>
  );
}

/** Per school: email guardians when a child is marked absent (off until a school opts in). */
function Notify({ orgId, schools, onChanged }: { orgId: string; schools: { id: string; name: string; notifyAbsent: boolean; notifyLang: "en" | "ar" | "ur"; remindOverdue: boolean }[]; onChanged: () => void }) {
  const { t } = useT();
  const { api } = useApp();
  const set = useSubmit(async (id: string, p: { notifyAbsent?: boolean; notifyLang?: "en" | "ar" | "ur"; remindOverdue?: boolean }) => { await api.setSchoolNotify(orgId, id, p); onChanged(); });
  return (
    <section aria-labelledby="nh">
      <h2 id="nh">{t("school.notify.title")}</h2>
      <p>{t("school.notify.hint")}</p>
      {schools.map((s) => (
        <div key={s.id}>
          <label><input type="checkbox" checked={s.notifyAbsent} disabled={set.busy} onChange={(e) => void set.run(s.id, { notifyAbsent: e.target.checked })} /> <bdi>{schools.length > 1 ? `${s.name}: ` : ""}</bdi>{t("school.notify.absent")}</label>
          <div><label><input type="checkbox" checked={s.remindOverdue} disabled={set.busy} onChange={(e) => void set.run(s.id, { remindOverdue: e.target.checked })} /> <bdi>{schools.length > 1 ? `${s.name}: ` : ""}</bdi>{t("school.notify.remind")}</label></div>
          {(s.notifyAbsent || s.remindOverdue) && (
            <Field label={t("school.notify.lang")}>
              <select value={s.notifyLang} disabled={set.busy} onChange={(e) => void set.run(s.id, { notifyLang: e.target.value as "en" | "ar" | "ur" })}>
                <option value="en">English</option><option value="ar">العربية</option><option value="ur">اردو</option>
              </select>
            </Field>
          )}
        </div>
      ))}
      <ErrorText error={set.error} />
    </section>
  );
}

/** Fees: bill a class or a student, record payments, email the private pay link, void. Owners and admins only. */
function Fees({ orgId, canWrite, version }: { orgId: string; canWrite: boolean; version: number }) {
  const { t, locale } = useT();
  const { api } = useApp();
  const [v, setV] = useState(0);
  const charges = useAsync(() => api.listFees(orgId), [orgId, version, v]);
  const classes = useAsync(() => api.listClasses(orgId), [orgId, version]);
  const students = useAsync(() => api.listStudents(orgId), [orgId, version]);
  const [target, setTarget] = useState(""), [desc, setDesc] = useState(""), [amount, setAmount] = useState(""), [due, setDue] = useState(dateIn(30, Date.parse(localToday())));
  const [msg, setMsg] = useState<string | null>(null), [open, setOpen] = useState<string | null>(null);
  const targets = [...(classes.data ?? []).map((k) => ({ key: `c:${k.id}`, label: t("fees.targetClass", { name: k.name }) })), ...(students.data ?? []).filter((s) => s.status === "active").map((s) => ({ key: `s:${s.id}`, label: t("fees.targetStudent", { name: s.fullName }) }))];
  const cents = parseMoney(amount);
  const create = useSubmit(async () => {
    const [kind, id] = (target || targets[0]!.key).split(":");
    const r = await api.createFees(orgId, { ...(kind === "c" ? { classId: id! } : { studentIds: [id!] }), description: desc, amountCents: cents!, dueOn: due });
    setMsg(t("fees.created", { n: String(r.created) })); setDesc(""); setAmount(""); setV((x) => x + 1);
  });
  const send = useSubmit(async (c: Charge) => { const r = await api.sendInvoice(orgId, c.id); setMsg(r.failed ? t("fees.sentFailed", { n: String(r.failed) }) : t("fees.sent", { n: String(r.sent) })); });
  const del = useSubmit(async (c: Charge) => { await api.voidFee(orgId, c.id); setV((x) => x + 1); });
  const remind = useSubmit(async () => { const r = await api.sendReminders(orgId); setMsg(r.charges === 0 ? t("fees.remindNone") : r.failed ? t("fees.remindSomeFailed", { n: String(r.sent), f: String(r.failed) }) : t("fees.reminded", { n: String(r.sent), c: String(r.charges) })); setV((x) => x + 1); });
  return (
    <section aria-labelledby="fh">
      <h2 id="fh">{t("fees.title")}</h2>
      <ErrorText error={charges.error ?? send.error ?? del.error ?? remind.error} />
      {msg && <p role="status">{msg}</p>}
      {charges.data?.length === 0 && <p>{t("fees.none")}</p>}
      <ul className="members">
        {charges.data?.map((c) => (
          <li key={c.id}>
            <bdi>{c.studentName}</bdi> &middot; <bdi>{c.description}</bdi> &middot; <span>{formatMoney(c.balanceCents, c.currency, locale)} / {formatMoney(c.amountCents, c.currency, locale)}</span> &middot; <small>{t(`fees.status.${c.status}`)} ({c.dueOn})</small>
            {canWrite && c.status !== "void" && c.status !== "paid" && <> <button type="button" className="link" aria-label={t("fees.recordOf", { name: c.studentName, item: c.description })} onClick={() => { setMsg(null); setOpen(open === c.id ? null : c.id); }}>{t("fees.record")}</button>
              <button type="button" className="link" aria-label={t("fees.sendOf", { name: c.studentName, item: c.description })} disabled={send.busy} onClick={() => { setMsg(null); void send.run(c); }}>{t("fees.send")}</button></>}
            {canWrite && c.status !== "void" && c.paidCents === 0 && <> <button type="button" className="link" aria-label={t("fees.voidOf", { name: c.studentName, item: c.description })} disabled={del.busy} onClick={() => void del.run(c)}>{t("fees.void")}</button></>}
            {open === c.id && <RecordPayment orgId={orgId} charge={c} onDone={(no) => { setOpen(null); setMsg(t("fees.receipt", { no })); setV((x) => x + 1); }} />}
          </li>
        ))}
      </ul>
      <p><a href={feesCsvUrl(orgId)} download>{t("fees.csv")}</a>{canWrite && <> <button type="button" className="link" disabled={remind.busy} onClick={() => { setMsg(null); void remind.run(); }}>{t("fees.remind")}</button></>}</p>
      {canWrite && targets.length > 0 && (
        <form onSubmit={create.onSubmit()}>
          <h3>{t("fees.new")}</h3>
          <Field label={t("fees.target")}><select value={target || targets[0]!.key} onChange={(e) => setTarget(e.target.value)}>{targets.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></Field>
          <Field label={t("fees.description")}><input required maxLength={200} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
          <Field label={t("fees.amountField")}><input dir="ltr" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label={t("fees.dueOn")}><input dir="ltr" type="date" required value={due} onChange={(e) => setDue(e.target.value)} /></Field>
          {amount.trim() && (cents === null || cents <= 0) && <p role="alert">{t("fees.badAmount")}</p>}
          <ErrorText error={create.error} />
          <button disabled={create.busy || cents === null || cents <= 0}>{t("fees.create")}</button>
        </form>
      )}
    </section>
  );
}

function RecordPayment({ orgId, charge, onDone }: { orgId: string; charge: Charge; onDone: (receiptNo: string) => void }) {
  const { t } = useT();
  const { api } = useApp();
  const [amount, setAmount] = useState((charge.balanceCents / 100).toFixed(2)), [method, setMethod] = useState<FeeMethod>("cash"), [note, setNote] = useState("");
  const cents = parseMoney(amount);
  const rec = useSubmit(async () => { const r = await api.recordFeePayment(orgId, charge.id, { amountCents: cents!, method, ...(note && { note }) }); onDone(r.receiptNo); });
  return (
    <form onSubmit={rec.onSubmit()}>
      <Field label={t("fees.payAmount")}><input dir="ltr" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      <Field label={t("fees.method")}><select value={method} onChange={(e) => setMethod(e.target.value as FeeMethod)}>{FEE_METHODS.map((m) => <option key={m} value={m}>{t(`fees.method.${m}`)}</option>)}</select></Field>
      <Field label={t("fees.note")}><input maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <ErrorText error={rec.error} />
      <button disabled={rec.busy || cents === null || cents === 0}>{t("fees.recordSubmit")}</button>
    </form>
  );
}

/** Admissions: publish the application page of a school, and work the applications received. */
function Admissions({ orgId, version, onChanged }: { orgId: string; version: number; onChanged: () => void }) {
  const { t } = useT();
  const { api } = useApp();
  const schools = useAsync(() => api.listSchools(orgId), [orgId, version]);
  const [filter, setFilter] = useState<ApplicationStatus | "">("");
  const apps = useAsync(() => api.listApplications(orgId, filter || undefined), [orgId, filter, version]);
  const classes = useAsync(() => api.listClasses(orgId), [orgId, version]);
  const [slugs, setSlugs] = useState<Record<string, string>>({}), [classPick, setClassPick] = useState<Record<string, string>>({}), [msg, setMsg] = useState<string | null>(null);
  const saveSchool = useSubmit(async (id: string, p: { acceptingApplications?: boolean; slug?: string }) => { await api.setSchoolNotify(orgId, id, p); onChanged(); });
  const status = useSubmit(async (a: Application, s: Exclude<ApplicationStatus, "enrolled">) => { await api.setApplicationStatus(orgId, a.id, s); onChanged(); });
  const enrol = useSubmit(async (a: Application) => { await api.enrollApplication(orgId, a.id, classPick[a.id] || undefined); setMsg(t("apply.staff.enrolled", { name: a.childName })); onChanged(); });
  const slugOf = (s: { id: string; name: string; slug: string | null }) => slugs[s.id] ?? s.slug ?? s.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return (
    <section aria-labelledby="adh">
      <h2 id="adh">{t("apply.staff.title")}</h2>
      {schools.data?.map((s) => (
        <div key={s.id}>
          <Field label={t("apply.staff.slug")} hint={t("apply.staff.slugHint")}><input dir="ltr" maxLength={60} value={slugOf(s)} onChange={(e) => setSlugs({ ...slugs, [s.id]: e.target.value.toLowerCase() })} /></Field>
          <label><input type="checkbox" checked={s.acceptingApplications} disabled={saveSchool.busy || (!s.acceptingApplications && slugOf(s).length < 3)} onChange={(e) => void saveSchool.run(s.id, { slug: slugOf(s), acceptingApplications: e.target.checked })} /> <bdi>{schools.data!.length > 1 ? `${s.name}: ` : ""}</bdi>{t("apply.staff.accepting")}</label>
          {s.acceptingApplications && s.slug && <p><small>{t("apply.staff.link")}: <bdi dir="ltr">{`${location.origin}/apply/${s.slug}`}</bdi></small></p>}
          {s.slug && slugOf(s) !== s.slug && <button type="button" className="link" disabled={saveSchool.busy} onClick={() => void saveSchool.run(s.id, { slug: slugOf(s) })}>{t("apply.staff.saveSlug")}</button>}
        </div>
      ))}
      <ErrorText error={schools.error ?? saveSchool.error ?? apps.error ?? status.error ?? enrol.error} />
      {msg && <p role="status">{msg}</p>}
      <Field label={t("apply.staff.filter")}><select value={filter} onChange={(e) => setFilter(e.target.value as ApplicationStatus | "")}><option value="">{t("apply.staff.all")}</option>{APPLICATION_STATUSES.map((s) => <option key={s} value={s}>{t(`apply.status.${s}`)}</option>)}</select></Field>
      {apps.data?.length === 0 && <p>{t("apply.staff.none")}</p>}
      <ul className="members">
        {apps.data?.map((a) => (
          <li key={a.id}>
            <strong><bdi>{a.childName}</bdi></strong>{a.grade && <small> ({t("school.gradeShort", { grade: a.grade })})</small>} &middot; <bdi>{a.guardianName}</bdi> <bdi dir="ltr">{a.guardianEmail}</bdi> {a.guardianPhone && <bdi dir="ltr">{a.guardianPhone}</bdi>}
            {a.notes && <div><small><bdi>{a.notes}</bdi></small></div>}
            {a.status === "enrolled" ? <small> {t("apply.status.enrolled")}</small> : (
              <>
                <select aria-label={t("apply.staff.statusOf", { name: a.childName })} value={a.status} disabled={status.busy} onChange={(e) => void status.run(a, e.target.value as Exclude<ApplicationStatus, "enrolled">)}>
                  {APPLICATION_STATUSES.filter((s) => s !== "enrolled").map((s) => <option key={s} value={s}>{t(`apply.status.${s}`)}</option>)}
                </select>
                {a.status === "accepted" && (
                  <>
                    <select aria-label={t("apply.staff.classFor", { name: a.childName })} value={classPick[a.id] ?? ""} onChange={(e) => setClassPick({ ...classPick, [a.id]: e.target.value })}>
                      <option value="">{t("apply.staff.noClass")}</option>{classes.data?.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
                    </select>
                    <button type="button" aria-label={t("apply.staff.enrolOf", { name: a.childName })} disabled={enrol.busy} onClick={() => { setMsg(null); void enrol.run(a); }}>{t("apply.staff.enrol")}</button>
                  </>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Grades of one class: assessments, a gradebook to enter scores, and each student's average. */
function Grades({ orgId, classId, staff, canGrade, students }: { orgId: string; classId: string; staff: boolean; canGrade: boolean; students: number }) {
  const { t } = useT();
  const { api } = useApp();
  const [v, setV] = useState(0), [open, setOpen] = useState<string | null>(null), [confirming, setConfirming] = useState<string | null>(null);
  const list = useAsync(() => api.listAssessments(orgId, classId), [orgId, classId, v, students]);
  const summary = useAsync(() => api.gradeSummary(orgId, classId), [orgId, classId, v, students]);
  const [title, setTitle] = useState(""), [max, setMax] = useState("10"), [date, setDate] = useState(localToday());
  const maxPoints = parseScore(max);
  const create = useSubmit(async () => { const r = await api.createAssessment(orgId, classId, { title, maxPoints: maxPoints as number, heldOn: date }); setTitle(""); setV((x) => x + 1); setOpen(r.id); });
  const del = useSubmit(async (id: string) => { await api.deleteAssessment(orgId, id); setConfirming(null); if (open === id) setOpen(null); setV((x) => x + 1); });
  return (
    <section aria-labelledby="gh">
      <h3 id="gh">{t("grades.title")}</h3>
      <ErrorText error={list.error ?? summary.error ?? del.error} />
      {list.data?.length === 0 && <p>{t("grades.none")}</p>}
      <ul className="members">
        {list.data?.map((a) => (
          <li key={a.id}>
            <strong><bdi>{a.title}</bdi></strong> <small>{a.heldOn} &middot; {t("grades.outOf", { n: String(a.maxPoints) })} &middot; {t("grades.gradedOf", { g: String(a.graded), n: String(a.enrolled) })}{a.averagePercent !== null && <> &middot; {t("grades.avg", { p: String(a.averagePercent) })}</>}</small>
            {canGrade && <> <button type="button" className="link" aria-label={t("grades.enterOf", { title: a.title })} aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)}>{t("grades.enter")}</button>
              {confirming === a.id
                ? <><button type="button" aria-label={t("grades.confirmDeleteOf", { title: a.title })} disabled={del.busy} onClick={() => void del.run(a.id)}>{t("grades.confirmDelete")}</button> <button type="button" className="link" onClick={() => setConfirming(null)}>{t("members.cancel")}</button></>
                : <button type="button" className="link" aria-label={t("grades.deleteOf", { title: a.title })} onClick={() => setConfirming(a.id)}>{t("grades.delete")}</button>}</>}
            {open === a.id && canGrade && <Gradebook orgId={orgId} assessmentId={a.id} onSaved={() => setV((x) => x + 1)} />}
          </li>
        ))}
      </ul>
      {canGrade && (
        <form onSubmit={create.onSubmit()}>
          <Field label={t("grades.titleField")}><input required maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <Field label={t("grades.maxField")}><input dir="ltr" inputMode="decimal" required value={max} onChange={(e) => setMax(e.target.value)} /></Field>
          <Field label={t("grades.dateField")}><input dir="ltr" type="date" required value={date} onChange={(e) => setDate(e.target.value || localToday())} /></Field>
          {(maxPoints === undefined || maxPoints === null || maxPoints <= 0) && <p role="alert">{t("grades.badMax")}</p>}
          <ErrorText error={create.error} />
          <button disabled={create.busy || !maxPoints || maxPoints <= 0}>{t("grades.add")}</button>
        </form>
      )}
      {!!summary.data?.students.length && summary.data.students.some((s) => s.gradedCount > 0) && (
        <>
          <h4>{t("grades.averages")}</h4>
          <table>
            <thead><tr><th>{t("school.student")}</th><th>{t("grades.gradedCol")}</th><th>{t("grades.points")}</th><th>{t("grades.average")}</th></tr></thead>
            <tbody>{summary.data.students.map((s) => <tr key={s.studentId}><td><bdi>{s.fullName}</bdi></td><td>{s.gradedCount}</td><td>{s.possible ? `${s.earned} / ${s.possible}` : "-"}</td><td>{s.percent === null ? "-" : `${s.percent}%`}</td></tr>)}</tbody>
          </table>
          {summary.data.classAveragePercent !== null && <p>{t("grades.classAverage", { p: String(summary.data.classAveragePercent) })}</p>}
        </>
      )}
      {staff && <p><a href={gradesCsvUrl(orgId, classId)} download>{t("grades.csv")}</a></p>}
    </section>
  );
}

function Gradebook({ orgId, assessmentId, onSaved }: { orgId: string; assessmentId: string; onSaved: () => void }) {
  const { t } = useT();
  const { api } = useApp();
  const gb = useAsync(() => api.getGradebook(orgId, assessmentId), [orgId, assessmentId]);
  const [text, setText] = useState<Record<string, string>>({}), [saved, setSaved] = useState(false);
  useEffect(() => { if (gb.data) setText(Object.fromEntries(gb.data.rows.map((r) => [r.studentId, r.score === null ? "" : String(r.score)]))); }, [gb.data]);
  const max = gb.data?.assessment.maxPoints ?? 0;
  const parsed = Object.fromEntries(Object.entries(text).map(([id, x]) => [id, parseScore(x)]));
  const invalid = (id: string) => parsed[id] === undefined || (typeof parsed[id] === "number" && (parsed[id] as number) > max);
  const anyInvalid = Object.keys(text).some(invalid);
  const save = useSubmit(async () => { await api.saveGrades(orgId, assessmentId, Object.entries(parsed).map(([studentId, score]) => ({ studentId, score: score as number | null }))); setSaved(true); onSaved(); });
  if (gb.error) return <ErrorText error={gb.error} />;
  if (!gb.data) return <p>{t("common.loading")}</p>;
  return (
    <form onSubmit={save.onSubmit()} aria-label={t("grades.gradebookOf", { title: gb.data.assessment.title })}>
      {gb.data.rows.length === 0 && <p>{t("school.emptyRoster")}</p>}
      {gb.data.rows.map((r) => (
        <div key={r.studentId}>
          <label><bdi>{r.fullName}</bdi> <input dir="ltr" inputMode="decimal" aria-label={t("grades.scoreOf", { name: r.fullName, max: String(max) })} aria-invalid={invalid(r.studentId)} value={text[r.studentId] ?? ""} onChange={(e) => { setSaved(false); setText({ ...text, [r.studentId]: e.target.value }); }} /> / {max}</label>
          {invalid(r.studentId) && <small role="alert"> {t("grades.badScore", { max: String(max) })}</small>}
        </div>
      ))}
      <ErrorText error={save.error} />
      {saved && <p role="status">{t("grades.saved")}</p>}
      {gb.data.rows.length > 0 && <button disabled={save.busy || anyInvalid}>{t("grades.save")}</button>}
    </form>
  );
}

/** Teachers (and staff): write a short comment per student for the reporting period that is still open. */
function ReportComments({ orgId, classId }: { orgId: string; classId: string }) {
  const { t } = useT();
  const { api } = useApp();
  const periods = useAsync(() => api.listReportPeriods(orgId), [orgId]);
  const open = periods.data?.filter((p) => !p.published) ?? [];
  const [periodId, setPeriodId] = useState("");
  const pid = periodId || open[0]?.id || "";
  const rows = useAsync(() => (pid ? api.listReportComments(orgId, pid, classId) : Promise.resolve([])), [orgId, classId, pid]);
  const [text, setText] = useState<Record<string, string>>({}), [saved, setSaved] = useState<string | null>(null);
  useEffect(() => { if (rows.data) setText(Object.fromEntries(rows.data.map((r) => [r.studentId, r.comment ?? ""]))); }, [rows.data]);
  const save = useSubmit(async (studentId: string, name: string) => { await api.saveReportComment(orgId, pid, classId, studentId, text[studentId] ?? ""); setSaved(name); });
  if (!open.length) return null;
  return (
    <section aria-labelledby="rch">
      <h3 id="rch">{t("reports.comments")}</h3>
      <Field label={t("reports.period")}><select value={pid} onChange={(e) => { setSaved(null); setPeriodId(e.target.value); }}>{open.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <ErrorText error={rows.error ?? save.error} />
      {rows.data?.map((r) => (
        <div key={r.studentId}>
          <Field label={t("reports.commentFor", { name: r.fullName })}><textarea rows={2} maxLength={1000} value={text[r.studentId] ?? ""} onChange={(e) => { setSaved(null); setText({ ...text, [r.studentId]: e.target.value }); }} /></Field>
          <button type="button" aria-label={t("reports.saveFor", { name: r.fullName })} disabled={save.busy} onClick={() => void save.run(r.studentId, r.fullName)}>{t("reports.save")}</button>
        </div>
      ))}
      {saved && <p role="status">{t("reports.saved", { name: saved })}</p>}
    </section>
  );
}

/** Staff: define periods, publish (freezes a card per student), and open any published card. */
function ReportPeriods({ orgId, version }: { orgId: string; version: number }) {
  const { t } = useT();
  const { api } = useApp();
  const [v, setV] = useState(0), [confirming, setConfirming] = useState<string | null>(null), [viewing, setViewing] = useState<string | null>(null), [msg, setMsg] = useState<string | null>(null);
  const periods = useAsync(() => api.listReportPeriods(orgId), [orgId, version, v]);
  const schools = useAsync(() => api.listSchools(orgId), [orgId, version]);
  const [name, setName] = useState(""), [from, setFrom] = useState(""), [to, setTo] = useState("");
  const create = useSubmit(async () => { await api.createReportPeriod(orgId, { schoolId: schools.data![0]!.id, name, startsOn: from, endsOn: to }); setName(""); setV((x) => x + 1); });
  const publish = useSubmit(async (id: string) => { const r = await api.publishReportPeriod(orgId, id); setConfirming(null); setMsg(t("reports.published", { n: String(r.published) })); setV((x) => x + 1); });
  return (
    <section aria-labelledby="rph">
      <h2 id="rph">{t("reports.title")}</h2>
      <ErrorText error={periods.error ?? publish.error} />
      {msg && <p role="status">{msg}</p>}
      {periods.data?.length === 0 && <p>{t("reports.none")}</p>}
      <ul className="members">
        {periods.data?.map((p) => (
          <li key={p.id}>
            <strong><bdi>{p.name}</bdi></strong> <small>{p.startsOn} - {p.endsOn} &middot; {p.published ? t("reports.statusPublished", { n: String(p.cards) }) : t("reports.statusDraft")}</small>
            {!p.published && (confirming === p.id
              ? <> <small>{t("reports.confirmHint")}</small> <button type="button" aria-label={t("reports.confirmPublishOf", { name: p.name })} disabled={publish.busy} onClick={() => void publish.run(p.id)}>{t("reports.confirmPublish")}</button> <button type="button" className="link" onClick={() => setConfirming(null)}>{t("members.cancel")}</button></>
              : <> <button type="button" className="link" aria-label={t("reports.publishOf", { name: p.name })} onClick={() => { setMsg(null); setConfirming(p.id); }}>{t("reports.publish")}</button></>)}
            {p.published && <> <button type="button" className="link" aria-expanded={viewing === p.id} aria-label={t("reports.viewOf", { name: p.name })} onClick={() => setViewing(viewing === p.id ? null : p.id)}>{t("reports.view")}</button></>}
            {viewing === p.id && <Cards orgId={orgId} periodId={p.id} />}
          </li>
        ))}
      </ul>
      {schools.data && schools.data.length > 0 && (
        <form onSubmit={create.onSubmit()}>
          <h3>{t("reports.new")}</h3>
          <Field label={t("reports.name")}><input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label={t("reports.from")}><input dir="ltr" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label={t("reports.to")}><input dir="ltr" type="date" required value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <ErrorText error={create.error} />
          <button disabled={create.busy || !!from && !!to && to < from}>{t("reports.create")}</button>
        </form>
      )}
    </section>
  );
}

function Cards({ orgId, periodId }: { orgId: string; periodId: string }) {
  const { t } = useT();
  const { api } = useApp();
  const list = useAsync(() => api.listReportCards(orgId, periodId), [orgId, periodId]);
  const [open, setOpen] = useState<string | null>(null);
  const card = useAsync(() => (open ? api.getReportCard(orgId, periodId, open) : Promise.resolve(null)), [orgId, periodId, open]);
  return (
    <div>
      <ErrorText error={list.error ?? card.error} />
      <ul>{list.data?.map((c) => <li key={c.studentId}><button type="button" className="link" aria-label={t("reports.openCardOf", { name: c.fullName })} aria-expanded={open === c.studentId} onClick={() => setOpen(open === c.studentId ? null : c.studentId)}><bdi>{c.fullName}</bdi></button></li>)}</ul>
      {open && card.data && <ReportCard card={card.data} />}
    </div>
  );
}
