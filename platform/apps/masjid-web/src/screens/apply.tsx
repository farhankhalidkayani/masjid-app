import { useState } from "react";
import { ApiError, type Api } from "../api.ts";
import { useT } from "../i18n.tsx";
import { ErrorText, Field, useAsync, useSubmit } from "../ui.tsx";

/** Public admissions form: no login. Answers the same whether or not it was a repeat; a hidden field catches form-filling bots. */
export function ApplyPage({ api, slug }: { api: Api; slug: string }) {
  const { t } = useT();
  const school = useAsync(() => api.publicAdmissions(slug), [slug]);
  const [f, setF] = useState({ childName: "", dateOfBirth: "", grade: "", guardianName: "", guardianEmail: "", guardianPhone: "", notes: "", website: "" });
  const [done, setDone] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const send = useSubmit(async () => {
    await api.apply(slug, { childName: f.childName, guardianName: f.guardianName, guardianEmail: f.guardianEmail, ...(f.dateOfBirth && { dateOfBirth: f.dateOfBirth }), ...(f.grade && { grade: f.grade }), ...(f.guardianPhone && { guardianPhone: f.guardianPhone }), ...(f.notes && { notes: f.notes }), ...(f.website && { website: f.website }) });
    setDone(true);
  });
  if (school.loading && !school.data) return <p>{t("common.loading")}</p>;
  if (school.error instanceof ApiError && school.error.status === 404) return <section><h1>{t("apply.title")}</h1><p>{t("apply.closed")}</p></section>;
  if (school.error) return <section><h1>{t("apply.title")}</h1><ErrorText error={school.error} /></section>;
  if (done) return <section><h1>{t("apply.title")}</h1><p role="status">{t("apply.thanks")}</p></section>;
  return (
    <form onSubmit={send.onSubmit()} aria-labelledby="h">
      <h1 id="h">{t("apply.titleAt", { school: school.data!.schoolName })}</h1>
      <p>{t("apply.intro")}</p>
      <Field label={t("apply.childName")}><input required maxLength={200} value={f.childName} onChange={set("childName")} /></Field>
      <Field label={t("apply.dob")}><input dir="ltr" type="date" value={f.dateOfBirth} onChange={set("dateOfBirth")} /></Field>
      <Field label={t("apply.grade")}><input maxLength={50} value={f.grade} onChange={set("grade")} /></Field>
      <Field label={t("apply.guardianName")}><input required maxLength={200} autoComplete="name" value={f.guardianName} onChange={set("guardianName")} /></Field>
      <Field label={t("apply.email")}><input required dir="ltr" type="email" autoComplete="email" value={f.guardianEmail} onChange={set("guardianEmail")} /></Field>
      <Field label={t("apply.phone")}><input dir="ltr" type="tel" maxLength={40} autoComplete="tel" value={f.guardianPhone} onChange={set("guardianPhone")} /></Field>
      <Field label={t("apply.notes")}><textarea maxLength={1000} rows={4} value={f.notes} onChange={set("notes")} /></Field>
      <div className="trap" aria-hidden="true"><label>Website<input tabIndex={-1} autoComplete="off" name="website" value={f.website} onChange={set("website")} /></label></div>
      <ErrorText error={send.error} />
      <button disabled={send.busy}>{t("apply.submit")}</button>
    </form>
  );
}
