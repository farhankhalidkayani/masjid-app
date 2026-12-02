import { useT } from "../i18n.tsx";
import type { ReportCardSnapshot } from "../api.ts";

/** A frozen report card: per class the attendance counts, the scored grades in the period, the average and the teacher's comment. Printable. */
export function ReportCard({ card }: { card: ReportCardSnapshot }) {
  const { t } = useT();
  return (
    <article className="report-card" aria-label={t("reports.cardOf", { name: card.student.name, period: card.period.name })}>
      <h3><bdi>{card.school}</bdi></h3>
      <p><strong><bdi>{card.student.name}</bdi></strong>{card.student.grade && <> &middot; {t("school.gradeShort", { grade: card.student.grade })}</>} &middot; <bdi>{card.period.name}</bdi> ({card.period.startsOn} - {card.period.endsOn})</p>
      {card.classes.length === 0 && <p>{t("reports.noClasses")}</p>}
      {card.classes.map((c) => (
        <section key={c.name}>
          <h4><bdi>{c.name}</bdi></h4>
          <p>{t("reports.attendance", { p: String(c.attendance.present), l: String(c.attendance.late), a: String(c.attendance.absent), e: String(c.attendance.excused) })}</p>
          {c.grades.length > 0 ? (
            <table>
              <thead><tr><th>{t("reports.assessment")}</th><th>{t("grades.dateField")}</th><th>{t("reports.score")}</th></tr></thead>
              <tbody>{c.grades.map((g, i) => <tr key={i}><td><bdi>{g.title}</bdi></td><td>{g.heldOn}</td><td>{g.score} / {g.max}</td></tr>)}</tbody>
            </table>
          ) : <p>{t("reports.noGrades")}</p>}
          {c.averagePercent !== null && <p><strong>{t("reports.average", { p: String(c.averagePercent) })}</strong></p>}
          {c.comment && <blockquote><bdi>{c.comment}</bdi></blockquote>}
        </section>
      ))}
      <p className="no-print"><button type="button" onClick={() => window.print()}>{t("reports.print")}</button></p>
    </article>
  );
}
