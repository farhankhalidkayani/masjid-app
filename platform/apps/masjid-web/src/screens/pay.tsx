import { ApiError, type Api } from "../api.ts";
import { useT } from "../i18n.tsx";
import { formatMoney, leave } from "../logic.ts";
import { queryParam } from "../router.tsx";
import { ErrorText, useAsync, useSubmit } from "../ui.tsx";

/** Public pay page, reached from the emailed link (the secret is in the address). No login; the server starts the Stripe payment. */
export function PayPage({ api, token }: { api: Api; token: string }) {
  const { t, locale } = useT();
  const ch = useAsync(() => api.publicCharge(token), [token]);
  const status = queryParam("status");
  const go = useSubmit(async () => { const r = await api.payStart(token); if (r.url.startsWith("https://")) leave.to(r.url); });
  if (ch.loading && !ch.data) return <p>{t("common.loading")}</p>;
  if (ch.error instanceof ApiError && ch.error.status === 404) return <section><h1>{t("pay.title")}</h1><p>{t("pay.notFound")}</p></section>;
  if (ch.error) return <section><h1>{t("pay.title")}</h1><ErrorText error={ch.error} /></section>;
  const c = ch.data!;
  const banner = status === "thanks" ? <p role="status">{t("pay.thanks")}</p> : status === "cancelled" ? <p role="status">{t("pay.cancelled")}</p> : null;
  return (
    <section aria-labelledby="h">
      <h1 id="h">{t("pay.title")}</h1>
      {banner}
      <p>{t("pay.for", { student: c.studentName, school: c.schoolName })}</p>
      <p><bdi>{c.description}</bdi> &middot; {t("pay.due", { date: c.dueOn })}</p>
      {c.paid ? <p role="status">{t("pay.paid")}</p> : (
        <>
          <p>{t("pay.balance", { amount: formatMoney(c.balanceCents, c.currency, locale) })}</p>
          {!c.online ? <p>{t("pay.off")}</p> : (
            <form onSubmit={go.onSubmit()}>
              <ErrorText error={go.error} />
              <button disabled={go.busy}>{t("pay.button", { amount: formatMoney(c.balanceCents, c.currency, locale) })}</button>
            </form>
          )}
        </>
      )}
    </section>
  );
}
