import { useState } from "react";
import { ApiError, type Api } from "../api.ts";
import { useT } from "../i18n.tsx";
import { formatMoney, leave, parseMoney } from "../logic.ts";
import { queryParam } from "../router.tsx";
import { ErrorText, Field, useAsync, useSubmit } from "../ui.tsx";

const PRESETS = [2500, 5000, 10000, 25000];
const MIN = 100, MAX = 5_000_000; // the server enforces the same limits

/** Public giving page: no login. The server starts the Stripe payment and we send the donor to its page. */
export function DonatePage({ api, slug }: { api: Api; slug: string }) {
  const { t, locale } = useT();
  const data = useAsync(() => api.publicCampaigns(slug), [slug]);
  const [picked, setPicked] = useState<string>(""), [preset, setPreset] = useState<number | null>(5000), [custom, setCustom] = useState("");
  const status = queryParam("status");
  const cents = custom.trim() ? parseMoney(custom) : preset;
  const valid = cents !== null && cents >= MIN && cents <= MAX;
  const go = useSubmit(async (campaignId: string) => { const r = await api.donate(slug, campaignId, cents!); if (r.url.startsWith("https://")) leave.to(r.url); });

  if (data.loading && !data.data) return <p>{t("common.loading")}</p>;
  if (data.error instanceof ApiError && data.error.status === 404) return <section><h1>{t("donate.title")}</h1><p>{t("join.notFound")}</p></section>;
  if (data.error) return <section><h1>{t("donate.title")}</h1><ErrorText error={data.error} /></section>;
  const d = data.data!, list = d.campaigns;
  const banner = status === "thanks" ? <p role="status">{t("donate.thanks")}</p> : status === "cancelled" ? <p role="status">{t("donate.cancelled")}</p> : null;
  if (!d.online || !list.length) return <section><h1>{t("donate.title")}</h1>{banner}<p>{t(d.online ? "donate.none" : "donate.off")}</p></section>;
  const cid = picked || list[0]!.id;
  return (
    <form onSubmit={go.onSubmit(cid)} aria-labelledby="h">
      <h1 id="h">{t("donate.title")}</h1>
      {banner}
      <Field label={t("donate.campaign")}>
        <select value={cid} onChange={(e) => setPicked(e.target.value)}>
          {list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Field>
      <fieldset className="amounts">
        <legend>{t("donate.amount")}</legend>
        {PRESETS.map((p) => (
          <label key={p}><input type="radio" name="amount" checked={!custom.trim() && preset === p} onChange={() => { setPreset(p); setCustom(""); }} /> <bdi>{formatMoney(p, d.currency, locale)}</bdi></label>
        ))}
      </fieldset>
      <Field label={t("donate.other")} hint={t("donate.range", { min: formatMoney(MIN, d.currency, locale), max: formatMoney(MAX, d.currency, locale) })}>
        <input dir="ltr" inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} />
      </Field>
      {custom.trim() && !valid && <p role="alert">{t("donate.invalid")}</p>}
      <ErrorText error={go.error} />
      <button disabled={go.busy || !valid}>{valid ? t("donate.give", { amount: formatMoney(cents!, d.currency, locale) }) : t("donate.giveNoAmount")}</button>
    </form>
  );
}
