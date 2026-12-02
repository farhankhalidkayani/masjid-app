import { useState } from "react";
import { CATEGORY_KINDS, exportUrl, PAY_METHODS, PERIODS, type Category, type CategoryKind, type MemberRow, type MemberStatus, type PayMethod, type Period } from "../api.ts";
import { useT } from "../i18n.tsx";
import { dateIn, formatMoney, parseMoney } from "../logic.ts";
import { Link } from "../router.tsx";
import { ErrorText, Field, useApp, useAsync, useSubmit } from "../ui.tsx";

type Filter = "all" | MemberStatus | "expiring";
const FILTERS: Filter[] = ["all", "pending", "active", "expired", "cancelled", "expiring"];

export function MembershipPage({ orgId }: { orgId: string }) {
  const { t, rich } = useT();
  const { api } = useApp();
  const orgs = useAsync(() => api.listOrgs(), []);
  const org = orgs.data?.find((o) => o.id === orgId);
  const can = (p: NonNullable<typeof org>["permissions"][number]) => !!org?.permissions.includes(p);
  if (orgs.loading) return <p>{t("common.loading")}</p>;
  if (!org) return <section><h1>{t("org.notFoundTitle")}</h1><p><Link to="/">{t("common.back")}</Link></p></section>;
  return (
    <section aria-labelledby="h">
      <p><Link to={`/orgs/${orgId}`}>{rich("mem.back", { name: <bdi>{org.name}</bdi> })}</Link></p>
      <h1 id="h">{t("mem.title")}</h1>
      {!can("membership.read")
        ? <p className="notice">{t("mem.noAccess")}</p>
        : <MembershipBody orgId={orgId} canWrite={can("membership.write")} canPay={can("membership.payments")} />}
    </section>
  );
}

type CatState = { data?: Category[]; error?: unknown; reload: () => void };

/** The category list is loaded once and shared: adding or deactivating a category must reach the members form at once. */
function MembershipBody({ orgId, canWrite, canPay }: { orgId: string; canWrite: boolean; canPay: boolean }) {
  const { api } = useApp();
  const cats = useAsync(() => api.listCategories(orgId), [orgId]);
  return <><Categories orgId={orgId} canWrite={canWrite} cats={cats} /><Members orgId={orgId} canWrite={canWrite} canPay={canPay} cats={cats} /></>;
}

function Categories({ orgId, canWrite, cats }: { orgId: string; canWrite: boolean; cats: CatState }) {
  const { t, locale } = useT();
  const { api } = useApp();
  const [name, setName] = useState(""), [kind, setKind] = useState<CategoryKind>("individual"), [fee, setFee] = useState("0"), [period, setPeriod] = useState<Period>("year");
  const add = useSubmit(async () => {
    const cents = parseMoney(fee);
    if (cents === null || cents < 0) throw new Error("bad amount");
    await api.createCategory(orgId, { name, kind, feeCents: cents, currency: "USD", period, active: true });
    setName(""); setFee("0"); cats.reload();
  });
  const toggle = useSubmit(async (c: Category) => { await api.updateCategory(orgId, c.id, { active: !c.active }); cats.reload(); });
  return (
    <section aria-labelledby="ch">
      <h2 id="ch">{t("mem.cats")}</h2>
      <ErrorText error={cats.error} />
      {cats.data?.length === 0 && <p>{t("mem.noCats")}</p>}
      <ul className="members">
        {cats.data?.map((c) => (
          <li key={c.id}>
            <strong><bdi>{c.name}</bdi></strong> <small>{t(`mem.kind.${c.kind}`)} · {c.feeCents > 0 ? `${formatMoney(c.feeCents, c.currency, locale)} ${t(`mem.period.${c.period}`)}` : t("mem.period.none")}{!c.active && ` ${t("mem.catInactive")}`}</small>
            {canWrite && <button type="button" className="link" aria-label={t(c.active ? "mem.catOff" : "mem.catOn", { name: c.name })} disabled={toggle.busy} onClick={() => void toggle.run(c)}>{t(c.active ? "mem.off" : "mem.on")}</button>}
          </li>
        ))}
      </ul>
      <ErrorText error={toggle.error} />
      {canWrite && (
        <form onSubmit={add.onSubmit()}>
          <Field label={t("mem.catName")}><input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label={t("mem.catKind")}><select value={kind} onChange={(e) => setKind(e.target.value as CategoryKind)}>{CATEGORY_KINDS.map((k) => <option key={k} value={k}>{t(`mem.kind.${k}`)}</option>)}</select></Field>
          <Field label={t("mem.catFee")}><input dir="ltr" inputMode="decimal" required value={fee} onChange={(e) => setFee(e.target.value)} /></Field>
          <Field label={t("mem.catPeriod")}><select value={period} onChange={(e) => setPeriod(e.target.value as Period)}>{PERIODS.map((p) => <option key={p} value={p}>{t(`mem.period.${p}`)}</option>)}</select></Field>
          {add.error instanceof Error && add.error.message === "bad amount" ? <p role="alert" className="error">{t("mem.pay.badAmount")}</p> : <ErrorText error={add.error} />}
          <button disabled={add.busy}>{t("mem.catAdd")}</button>
        </form>
      )}
    </section>
  );
}

