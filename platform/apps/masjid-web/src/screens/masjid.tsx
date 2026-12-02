import { useEffect, useRef, useState } from "react";
import { PRAYERS, SPECIAL_KINDS, type DayView, type JumuahSlot, type Prayer, type SpecialEvent, type SpecialKind } from "../api.ts";
import { useT } from "../i18n.tsx";
import { diffTimes, timesToForm, widgetSnippet, type TimeForm } from "../logic.ts";
import { Link } from "../router.tsx";
import { ErrorText, Field, useApp, useAsync, useSubmit } from "../ui.tsx";
import { MasjidForm } from "./orgs.tsx";

export function MasjidPage({ id }: { id: string }) {
  const { t } = useT();
  const { api } = useApp();
  const masjid = useAsync(() => api.getMasjid(id), [id]);
  const orgs = useAsync(() => api.listOrgs(), []);
  const org = orgs.data?.find((o) => o.id === masjid.data?.orgId);
  const can = (p: NonNullable<typeof org>["permissions"][number]) => !!org?.permissions.includes(p);
  if (masjid.loading || orgs.loading) return <p>{t("common.loading")}</p>;
  if (!masjid.data) return <section><h1>{t("org.notFoundTitle")}</h1><ErrorText error={masjid.error} /><p><Link to="/">{t("common.back")}</Link></p></section>;
  const m = masjid.data;
  return (
    <section aria-labelledby="h" className="page">
      <p><Link to={`/orgs/${m.orgId}`}>{org ? <bdi>{org.name}</bdi> : t("common.back")}</Link></p>
      <h1 id="h"><bdi>{m.name}</bdi></h1>
      {!can("masjid.write") && !can("masjid.times.write") && <p className="notice">{t("masjid.readOnly")}</p>}
      <TimesEditor masjidId={id} canEdit={can("masjid.times.write")} timeZone={m.timeZone} />
      <section aria-labelledby="mdh">
        <h2 id="mdh">{t("masjid.details")}</h2>
        <MasjidForm
          initial={{ name: m.name, slug: m.slug, latitude: m.latitude, longitude: m.longitude, timeZone: m.timeZone, method: m.method, asr: m.asr }}
          editSlug={false} disabled={!can("masjid.write")} submitLabel={t("masjid.saveDetails")}
          onSubmit={async ({ slug: _slug, ...patch }) => { await api.updateMasjid(id, patch); masjid.reload(); }}
        />
      </section>
      <JumuahCard masjidId={id} canEdit={can("masjid.times.write")} />
      <SpecialCard masjidId={id} canEdit={can("masjid.times.write")} />
      <AnnouncementsCard masjidId={id} canWrite={can("announcements.write")} />
      <DisplayCard slug={m.slug} />
      <JoinCard slug={m.slug} />
      <WidgetCard slug={m.slug} />
    </section>
  );
}

function TimesEditor({ masjidId, canEdit, timeZone }: { masjidId: string; canEdit: boolean; timeZone: string }) {
  const { t } = useT();
  const { api } = useApp();
  const view = useAsync(() => api.getTimes(masjidId), [masjidId]);
  const [saved, setSaved] = useState(false); // lives here: the form below remounts with fresh data after every save
  if (view.loading && !view.data) return <p>{t("times.loading")}</p>;
  if (!view.data) return <ErrorText error={view.error} />;
  return <TimesForm key={JSON.stringify(view.data)} view={view.data} canEdit={canEdit} masjidId={masjidId} timeZone={timeZone}
    saved={saved} onDirty={() => setSaved(false)} onSaved={() => { setSaved(true); view.reload(); }} />;
}

