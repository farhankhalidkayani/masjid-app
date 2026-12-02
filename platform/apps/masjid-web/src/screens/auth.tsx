import { useEffect, useRef, useState } from "react";
import type { Api } from "../api.ts";
import { QrCode } from "../QrCode.tsx";
import { useT } from "../i18n.tsx";
import { Link, queryParam } from "../router.tsx";
import { ErrorText, Field, useApp, useSubmit } from "../ui.tsx";

export function SignIn({ api, onSignedIn }: { api: Api; onSignedIn: () => Promise<void> }) {
  const { t } = useT();
  const [email, setEmail] = useState(""), [password, setPassword] = useState("");
  const s = useSubmit(async () => { await api.login(email, password); await onSignedIn(); });
  return (
    <form onSubmit={s.onSubmit()} aria-labelledby="h">
      <h1 id="h">{t("signin.title")}</h1>
      <Field label={t("common.email")}><input dir="ltr" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label={t("common.password")}><input dir="ltr" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <ErrorText error={s.error} />
      <button disabled={s.busy}>{t("signin.title")}</button>
      <p><Link to="/forgot">{t("signin.forgot")}</Link> · <Link to="/signup">{t("signin.create")}</Link></p>
    </form>
  );
}

export function SignUp({ api }: { api: Api }) {
  const { t, rich, locale } = useT();
  const [email, setEmail] = useState(""), [password, setPassword] = useState(""), [sent, setSent] = useState(false);
  const s = useSubmit(async () => { await api.signUp(email, password, locale); setSent(true); });
  if (sent) return <section><h1>{t("signup.sentTitle")}</h1><p>{rich("signup.sentBody", { link: <Link to="/signin">{t("signin.title")}</Link> })}</p></section>;
  return (
    <form onSubmit={s.onSubmit()} aria-labelledby="h">
      <h1 id="h">{t("signup.title")}</h1>
      <Field label={t("common.email")}><input dir="ltr" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label={t("common.password")} hint={t("signup.passwordHint")}><input dir="ltr" type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <ErrorText error={s.error} />
      <button disabled={s.busy}>{t("signup.title")}</button>
      <p>{t("signup.have")} <Link to="/signin">{t("signin.title")}</Link></p>
    </form>
  );
}

export function VerifyEmail({ api }: { api: Api }) {
  const { t } = useT();
  const [state, setState] = useState<"working" | "ok" | unknown>("working");
  const once = useRef(false); // the token is single-use: never send it twice (React may re-run effects)
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    api.verifyEmail(queryParam("token") ?? "").then(() => setState("ok"), (e) => setState(e));
  }, [api]);
  if (state === "working") return <p>{t("verify.working")}</p>;
  if (state === "ok") return <section><h1>{t("verify.okTitle")}</h1><p><Link to="/signin">{t("signin.title")}</Link></p></section>;
  return <section><h1>{t("verify.failTitle")}</h1><ErrorText error={state} /><p><Link to="/signin">{t("verify.backToSignin")}</Link></p></section>;
}

/** Opened from the invitation email. The token is single-use, so it is sent once. */
export function AcceptInvite({ api }: { api: Api }) {
  const { t } = useT();
  const [state, setState] = useState<"working" | { orgId: string } | "fail">("working");
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    api.acceptInvite(queryParam("token") ?? "").then((r) => setState(r), () => setState("fail"));
  }, [api]);
  if (state === "working") return <p>{t("invite.accepting")}</p>;
  if (state === "fail") return <section><h1>{t("invite.failTitle")}</h1><p>{t("invite.failBody")}</p><p><Link to="/">{t("notFound.home")}</Link></p></section>;
  return <section><h1>{t("invite.okTitle")}</h1><p><Link to={`/orgs/${state.orgId}`}>{t("invite.open")}</Link></p></section>;
}

export function ForgotPassword({ api }: { api: Api }) {
  const { t, locale } = useT();
  const [email, setEmail] = useState(""), [sent, setSent] = useState(false);
  const s = useSubmit(async () => { await api.forgotPassword(email, locale); setSent(true); });
  if (sent) return <section><h1>{t("forgot.sentTitle")}</h1><p>{t("forgot.sentBody")}</p></section>;
  return (
    <form onSubmit={s.onSubmit()} aria-labelledby="h">
      <h1 id="h">{t("forgot.title")}</h1>
      <Field label={t("common.email")}><input dir="ltr" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <ErrorText error={s.error} />
      <button disabled={s.busy}>{t("forgot.submit")}</button>
    </form>
  );
}

