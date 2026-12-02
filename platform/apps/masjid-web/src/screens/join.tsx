import { useState } from "react";
import type { Api } from "../api.ts";
import { useT } from "../i18n.tsx";
import { formatMoney } from "../logic.ts";
import { ErrorText, Field, useAsync, useSubmit } from "../ui.tsx";
import { ApiError } from "../api.ts";

/** Public membership application: no login. Answers the same way whether or not it was a duplicate. */
export function JoinPage({ api, slug }: { api: Api; slug: string }) {
  const { t, locale } = useT();
  const cats = useAsync(() => api.publicCategories(slug), [slug]);
  const [categoryId, setCategoryId] = useState(""), [fullName, setFullName] = useState(""), [email, setEmail] = useState(""), [phone, setPhone] = useState(""), [size, setSize] = useState("1"), [trap, setTrap] = useState("");
  const [done, setDone] = useState(false);
  const send = useSubmit(async () => {
    await api.publicSignup(slug, { categoryId: categoryId || cats.data![0]!.id, fullName, ...(email && { email }), ...(phone && { phone }), householdSize: Number(size) || 1, ...(trap && { website: trap }) });
    setDone(true);
  });
  if (cats.loading && !cats.data) return <p>{t("common.loading")}</p>;
  if (cats.error instanceof ApiError && cats.error.status === 404) return <section><h1>{t("join.title")}</h1><p>{t("join.notFound")}</p></section>;
  if (cats.error) return <section><h1>{t("join.title")}</h1><ErrorText error={cats.error} /></section>;
  if (done) return <section><h1>{t("join.title")}</h1><p role="status">{t("join.thanks")}</p></section>;
  if (!cats.data?.length) return <section><h1>{t("join.title")}</h1><p>{t("join.noCats")}</p></section>;
  return (
    <form onSubmit={send.onSubmit()} aria-labelledby="h">
      <h1 id="h">{t("join.title")}</h1>
      <p>{t("join.intro")}</p>
      <Field label={t("mem.category")}>
        <select value={categoryId || cats.data[0]!.id} onChange={(e) => setCategoryId(e.target.value)}>
          {cats.data.map((c) => <option key={c.id} value={c.id}>{c.name}{c.feeCents > 0 ? ` (${formatMoney(c.feeCents, c.currency, locale)} ${t(`mem.period.${c.period}`)})` : ""}</option>)}
        </select>
      </Field>
      <Field label={t("mem.fullName")}><input required maxLength={200} autoComplete="name" value={fullName} onChange={(e) => setFullName(e.target.value)} /></Field>
      <Field label={t("mem.email")}><input dir="ltr" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label={t("mem.phone")}><input dir="ltr" type="tel" maxLength={40} autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
      <Field label={t("mem.householdSize")}><input dir="ltr" type="number" min={1} max={30} value={size} onChange={(e) => setSize(e.target.value)} /></Field>
      {/* Bot trap: invisible to people (and skipped by keyboards and screen readers), irresistible to form-filling bots. */}
      <div className="trap" aria-hidden="true"><label>Website<input tabIndex={-1} autoComplete="off" name="website" value={trap} onChange={(e) => setTrap(e.target.value)} /></label></div>
      <ErrorText error={send.error} />
      <button disabled={send.busy}>{t("join.submit")}</button>
    </form>
  );
}