function TimesForm({ view, canEdit, masjidId, timeZone, saved, onDirty, onSaved }: { view: DayView; canEdit: boolean; masjidId: string; timeZone: string; saved: boolean; onDirty: () => void; onSaved: () => void }) {
  const { t, time } = useT();
  const { api } = useApp();
  const before = timesToForm(view);
  const [form, setForm] = useState<TimeForm>(before);
  const s = useSubmit(async () => {
    const body = diffTimes(before, form);
    if (Object.keys(body).length) await api.setTimes(masjidId, body);
    onSaved();
  });
  // A fixed iqamah time and a "minutes after the adhan" rule replace each other: typing in one clears the other.
  const set = (p: Prayer, k: "adhan" | "iqamah" | "after", v: string) => {
    onDirty();
    setForm((f) => ({ ...f, [p]: { ...f[p], [k]: v, ...(v && k === "iqamah" ? { after: "" } : {}), ...(v && k === "after" ? { iqamah: "" } : {}) } }));
  };
  return (
    <form onSubmit={s.onSubmit()} aria-labelledby="th" className="wide">
      <h2 id="th">{t("times.title", { date: view.date, tz: timeZone })}</h2>
      <p>{t("times.intro")}</p>
      <table className="times">
        <thead><tr><th>{t("times.colPrayer")}</th><th>{t("times.colCurrent")}</th><th>{t("times.colAdhan")}</th><th>{t("times.colIqamah")}</th></tr></thead>
        <tbody>
          {PRAYERS.map((p) => {
            const name = t(`prayer.${p}`), x = view.times[p];
            return (
              <tr key={p}>
                <th scope="row">{name}</th>
                <td data-label={t("times.colCurrent")}><span dir="ltr">{time(x.adhan)}</span> <small>{x.source === "admin" ? t("times.setByYou") : x.approximated ? t("times.calculatedEstimated") : t("times.calculated")}</small>{x.iqamahAfter !== undefined && x.iqamah && <small> · {t("times.iqamahIs", { time: time(x.iqamah) })}</small>}</td>
                <td data-label={t("times.colAdhan")}><input dir="ltr" type="time" aria-label={t("times.adhanOf", { prayer: name })} disabled={!canEdit} value={form[p].adhan} onChange={(e) => set(p, "adhan", e.target.value)} /></td>
                <td data-label={t("times.colIqamah")}>{p === "sunrise" ? "-" : (
                  <span className="iq">
                    <input dir="ltr" type="time" aria-label={t("times.iqamahOf", { prayer: name })} disabled={!canEdit} value={form[p].iqamah} onChange={(e) => set(p, "iqamah", e.target.value)} />
                    <input dir="ltr" type="number" min={0} max={180} step={1} className="mins" aria-label={t("times.afterOf", { prayer: name })} disabled={!canEdit} value={form[p].after} onChange={(e) => set(p, "after", e.target.value)} />
                    <small>{t("times.minAfter")}</small>
                  </span>)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <ErrorText error={s.error} />
      {saved && <p role="status" className="ok">{t("times.saved")}</p>}
      {canEdit && <button disabled={s.busy}>{t("times.save")}</button>}
    </form>
  );
}

function WidgetCard({ slug }: { slug: string }) {
  const { t, locale } = useT();
  const snippet = widgetSnippet(location.origin, slug);
  const [copied, setCopied] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => { // live preview uses the real widget script
    const el = holder.current;
    if (!el) return;
    const d = document.createElement("div"); d.setAttribute("data-masjid-widget", slug); d.setAttribute("data-lang", locale);
    const sc = document.createElement("script"); sc.src = `${location.origin}/widget.js`; sc.async = true;
    el.append(d, sc);
    return () => { el.replaceChildren(); };
  }, [slug, locale]);
  return (
    <section aria-labelledby="wh">
      <h2 id="wh">{t("widget.title")}</h2>
      <p>{t("widget.intro")}</p>
      <Field label={t("widget.embed")}><textarea dir="ltr" readOnly rows={3} value={snippet} onFocus={(e) => e.currentTarget.select()} /></Field>
      <button type="button" onClick={() => navigator.clipboard?.writeText(snippet).then(() => setCopied(true))}>{t("widget.copy")}</button>
      {copied && <span role="status"> {t("widget.copied")}</span>}
      <h3>{t("widget.preview")}</h3>
      <div ref={holder} />
    </section>
  );
}

const DURATIONS = [["d1", 1], ["d3", 3], ["d7", 7], ["d30", 30], ["forever", 0]] as const;

function AnnouncementsCard({ masjidId, canWrite }: { masjidId: string; canWrite: boolean }) {
  const { t, locale } = useT();
  const { api } = useApp();
  const list = useAsync(() => api.listAnnouncements(masjidId), [masjidId]);
  const [title, setTitle] = useState(""), [text, setText] = useState(""), [priority, setPriority] = useState<"normal" | "urgent">("normal"), [days, setDays] = useState(7);
  const add = useSubmit(async () => {
    await api.addAnnouncement(masjidId, { title, ...(text ? { body: text } : {}), priority, ...(days ? { endsAt: new Date(Date.now() + days * 86_400_000).toISOString() } : {}) });
    setTitle(""); setText(""); list.reload();
  });
  const remove = useSubmit(async (id: string) => { await api.deleteAnnouncement(masjidId, id); list.reload(); });
  return (
    <section aria-labelledby="ah">
      <h2 id="ah">{t("ann.title")}</h2>
      <p>{t("ann.intro")}</p>
      <ErrorText error={list.error} />
      {list.data?.length === 0 && <p>{t("ann.none")}</p>}
      <ul className="ann">
        {list.data?.map((a) => (
          <li key={a.id}>
            <strong><bdi>{a.title}</bdi></strong> {a.priority === "urgent" && <span className="badge">{t("ann.urgent")}</span>}
            <small> {a.active ? t("ann.active") : t("ann.inactive")}{a.endsAt ? ` · ${t("ann.ends", { date: new Date(a.endsAt).toLocaleDateString(`${locale}-u-nu-latn`) })}` : ""}</small>
            {a.body && <p><bdi>{a.body}</bdi></p>}
            {canWrite && <button type="button" className="link" aria-label={t("ann.deleteOf", { title: a.title })} disabled={remove.busy} onClick={() => void remove.run(a.id)}>{t("ann.delete")}</button>}
          </li>
        ))}
      </ul>
      <ErrorText error={remove.error} />
      {canWrite && (
        <form onSubmit={add.onSubmit()}>
          <Field label={t("ann.titleLabel")}><input required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <Field label={t("ann.bodyLabel")}><textarea rows={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} /></Field>
          <Field label={t("ann.priority")}><select value={priority} onChange={(e) => setPriority(e.target.value as "normal" | "urgent")}><option value="normal">{t("ann.normal")}</option><option value="urgent">{t("ann.urgent")}</option></select></Field>
          <Field label={t("ann.duration")}><select value={days} onChange={(e) => setDays(Number(e.target.value))}>{DURATIONS.map(([k, d]) => <option key={k} value={d}>{t(`ann.${k}` as never)}</option>)}</select></Field>
          <ErrorText error={add.error} />
          <button disabled={add.busy}>{t("ann.add")}</button>
        </form>
      )}
    </section>
  );
}

function DisplayCard({ slug }: { slug: string }) {
  const { t, locale } = useT();
  const url = `${location.origin}/display/${slug}?lang=${locale}`;
  return (
    <section aria-labelledby="dh">
      <h2 id="dh">{t("ann.display")}</h2>
      <p dir="ltr"><a href={url} target="_blank" rel="noreferrer"><code>{url}</code></a></p>
    </section>
  );
}

type SlotForm = { khutbah: string; iqamah: string; khateeb: string; language: string };
const toForm = (s: JumuahSlot): SlotForm => ({ khutbah: s.khutbah, iqamah: s.iqamah ?? "", khateeb: s.khateeb ?? "", language: s.language ?? "" });
/** Empty optional fields are left out so the server stores nothing for them. */
export const fromForm = (f: SlotForm): JumuahSlot => ({ khutbah: f.khutbah, ...(f.iqamah && { iqamah: f.iqamah }), ...(f.khateeb.trim() && { khateeb: f.khateeb.trim() }), ...(f.language.trim() && { language: f.language.trim() }) });

function JumuahCard({ masjidId, canEdit }: { masjidId: string; canEdit: boolean }) {
  const { api } = useApp();
  const { t } = useT();
  const slots = useAsync(() => api.getJumuah(masjidId), [masjidId]);
  if (slots.loading && !slots.data) return <p>{t("common.loading")}</p>;
  return (
    <section aria-labelledby="jh">
      <h2 id="jh">{t("jumuah.title")}</h2>
      <p>{t("jumuah.intro")}</p>
      <ErrorText error={slots.error} />
      {slots.data && <JumuahForm key={JSON.stringify(slots.data)} initial={slots.data.map(toForm)} canEdit={canEdit} onSave={async (v) => { await api.setJumuah(masjidId, v); slots.reload(); }} />}
    </section>
  );
}

function JumuahForm({ initial, canEdit, onSave }: { initial: SlotForm[]; canEdit: boolean; onSave: (v: JumuahSlot[]) => Promise<void> }) {
  const { t } = useT();
  const [rows, setRows] = useState<SlotForm[]>(initial);
  const [saved, setSaved] = useState(false);
  const s = useSubmit(async () => { await onSave(rows.map(fromForm)); setSaved(true); });
  const edit = (i: number, k: keyof SlotForm, v: string) => { setSaved(false); setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x))); };
  return (
    <form onSubmit={s.onSubmit()}>
      <fieldset disabled={!canEdit || s.busy}>
        {rows.length === 0 && <p>{t("jumuah.none")}</p>}
        {rows.map((r, i) => (
          <div key={i} className="slot" role="group" aria-label={t("jumuah.slotN", { n: i + 1 })}>
            <Field label={t("jumuah.khutbah")}><input dir="ltr" type="time" required value={r.khutbah} onChange={(e) => edit(i, "khutbah", e.target.value)} /></Field>
            <Field label={t("jumuah.iqamah")}><input dir="ltr" type="time" value={r.iqamah} onChange={(e) => edit(i, "iqamah", e.target.value)} /></Field>
            <Field label={t("jumuah.khateeb")}><input maxLength={100} value={r.khateeb} onChange={(e) => edit(i, "khateeb", e.target.value)} /></Field>
            <Field label={t("jumuah.language")}><input maxLength={30} value={r.language} onChange={(e) => edit(i, "language", e.target.value)} /></Field>
            <button type="button" className="link" aria-label={t("jumuah.removeSlot", { n: i + 1 })} onClick={() => { setSaved(false); setRows((x) => x.filter((_, j) => j !== i)); }}>{t("members.remove")}</button>
          </div>
        ))}
        {rows.length >= 5 && <p>{t("jumuah.max")}</p>}
        <button type="button" disabled={rows.length >= 5} onClick={() => { setSaved(false); setRows((x) => [...x, { khutbah: "", iqamah: "", khateeb: "", language: "" }]); }}>{t("jumuah.add")}</button>
        <ErrorText error={s.error} />
        {saved && <p role="status" className="ok">{t("jumuah.saved")}</p>}
        <button>{t("jumuah.save")}</button>
      </fieldset>
    </form>
  );
}

type EventForm = { kind: SpecialKind; title: string; startsOn: string; endsOn: string; time: string; note: string };
const evToForm = (e: SpecialEvent): EventForm => ({ ...e, note: e.note ?? "" });
export const evFromForm = (f: EventForm): SpecialEvent => ({ kind: f.kind, title: f.title.trim(), startsOn: f.startsOn, endsOn: f.endsOn, time: f.time, ...(f.note.trim() && { note: f.note.trim() }) });

function SpecialCard({ masjidId, canEdit }: { masjidId: string; canEdit: boolean }) {
  const { api } = useApp();
  const { t } = useT();
  const events = useAsync(() => api.getSpecial(masjidId), [masjidId]);
  if (events.loading && !events.data) return <p>{t("common.loading")}</p>;
  return (
    <section aria-labelledby="sh">
      <h2 id="sh">{t("special.title")}</h2>
      <p>{t("special.intro")}</p>
      <ErrorText error={events.error} />
      {events.data && <SpecialForm key={JSON.stringify(events.data)} initial={events.data.map(evToForm)} canEdit={canEdit} onSave={async (v) => { await api.setSpecial(masjidId, v); events.reload(); }} />}
    </section>
  );
}

function SpecialForm({ initial, canEdit, onSave }: { initial: EventForm[]; canEdit: boolean; onSave: (v: SpecialEvent[]) => Promise<void> }) {
  const { t } = useT();
  const [rows, setRows] = useState<EventForm[]>(initial);
  const [saved, setSaved] = useState(false);
  const s = useSubmit(async () => { await onSave(rows.map(evFromForm)); setSaved(true); });
  const today = new Date().toISOString().slice(0, 10);
  const edit = (i: number, patch: Partial<EventForm>) => { setSaved(false); setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x))); };
  // Changing the type renames the event only when its name is still the previous type's default (so custom names survive).
  const changeKind = (i: number, kind: SpecialKind) => edit(i, { kind, ...((!rows[i]!.title || rows[i]!.title === t(`special.kind.${rows[i]!.kind}`)) && { title: t(`special.kind.${kind}`) }) });
  return (
    <form onSubmit={s.onSubmit()}>
      <fieldset disabled={!canEdit || s.busy}>
        {rows.length === 0 && <p>{t("special.none")}</p>}
        {rows.map((r, i) => (
          <div key={i} className="slot" role="group" aria-label={t("special.itemN", { n: i + 1 })}>
            <Field label={t("special.kind")}><select value={r.kind} onChange={(e) => changeKind(i, e.target.value as SpecialKind)}>{SPECIAL_KINDS.map((k) => <option key={k} value={k}>{t(`special.kind.${k}`)}</option>)}</select></Field>
            <Field label={t("special.name")}><input required maxLength={100} value={r.title} onChange={(e) => edit(i, { title: e.target.value })} /></Field>
            <Field label={t("special.from")}><input dir="ltr" type="date" required value={r.startsOn} onChange={(e) => edit(i, { startsOn: e.target.value, ...(r.endsOn < e.target.value && { endsOn: e.target.value }) })} /></Field>
            <Field label={t("special.to")}><input dir="ltr" type="date" required min={r.startsOn} value={r.endsOn} onChange={(e) => edit(i, { endsOn: e.target.value })} /></Field>
            <Field label={t("special.time")}><input dir="ltr" type="time" required value={r.time} onChange={(e) => edit(i, { time: e.target.value })} /></Field>
            <Field label={t("special.note")}><input maxLength={200} value={r.note} onChange={(e) => edit(i, { note: e.target.value })} /></Field>
            <button type="button" className="link" aria-label={t("special.removeItem", { n: i + 1 })} onClick={() => { setSaved(false); setRows((x) => x.filter((_, j) => j !== i)); }}>{t("members.remove")}</button>
          </div>
        ))}
        {rows.length >= 30 && <p>{t("special.max")}</p>}
        <button type="button" disabled={rows.length >= 30} onClick={() => { setSaved(false); setRows((x) => [...x, { kind: "taraweeh", title: t("special.kind.taraweeh"), startsOn: today, endsOn: today, time: "", note: "" }]); }}>{t("special.add")}</button>
        <ErrorText error={s.error} />
        {saved && <p role="status" className="ok">{t("special.saved")}</p>}
        <button>{t("special.save")}</button>
      </fieldset>
    </form>
  );
}

function JoinCard({ slug }: { slug: string }) {
  const { t, locale } = useT();
  const url = `${location.origin}/join/${slug}?lang=${locale}`;
  return (
    <section aria-labelledby="jnh">
      <h2 id="jnh">{t("mem.joinAddress")}</h2>
      <p dir="ltr"><a href={url} target="_blank" rel="noreferrer"><code>{url}</code></a></p>
    </section>
  );
}