export function ResetPassword({ api }: { api: Api }) {
  const { t, rich } = useT();
  const [password, setPassword] = useState(""), [done, setDone] = useState(false);
  const s = useSubmit(async () => { await api.resetPassword(queryParam("token") ?? "", password); setDone(true); });
  if (done) return <section><h1>{t("reset.doneTitle")}</h1><p>{rich("reset.doneBody", { link: <Link to="/signin">{t("signin.title")}</Link> })}</p></section>;
  return (
    <form onSubmit={s.onSubmit()} aria-labelledby="h">
      <h1 id="h">{t("reset.title")}</h1>
      <Field label={t("reset.newPassword")} hint={t("signup.passwordHint")}><input dir="ltr" type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <ErrorText error={s.error} />
      <button disabled={s.busy}>{t("reset.submit")}</button>
    </form>
  );
}

/** Shown after sign-in when the account has two-factor on but this session has not proven it yet. */
export function MfaChallenge({ api, onVerified, onSignOut }: { api: Api; onVerified: () => Promise<void>; onSignOut: () => Promise<void> }) {
  const { t } = useT();
  const [code, setCode] = useState("");
  const s = useSubmit(async () => { await api.mfaVerify(code); await onVerified(); });
  return (
    <form onSubmit={s.onSubmit()} aria-labelledby="h">
      <h1 id="h">{t("mfa.title")}</h1>
      <Field label={t("mfa.codeLabel")} hint={t("mfa.codeHint")}><input dir="ltr" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} /></Field>
      <ErrorText error={s.error} />
      <button disabled={s.busy}>{t("mfa.verify")}</button>
      <p><button type="button" className="link" onClick={() => void onSignOut()}>{t("nav.signOut")}</button></p>
    </form>
  );
}

export function Security() {
  const { t } = useT();
  const { api, me, refresh } = useApp();
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState(""), [recovery, setRecovery] = useState<string[] | null>(null);
  const begin = useSubmit(async () => setSetup(await api.mfaEnroll()));
  const confirm = useSubmit(async () => { setRecovery((await api.mfaConfirm(code)).recoveryCodes); await refresh(); });
  if (recovery) {
    return (
      <section aria-labelledby="h">
        <h1 id="h">{t("security.recoveryTitle")}</h1>
        <p>{t("security.recoveryBody")}</p>
        <ul className="codes" dir="ltr">{recovery.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
        <p><Link to="/">{t("security.done")}</Link></p>
      </section>
    );
  }
  return (
    <section aria-labelledby="h">
      <h1 id="h">{t("security.title")}</h1>
      <ChangePassword />
      {me.mfaEnabled && !setup ? <p>{t("security.on")}</p> : !setup ? (
        <form onSubmit={begin.onSubmit()}>
          <p>{t("security.intro")}</p>
          <ErrorText error={begin.error} />
          <button disabled={begin.busy}>{t("security.setup")}</button>
        </form>
      ) : (
        <form onSubmit={confirm.onSubmit()}>
          <p>{t("security.scan")}</p>
          <QrCode value={setup.uri} label={t("security.qrLabel")} />
          <p>{t("security.addKey")}</p>
          <p dir="ltr"><code aria-label={t("security.secretLabel")}>{setup.secret}</code></p>
          <Field label={t("security.codeLabel")}><input dir="ltr" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} /></Field>
          <ErrorText error={confirm.error} />
          <button disabled={confirm.busy}>{t("security.turnOn")}</button>
        </form>
      )}
    </section>
  );
}

function ChangePassword() {
  const { t } = useT();
  const { api } = useApp();
  const [oldPw, setOld] = useState(""), [newPw, setNew] = useState(""), [done, setDone] = useState(false);
  const s = useSubmit(async () => { await api.changePassword(oldPw, newPw); setOld(""); setNew(""); setDone(true); });
  return (
    <form onSubmit={s.onSubmit()} aria-labelledby="pwh">
      <h2 id="pwh">{t("pw.title")}</h2>
      <Field label={t("pw.old")}><input dir="ltr" type="password" autoComplete="current-password" required value={oldPw} onChange={(e) => { setDone(false); setOld(e.target.value); }} /></Field>
      <Field label={t("pw.new")} hint={t("signup.passwordHint")}><input dir="ltr" type="password" autoComplete="new-password" required minLength={10} value={newPw} onChange={(e) => { setDone(false); setNew(e.target.value); }} /></Field>
      <ErrorText error={s.error} />
      {done && <p role="status" className="ok">{t("pw.done")}</p>}
      <button disabled={s.busy}>{t("pw.submit")}</button>
    </form>
  );
}
