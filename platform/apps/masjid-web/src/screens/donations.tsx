import { useState } from "react";
import { DONATION_METHODS, donationsExportUrl, FUNDS, statementsUrl, type Campaign, type DonationMethod, type Fund } from "../api.ts";
import { useT } from "../i18n.tsx";
import { dateIn, formatMoney, parseMoney } from "../logic.ts";
import { QrCode } from "../QrCode.tsx";
import { Link } from "../router.tsx";
import { ErrorText, Field, useApp, useAsync, useSubmit } from "../ui.tsx";

export function DonationsPage({ orgId }: { orgId: string }) {
  const { t } = useT();
  const { api } = useApp();
  const orgs = useAsync(() => api.listOrgs(), []);
  const org = orgs.data?.find((o) => o.id === orgId);
  const can = (p: NonNullable<typeof org>["permissions"][number]) => !!org?.permissions.includes(p);
  const [version, setVersion] = useState(0); // bumped after a gift is recorded so lists and totals refresh
  if (orgs.loading) return <p>{t("common.loading")}</p>;
  if (!org) return <section><h1>{t("org.notFoundTitle")}</h1><p><Link to="/">{t("common.back")}</Link></p></section>;
  return (
    <section aria-labelledby="h">
      <p><Link to={`/orgs/${orgId}`}><bdi>{org.name}</bdi></Link></p>
      <h1 id="h">{t("don.title")}</h1>
      {!can("donations.read") ? <p className="notice">{t("don.noAccess")}</p> : (
        <>
          <ShareGiving orgId={orgId} />
          <Campaigns orgId={orgId} canWrite={can("campaigns.write")} version={version} onChanged={() => setVersion((v) => v + 1)} />
          {can("donations.write") && <RecordGift orgId={orgId} version={version} onDone={() => setVersion((v) => v + 1)} />}
          <Ledger orgId={orgId} version={version} />
        </>
      )}
    </section>
  );
}

function Campaigns({ orgId, canWrite, version, onChanged }: { orgId: string; canWrite: boolean; version: number; onChanged: () => void }) {
  const { t, locale } = useT();
  const { api } = useApp();
  const camps = useAsync(() => api.listCampaigns(orgId), [orgId, version]);
  const [name, setName] = useState(""), [goal, setGoal] = useState(""), [fund, setFund] = useState<Fund>("general");
  const add = useSubmit(async () => {
    const cents = goal.trim() ? parseMoney(goal) : undefined;
    if (cents === null || (cents !== undefined && cents <= 0)) throw new Error("bad amount");
    await api.createCampaign(orgId, { name, fund, ...(cents && { goalCents: cents }) });
    setName(""); setGoal(""); onChanged(); // refreshes this list and the campaign menu in the gift form
  });
  const toggle = useSubmit(async (c: Campaign) => { await api.updateCampaign(orgId, c.id, { active: !c.active }); onChanged(); });
  return (
    <section aria-labelledby="dc">
      <h2 id="dc">{t("don.campaigns")}</h2>
      <ErrorText error={camps.error} />
      {camps.data?.length === 0 && <p>{t("don.noCamps")}</p>}
      <ul className="members rows">
        {camps.data?.map((c) => (
          <li key={c.id}>
            <div className="memberline"><strong><bdi>{c.name}</bdi></strong> <small>{t(`fund.${c.fund}`)}{!c.active && ` ${t("mem.catInactive")}`}</small></div>
            {c.goalCents
              ? <><progress max={c.goalCents} value={Math.max(0, Math.min(c.raisedCents, c.goalCents))} aria-label={t("don.progressOf", { name: c.name })} /> <small>{t("don.progress", { raised: formatMoney(c.raisedCents, "USD", locale), goal: formatMoney(c.goalCents, "USD", locale) })}</small></>
              : <small>{t("don.raised", { raised: formatMoney(c.raisedCents, "USD", locale) })}</small>}
            {canWrite && <button type="button" className="link" aria-label={t(c.active ? "don.campOff" : "don.campOn", { name: c.name })} disabled={toggle.busy} onClick={() => void toggle.run(c)}>{t(c.active ? "mem.off" : "mem.on")}</button>}
          </li>
        ))}
      </ul>
      <ErrorText error={toggle.error} />
      {canWrite && (
        <form onSubmit={add.onSubmit()}>
          <Field label={t("don.campName")}><input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label={t("don.campGoal")}><input dir="ltr" inputMode="decimal" value={goal} onChange={(e) => setGoal(e.target.value)} /></Field>
          <Field label={t("don.fund")}><select value={fund} onChange={(e) => setFund(e.target.value as Fund)}>{FUNDS.map((f) => <option key={f} value={f}>{t(`fund.${f}`)}</option>)}</select></Field>
          {add.error instanceof Error && add.error.message === "bad amount" ? <p role="alert" className="error">{t("don.badAmount")}</p> : <ErrorText error={add.error} />}
          <button disabled={add.busy}>{t("don.campAdd")}</button>
        </form>
      )}
    </section>
  );
}

