import { useState } from "react";
import { METHODS, ROLES, type Masjid, type MasjidInput, type Org, type Role } from "../api.ts";
import { useT } from "../i18n.tsx";
import { slugify } from "../logic.ts";
import { Link } from "../router.tsx";
import { ErrorText, Field, useApp, useAsync, useSubmit } from "../ui.tsx";
import { navigate } from "../router.tsx";

export function Orgs() {
  const { t, rich } = useT();
  const { api, me } = useApp();
  const orgs = useAsync(() => api.listOrgs(), []);
  const kids = useAsync(() => api.portalChildren().catch(() => []), []);   // a parent with linked children gets a link to the portal
  const [name, setName] = useState("");
  const create = useSubmit(async () => { const { id } = await api.createOrg(name); navigate(`/orgs/${id}`); });
  return (
    <section aria-labelledby="h">
      <h1 id="h">{t("orgs.title")}</h1>
      {!me.mfaEnabled && orgs.data?.some((o) => o.mfaRequired) && <p className="notice">{rich("orgs.mfaNotice", { link: <Link to="/security">{t("orgs.mfaLink")}</Link> })}</p>}
      {!!kids.data?.length && <p><Link to="/portal">{t("portal.open")}</Link></p>}
      <ErrorText error={orgs.error} />
      {orgs.loading ? <p>{t("common.loading")}</p> : orgs.data?.length ? (
        <ul>{orgs.data.map((o) => <li key={o.id}><Link to={`/orgs/${o.id}`}><bdi>{o.name}</bdi></Link> {o.role && <small>{t(`role.${o.role}`)}</small>}</li>)}</ul>
      ) : <p>{t("orgs.none")}</p>}
      <form onSubmit={create.onSubmit()}>
        <h2>{t("orgs.createTitle")}</h2>
        <Field label={t("orgs.nameLabel")}><input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <ErrorText error={create.error} />
        <button disabled={create.busy}>{t("orgs.create")}</button>
      </form>
    </section>
  );
}

const tzList = (): string[] => { try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); } catch { return []; } };
const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const emptyMasjid = (): MasjidInput => ({ name: "", slug: "", latitude: 0, longitude: 0, timeZone: browserTz(), method: "NorthAmerica", asr: "standard" });

/** Used for both creating and editing a masjid; the slug is only editable on create because it is the public widget URL. */
export function MasjidForm({ initial, editSlug, disabled, submitLabel, onSubmit }: {
  initial: MasjidInput; editSlug: boolean; disabled?: boolean; submitLabel: string; onSubmit: (m: MasjidInput) => Promise<unknown>;
}) {
  const { t } = useT();
  const [m, setM] = useState(initial);
  const [slugTouched, setSlugTouched] = useState(false);
  const s = useSubmit(async () => { await onSubmit(m); });
  const set = <K extends keyof MasjidInput>(k: K, v: MasjidInput[K]) => setM((x) => ({ ...x, [k]: v }));
  const num = (k: "latitude" | "longitude") => (e: { target: { value: string } }) => set(k, e.target.value === "" ? (NaN as number) : Number(e.target.value));
  return (
    <form onSubmit={s.onSubmit()}>
      <fieldset disabled={disabled || s.busy}>
        <Field label={t("masjidForm.name")}><input required maxLength={200} value={m.name} onChange={(e) => { set("name", e.target.value); if (editSlug && !slugTouched) set("slug", slugify(e.target.value)); }} /></Field>
        <Field label={t("masjidForm.slug")} hint={editSlug ? t("masjidForm.slugNew") : t("masjidForm.slugLocked")}>
          <input dir="ltr" required readOnly={!editSlug} pattern="[a-z0-9]+(-[a-z0-9]+)*" value={m.slug} onChange={(e) => { setSlugTouched(true); set("slug", e.target.value); }} />
        </Field>
        <Field label={t("masjidForm.lat")}><input dir="ltr" type="number" step="any" min={-90} max={90} required value={Number.isNaN(m.latitude) ? "" : m.latitude} onChange={num("latitude")} /></Field>
        <Field label={t("masjidForm.lng")}><input dir="ltr" type="number" step="any" min={-180} max={180} required value={Number.isNaN(m.longitude) ? "" : m.longitude} onChange={num("longitude")} /></Field>
        <Field label={t("masjidForm.tz")}><input dir="ltr" list="tz" required value={m.timeZone} onChange={(e) => set("timeZone", e.target.value)} /><datalist id="tz">{tzList().map((z) => <option key={z} value={z} />)}</datalist></Field>
        <Field label={t("masjidForm.method")}><select value={m.method} onChange={(e) => set("method", e.target.value as MasjidInput["method"])}>{METHODS.map((x) => <option key={x} value={x}>{t(`method.${x}`)}</option>)}</select></Field>
        <Field label={t("masjidForm.asr")}><select value={m.asr} onChange={(e) => set("asr", e.target.value as MasjidInput["asr"])}><option value="standard">{t("masjidForm.asrStandard")}</option><option value="hanafi">{t("masjidForm.asrHanafi")}</option></select></Field>
        <ErrorText error={s.error} />
        <button>{submitLabel}</button>
      </fieldset>
    </form>
  );
}

