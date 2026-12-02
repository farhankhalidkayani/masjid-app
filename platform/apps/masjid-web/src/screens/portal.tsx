import { useEffect, useRef, useState } from "react";
import { ApiError, type Api, type PortalChild } from "../api.ts";
import { useT } from "../i18n.tsx";
import { formatMoney, leave } from "../logic.ts";
import { Link, queryParam } from "../router.tsx";
import { ErrorText, useApp, useAsync, useSubmit } from "../ui.tsx";
import { ReportCard } from "./reportcard.tsx";

/** Opened from the invitation email, after signing in with the invited address. The token is single-use, so it is sent once. */
export function AcceptPortalInvite({ api }: { api: Api }) {
  const { t } = useT();
  const [state, setState] = useState<"working" | { children: number } | "fail">("working");
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    api.portalAccept(queryParam("token") ?? "").then((r) => setState(r), () => setState("fail"));
  }, [api]);
  if (state === "working") return <p>{t("portal.accepting")}</p>;
  if (state === "fail") return <section><h1>{t("portal.failTitle")}</h1><p>{t("portal.failBody")}</p><p><Link to="/">{t("notFound.home")}</Link></p></section>;
  return <section><h1>{t("portal.okTitle")}</h1><p>{t("portal.okBody", { n: String(state.children) })}</p><p><Link to="/portal">{t("portal.open")}</Link></p></section>;
}

/** The parent portal: each linked child's recent attendance, grades and fees (with a Pay button for what is owed). */
export function PortalPage() {
  const { t } = useT();
  const { api } = useApp();
  const kids = useAsync(() => api.portalChildren(), []);
  const status = queryParam("status");
  return (
    <section aria-labelledby="h">
      <h1 id="h">{t("portal.title")}</h1>
      {status === "thanks" && <p role="status">{t("pay.thanks")}</p>}
      {status === "cancelled" && <p role="status">{t("pay.cancelled")}</p>}
      <ErrorText error={kids.error} />
      {kids.loading && !kids.data && <p>{t("common.loading")}</p>}
      {kids.data?.length === 0 && <p>{t("portal.none")}</p>}
      {kids.data?.map((k) => <Child key={k.studentId} kid={k} />)}
    </section>
  );
}

function Child({ kid }: { kid: PortalChild }) {
  const { t, locale } = useT();
  const { api } = useApp();
  const o = useAsync(() => api.portalOverview(kid.studentId), [kid.studentId]);
  const reports = useAsync(() => api.portalReports(kid.studentId), [kid.studentId]);
  const [openReport, setOpenReport] = useState<string | null>(null);
  const pay = useSubmit(async (chargeId: string) => { const r = await api.portalPay(chargeId); if (r.url.startsWith("https://")) leave.to(r.url); });
  return (
    <section aria-labelledby={`k-${kid.studentId}`}>
      <h2 id={`k-${kid.studentId}`}><bdi>{kid.fullName}</bdi></h2>
      <p><small><bdi>{kid.schoolName}</bdi>{kid.grade && <> &middot; {t("school.gradeShort", { grade: kid.grade })}</>}{kid.classes.length > 0 && <> &middot; <bdi>{kid.classes.join(", ")}</bdi></>}</small></p>
      <ErrorText error={o.error ?? pay.error} />
      {o.data && (
        <>
          <h3>{t("portal.fees")}</h3>
          {o.data.fees.length === 0 && <p>{t("portal.noFees")}</p>}
          <ul>
            {o.data.fees.map((f) => {
              const balance = f.amountCents - f.paidCents;
              return (
                <li key={f.id}>
                  <bdi>{f.description}</bdi> &middot; {formatMoney(balance, f.currency, locale)} / {formatMoney(f.amountCents, f.currency, locale)} &middot; <small>{t(`fees.status.${f.status}`)} ({f.dueOn})</small>
                  {balance > 0 && <> <button type="button" aria-label={t("portal.payOf", { item: f.description, name: kid.fullName })} disabled={pay.busy} onClick={() => void pay.run(f.id)}>{t("portal.pay", { amount: formatMoney(balance, f.currency, locale) })}</button></>}
                </li>
              );
            })}
          </ul>
          <h3>{t("portal.attendance")}</h3>
          {o.data.attendance.length === 0 && <p>{t("portal.noAttendance")}</p>}
          <ul>{o.data.attendance.slice(0, 15).map((a, i) => <li key={i}>{a.date} &middot; <bdi>{a.class}</bdi> &middot; {t(`school.status.${a.status}`)}{a.note && <> &middot; <small><bdi>{a.note}</bdi></small></>}</li>)}</ul>
          <h3>{t("reports.portalTitle")}</h3>
          <ErrorText error={reports.error} />
          {reports.data?.length === 0 && <p>{t("reports.portalNone")}</p>}
          <ul>
            {reports.data?.map((r) => (
              <li key={r.periodName}>
                <button type="button" className="link" aria-expanded={openReport === r.periodName} aria-label={t("reports.openOf", { period: r.periodName, name: kid.fullName })} onClick={() => setOpenReport(openReport === r.periodName ? null : r.periodName)}><bdi>{r.periodName}</bdi></button> <small>{t("reports.publishedOn", { date: r.publishedAt.slice(0, 10) })}</small>
                {openReport === r.periodName && <ReportCard card={r.snapshot} />}
              </li>
            ))}
          </ul>
          <h3>{t("portal.grades")}</h3>
          {o.data.grades.length === 0 && <p>{t("portal.noGrades")}</p>}
          <ul>{o.data.grades.map((g, i) => <li key={i}><bdi>{g.title}</bdi> &middot; <bdi>{g.class}</bdi> &middot; {g.heldOn} &middot; <strong>{g.score} / {g.max}</strong></li>)}</ul>
        </>
      )}
    </section>
  );
}