function RecordGift({ orgId, version, onDone }: { orgId: string; version: number; onDone: () => void }) {
  const { t } = useT();
  const { api } = useApp();
  const camps = useAsync(() => api.listCampaigns(orgId), [orgId, version]);
  const [amount, setAmount] = useState(""), [fund, setFund] = useState<Fund>("general"), [campaignId, setCampaignId] = useState(""), [method, setMethod] = useState<DonationMethod>("cash");
  const [donatedOn, setDonatedOn] = useState(dateIn(0)), [name, setName] = useState(""), [email, setEmail] = useState(""), [note, setNote] = useState(""), [receipt, setReceipt] = useState<string | null>(null);
  const send = useSubmit(async () => {
    const cents = parseMoney(amount);
    if (cents === null || cents === 0) throw new Error("bad amount");
    const r = await api.recordDonation(orgId, { amountCents: cents, method, donatedOn, ...(campaignId ? { campaignId } : { fund }), ...(name.trim() && { donorName: name.trim() }), ...(email.trim() && { donorEmail: email.trim() }), ...(note.trim() && { note: note.trim() }) });
    setReceipt(r.receiptNo); setAmount(""); setName(""); setEmail(""); setNote(""); onDone();
  });
  return (
    <form onSubmit={send.onSubmit()} aria-labelledby="rg">
      <h2 id="rg">{t("don.record")}</h2>
      <Field label={t("don.amount")}><input dir="ltr" inputMode="decimal" required value={amount} onChange={(e) => { setReceipt(null); setAmount(e.target.value); }} /></Field>
      <Field label={t("don.campaign")}><select value={campaignId} onChange={(e) => setCampaignId(e.target.value)}><option value="">{t("don.noCampaign")}</option>{camps.data?.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      {!campaignId && <Field label={t("don.fund")}><select value={fund} onChange={(e) => setFund(e.target.value as Fund)}>{FUNDS.map((f) => <option key={f} value={f}>{t(`fund.${f}`)}</option>)}</select></Field>}
      <Field label={t("don.method")}><select value={method} onChange={(e) => setMethod(e.target.value as DonationMethod)}>{DONATION_METHODS.map((m) => <option key={m} value={m}>{t(`don.method.${m}`)}</option>)}</select></Field>
      <Field label={t("don.date")}><input dir="ltr" type="date" required value={donatedOn} onChange={(e) => setDonatedOn(e.target.value)} /></Field>
      <Field label={t("don.donor")}><input maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={t("don.email")}><input dir="ltr" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label={t("don.note")}><input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {send.error instanceof Error && send.error.message === "bad amount" ? <p role="alert" className="error">{t("don.badAmount")}</p> : <ErrorText error={send.error} />}
      {receipt && <p role="status" className="ok">{t("don.receipt", { no: receipt })}</p>}
      <button disabled={send.busy}>{t("don.submit")}</button>
    </form>
  );
}

function Ledger({ orgId, version }: { orgId: string; version: number }) {
  const { t, locale } = useT();
  const { api } = useApp();
  const thisYear = new Date().getUTCFullYear();
  const [year, setYear] = useState(thisYear), [fund, setFund] = useState<Fund | "">(""), [q, setQ] = useState("");
  const list = useAsync(() => api.listDonations(orgId, { year, ...(fund && { fund }), ...(q.trim() && { q: q.trim() }) }), [orgId, year, fund, q, version]);
  const sum = useAsync(() => api.donationSummary(orgId, year), [orgId, year, version]);
  const years = Array.from({ length: 6 }, (_, i) => thisYear - i);
  return (
    <section aria-labelledby="dl">
      <h2 id="dl">{t("don.list")}</h2>
      <div className="filters">
        <Field label={t("don.year")}><select value={year} onChange={(e) => setYear(Number(e.target.value))}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select></Field>
        <Field label={t("don.fund")}><select value={fund} onChange={(e) => setFund(e.target.value as Fund | "")}><option value="">{t("don.allFunds")}</option>{FUNDS.map((f) => <option key={f} value={f}>{t(`fund.${f}`)}</option>)}</select></Field>
        <Field label={t("don.search")}><input type="search" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
      </div>
      <ErrorText error={list.error} />
      {list.data?.length === 0 && <p>{t("don.none")}</p>}
      <ul className="members rows">
        {list.data?.map((d) => (
          <li key={d.id}>
            <div className="memberline">
              <strong dir="ltr">{formatMoney(d.amountCents, d.currency, locale)}</strong>
              {d.amountCents < 0 && <span className="badge status-expired">{t("don.refund")}</span>}
              <small>{t(`fund.${d.fund}`)} · {t(`don.method.${d.method}`)} · {d.donatedOn} · <span dir="ltr">{d.receiptNo}</span></small>
              {d.donorName && <small> · <bdi>{d.donorName}</bdi></small>}
              {d.campaignName && <small> · <bdi>{d.campaignName}</bdi></small>}
            </div>
          </li>
        ))}
      </ul>
      {sum.data && (
        <section aria-labelledby="ds">
          <h3 id="ds">{t("don.summary", { year })}</h3>
          <p>{t("don.total")}: <strong dir="ltr">{formatMoney(sum.data.totalCents, "USD", locale)}</strong> · {t("don.gifts")}: {sum.data.gifts} · {t("don.donors")}: {sum.data.donors} · {t("don.average")}: <span dir="ltr">{formatMoney(sum.data.averageGiftCents, "USD", locale)}</span></p>
          <table>
            <thead><tr><th>{t("don.byFund")}</th><th>{t("don.total")}</th><th>{t("don.gifts")}</th></tr></thead>
            <tbody>{sum.data.byFund.map((f) => <tr key={f.fund}><th scope="row">{t(`fund.${f.fund}`)}</th><td dir="ltr">{formatMoney(f.totalCents, "USD", locale)}</td><td>{f.gifts}</td></tr>)}</tbody>
          </table>
        </section>
      )}
      <p><a href={donationsExportUrl(orgId, year)} download>{t("don.exportGifts")}</a> · <a href={statementsUrl(orgId, year)} download>{t("don.exportStatements")}</a></p>
      <p><small>{t("don.exportNote")}</small></p>
    </section>
  );
}

/** The public giving link for each masjid of the organisation, with a QR code for posters and screens. Hidden when there is nothing to share. */
function ShareGiving({ orgId }: { orgId: string }) {
  const { t } = useT();
  const { api } = useApp();
  const masjids = useAsync(() => api.listMasjids(orgId), [orgId]);
  const [copied, setCopied] = useState<string | null>(null);
  if (!masjids.data?.length) return null;
  return (
    <section aria-labelledby="sh">
      <h2 id="sh">{t("don.share")}</h2>
      <p>{t("don.shareHint")}</p>
      {masjids.data.map((m) => {
        const url = `${location.origin}/donate/${m.slug}`;
        return (
          <div key={m.id}>
            <p><bdi>{m.name}</bdi></p>
            <input dir="ltr" readOnly aria-label={t("don.linkOf", { name: m.name })} value={url} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" onClick={() => void navigator.clipboard?.writeText(url).then(() => setCopied(m.id))}>{t("don.copyLink")}</button>
            {copied === m.id && <span role="status"> {t("widget.copied")}</span>}
            <QrCode value={url} label={t("don.qrOf", { name: m.name })} size={160} />
          </div>
        );
      })}
    </section>
  );
}