function Members({ orgId, canWrite, canPay, cats }: { orgId: string; canWrite: boolean; canPay: boolean; cats: CatState }) {
  const { t } = useT();
  const { api } = useApp();
  const [filter, setFilter] = useState<Filter>("all"), [q, setQ] = useState("");
  const members = useAsync(() => api.listMemberRecords(orgId, { ...(filter !== "all" && filter !== "expiring" && { status: filter }), ...(filter === "expiring" && { expiring: 30 }), ...(q.trim() && { q: q.trim() }) }), [orgId, filter, q]);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section aria-labelledby="mh">
      <h2 id="mh">{t("mem.members")}</h2>
      <div className="filters">
        <Field label={t("mem.search")}><input type="search" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
        <Field label={t("mem.filter")}><select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>{FILTERS.map((f) => <option key={f} value={f}>{f === "all" ? t("mem.f.all") : f === "expiring" ? t("mem.f.expiring") : t(`mem.status.${f}`)}</option>)}</select></Field>
      </div>
      <ErrorText error={members.error} />
      {members.data?.length === 0 && <p>{t("mem.none")}</p>}
      <ul className="members rows">
        {members.data?.map((m) => <MemberItem key={m.id} m={m} orgId={orgId} canWrite={canWrite} canPay={canPay} open={open === m.id} onToggle={() => setOpen(open === m.id ? null : m.id)} reload={members.reload} />)}
      </ul>
      <p><a href={exportUrl(orgId)} download>{t("mem.export")}</a> <small>{t("mem.exportNote")}</small></p>
      {canWrite && cats.data && <AddMember orgId={orgId} cats={cats.data.filter((c) => c.active)} reload={members.reload} />}
    </section>
  );
}

function MemberItem({ m, orgId, canWrite, canPay, open, onToggle, reload }: { m: MemberRow; orgId: string; canWrite: boolean; canPay: boolean; open: boolean; onToggle: () => void; reload: () => void }) {
  const { t, locale } = useT();
  const { api } = useApp();
  const [confirm, setConfirm] = useState<"cancel" | "renew" | null>(null);
  const [until, setUntil] = useState(dateIn(365));
  const act = useSubmit(async (fn: () => Promise<unknown>) => { await fn(); setConfirm(null); reload(); });
  return (
    <li>
      <div className="memberline">
        <strong><bdi>{m.fullName}</bdi></strong>
        <span className={`badge status-${m.status}`}>{t(`mem.status.${m.status}`)}</span>
        <small><bdi>{m.categoryName}</bdi>{m.householdSize > 1 && ` · ${t("mem.household", { n: m.householdSize })}`}{m.renewsOn && ` · ${t("mem.renews", { date: m.renewsOn })}`} · {t("mem.paid", { amount: formatMoney(m.paidCents, "USD", locale) })}{m.source === "online" && ` · ${t("mem.online")}`}</small>
        {m.email && <small> <bdi dir="ltr">{m.email}</bdi></small>}
      </div>
      <div className="actions">
        {canWrite && m.status === "pending" && <button type="button" aria-label={t("mem.approveOf", { name: m.fullName })} disabled={act.busy} onClick={() => void act.run(() => api.approveMemberRecord(orgId, m.id, dateIn(365)))}>{t("mem.approve")}</button>}
        {canWrite && m.status !== "pending" && (confirm === "renew"
          ? <>
              <Field label={t("mem.renewUntil")}><input dir="ltr" type="date" min={dateIn(1)} value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
              <button type="button" aria-label={t("mem.renewConfirm", { name: m.fullName })} disabled={act.busy} onClick={() => void act.run(() => api.renewMemberRecord(orgId, m.id, until))}>{t("mem.renew")}</button>
              <button type="button" className="link" onClick={() => setConfirm(null)}>{t("members.cancel")}</button>
            </>
          : <button type="button" className="link" aria-label={t("mem.renewOf", { name: m.fullName })} onClick={() => setConfirm("renew")}>{t("mem.renew")}</button>)}
        {canWrite && m.status !== "cancelled" && (confirm === "cancel"
          ? <>
              <button type="button" aria-label={t("mem.cancelConfirm", { name: m.fullName })} disabled={act.busy} onClick={() => void act.run(() => api.cancelMemberRecord(orgId, m.id))}>{t("members.confirmRemove")}</button>
              <button type="button" className="link" onClick={() => setConfirm(null)}>{t("members.cancel")}</button>
            </>
          : <button type="button" className="link" aria-label={t("mem.cancelOf", { name: m.fullName })} onClick={() => setConfirm("cancel")}>{t("mem.cancel")}</button>)}
        <button type="button" className="link" aria-expanded={open} aria-label={t("mem.paymentsOf", { name: m.fullName })} onClick={onToggle}>{t("mem.payments")}</button>
      </div>
      <ErrorText error={act.error} />
      {open && <PaymentsPanel orgId={orgId} member={m} canPay={canPay} reload={reload} />}
    </li>
  );
}