export function OrgPage({ id }: { id: string }) {
  const { t, rich } = useT();
  const { api } = useApp();
  const orgs = useAsync(() => api.listOrgs(), []);
  const masjids = useAsync(() => api.listMasjids(id), [id]);
  const org: Org | undefined = orgs.data?.find((o) => o.id === id);
  const can = (p: Org["permissions"][number]) => !!org?.permissions.includes(p);
  const [adding, setAdding] = useState(false);
  const create = async (m: MasjidInput) => { const { id: mid } = await api.createMasjid(id, m); navigate(`/masjids/${mid}`); };
  if (orgs.loading) return <p>{t("common.loading")}</p>;
  if (!org) return <section><h1>{t("org.notFoundTitle")}</h1><p>{rich("org.notFoundBody", { link: <Link to="/">{t("common.back")}</Link> })}</p></section>;
  return (
    <section aria-labelledby="h">
      <p><Link to="/">{t("org.all")}</Link></p>
      <h1 id="h"><bdi>{org.name}</bdi></h1>
      <h2>{t("org.masjids")}</h2>
      <ErrorText error={masjids.error} />
      {masjids.data?.length === 0 && <p>{t("org.noMasjids")}</p>}
      <ul>{masjids.data?.map((m: Masjid) => <li key={m.id}><Link to={`/masjids/${m.id}`}><bdi>{m.name}</bdi></Link></li>)}</ul>
      {can("masjid.write") && (adding
        ? <><h3>{t("org.addMasjidTitle")}</h3><MasjidForm initial={emptyMasjid()} editSlug submitLabel={t("org.createMasjid")} onSubmit={create} /></>
        : <button onClick={() => setAdding(true)}>{t("org.addMasjid")}</button>)}
      {can("membership.read") && <p><Link to={`/orgs/${id}/membership`}>{t("mem.open")}</Link></p>}
      {can("donations.read") && <p><Link to={`/orgs/${id}/donations`}>{t("don.open")}</Link></p>}
      {can("school.read") && <p><Link to={`/orgs/${id}/school`}>{t("school.open")}</Link></p>}
      {can("members.manage") && <Members orgId={id} myRole={org.role} />}
    </section>
  );
}

function Members({ orgId, myRole }: { orgId: string; myRole: Role | null }) {
  const { t } = useT();
  const { api } = useApp();
  const members = useAsync(() => api.listMembers(orgId), [orgId]);
  const [email, setEmail] = useState(""), [role, setRole] = useState<Role>("content"), [confirming, setConfirming] = useState<string | null>(null);
  const invites = useAsync(() => api.listInvites(orgId), [orgId]);
  const [sentTo, setSentTo] = useState<{ email: string; emailed: boolean } | null>(null);
  const add = useSubmit(async () => { await api.addMember(orgId, email, role); setEmail(""); setSentTo(null); members.reload(); });
  const invite = useSubmit(async () => { const r = await api.invite(orgId, email, role); setSentTo({ email, emailed: r.emailed }); setEmail(""); invites.reload(); });
  const revoke = useSubmit(async (id: string) => { await api.revokeInvite(orgId, id); invites.reload(); });
  const change = useSubmit(async (userId: string, r: Role) => { await api.setMemberRole(orgId, userId, r); members.reload(); });
  const remove = useSubmit(async (userId: string) => { await api.removeMember(orgId, userId); setConfirming(null); members.reload(); });
  const isOwner = myRole === "owner";
  const roles = ROLES.filter((r) => isOwner || r !== "owner"); // only owners can create owners
  return (
    <section aria-labelledby="mh">
      <h2 id="mh">{t("members.title")}</h2>
      <ErrorText error={members.error} />
      <ul className="members">
        {members.data?.map((m) => {
          const locked = m.role === "owner" && !isOwner; // admins cannot touch owners (the database enforces this too)
          return (
            <li key={m.userId}>
              <bdi>{m.email}</bdi>
              <select aria-label={t("members.roleOf", { email: m.email })} value={m.role} disabled={locked || change.busy} onChange={(e) => void change.run(m.userId, e.target.value as Role)}>
                {(locked ? ROLES : roles).map((r) => <option key={r} value={r}>{t(`role.${r}`)}</option>)}
              </select>
              {!locked && (confirming === m.userId
                ? <>
                    <button type="button" aria-label={t("members.confirmOf", { email: m.email })} disabled={remove.busy} onClick={() => void remove.run(m.userId)}>{t("members.confirmRemove")}</button>
                    <button type="button" className="link" onClick={() => setConfirming(null)}>{t("members.cancel")}</button>
                  </>
                : <button type="button" className="link" aria-label={t("members.removeOf", { email: m.email })} onClick={() => setConfirming(m.userId)}>{t("members.remove")}</button>)}
            </li>
          );
        })}
      </ul>
      <ErrorText error={change.error ?? remove.error} />
      <form onSubmit={invite.onSubmit()}>
        <Field label={t("members.addByEmail")}><input dir="ltr" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label={t("members.role")}><select value={role} onChange={(e) => setRole(e.target.value as Role)}>{roles.map((r) => <option key={r} value={r}>{t(`role.${r}`)}</option>)}</select></Field>
        <ErrorText error={invite.error ?? add.error} />
        {sentTo && <p role="status">{sentTo.emailed ? t("invite.sent", { email: sentTo.email }) : t("invite.notEmailed")}</p>}
        <button disabled={invite.busy || add.busy}>{t("invite.send")}</button>{" "}
        <button type="button" className="link" disabled={invite.busy || add.busy || !email} title={t("members.addHint")} onClick={() => void add.run()}>{t("invite.addExisting")}</button>
      </form>
      <h3>{t("invite.pending")}</h3>
      <ErrorText error={invites.error ?? revoke.error} />
      {invites.data && invites.data.length === 0 && <p>{t("invite.none")}</p>}
      <ul className="members">
        {invites.data?.map((i) => (
          <li key={i.id}>
            <bdi>{i.email}</bdi> <span>{t(`role.${i.role}`)}</span> <small>{t("invite.expires", { date: new Date(i.expiresAt).toLocaleDateString() })}</small>
            <button type="button" className="link" aria-label={t("invite.revokeOf", { email: i.email })} disabled={revoke.busy} onClick={() => void revoke.run(i.id)}>{t("invite.revoke")}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