function PaymentsPanel({ orgId, member, canPay, reload }: { orgId: string; member: MemberRow; canPay: boolean; reload: () => void }) {
  const { t, locale } = useT();
  const { api } = useApp();
  const pays = useAsync(() => api.listPayments(orgId, member.id), [orgId, member.id]);
  const [amount, setAmount] = useState(""), [method, setMethod] = useState<PayMethod>("cash"), [paidOn, setPaidOn] = useState(dateIn(0)), [ref, setRef] = useState("");
  const add = useSubmit(async () => {
    const cents = parseMoney(amount);
    if (cents === null || cents === 0) throw new Error("bad amount");
    await api.addPayment(orgId, member.id, { amountCents: cents, method, paidOn, ...(ref.trim() && { reference: ref.trim() }) });
    setAmount(""); setRef(""); pays.reload(); reload();
  });
  return (
    <div className="payments" role="region" aria-label={t("mem.paymentsOf", { name: member.fullName })}>
      <ErrorText error={pays.error} />
      {pays.data?.length === 0 && <p>{t("mem.pay.none")}</p>}
      <ul>{pays.data?.map((p) => <li key={p.id}><span dir="ltr">{formatMoney(p.amountCents, p.currency, locale)}</span> · {p.paidOn} · {t(`mem.method.${p.method}`)}{p.reference && <> · <bdi>{p.reference}</bdi></>}</li>)}</ul>
      <p><strong>{t("mem.pay.total", { amount: formatMoney(member.paidCents, "USD", locale) })}</strong></p>
      {canPay && (
        <form onSubmit={add.onSubmit()}>
          <Field label={t("mem.pay.amount")}><input dir="ltr" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label={t("mem.pay.method")}><select value={method} onChange={(e) => setMethod(e.target.value as PayMethod)}>{PAY_METHODS.map((m) => <option key={m} value={m}>{t(`mem.method.${m}`)}</option>)}</select></Field>
          <Field label={t("mem.pay.date")}><input dir="ltr" type="date" required value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
          <Field label={t("mem.pay.ref")}><input maxLength={100} value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
          {add.error instanceof Error && add.error.message === "bad amount" ? <p role="alert" className="error">{t("mem.pay.badAmount")}</p> : <ErrorText error={add.error} />}
          <button disabled={add.busy}>{t("mem.pay.add")}</button>
        </form>
      )}
    </div>
  );
}

function AddMember({ orgId, cats, reload }: { orgId: string; cats: Category[]; reload: () => void }) {
  const { t } = useT();
  const { api } = useApp();
  const [categoryId, setCategoryId] = useState(cats[0]?.id ?? ""), [fullName, setFullName] = useState(""), [email, setEmail] = useState(""), [phone, setPhone] = useState(""), [size, setSize] = useState("1"), [renewsOn, setRenewsOn] = useState("");
  const add = useSubmit(async () => {
    await api.createMemberRecord(orgId, { categoryId: categoryId || cats[0]!.id, fullName, ...(email && { email }), ...(phone && { phone }), householdSize: Number(size) || 1, ...(renewsOn && { renewsOn }) });
    setFullName(""); setEmail(""); setPhone(""); setSize("1"); setRenewsOn(""); reload();
  });
  if (!cats.length) return null;
  return (
    <form onSubmit={add.onSubmit()} aria-labelledby="amh">
      <h3 id="amh">{t("mem.add")}</h3>
      <Field label={t("mem.category")}><select value={categoryId || cats[0]!.id} onChange={(e) => setCategoryId(e.target.value)}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <Field label={t("mem.fullName")}><input required maxLength={200} value={fullName} onChange={(e) => setFullName(e.target.value)} /></Field>
      <Field label={t("mem.email")}><input dir="ltr" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label={t("mem.phone")}><input dir="ltr" type="tel" maxLength={40} value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
      <Field label={t("mem.householdSize")}><input dir="ltr" type="number" min={1} max={30} value={size} onChange={(e) => setSize(e.target.value)} /></Field>
      <Field label={t("mem.renewsOn")}><input dir="ltr" type="date" min={dateIn(1)} value={renewsOn} onChange={(e) => setRenewsOn(e.target.value)} /></Field>
      <ErrorText error={add.error} />
      <button disabled={add.busy}>{t("mem.addSubmit")}</button>
    </form>
  );
}
