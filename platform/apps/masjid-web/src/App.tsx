import { useCallback, useEffect, useState } from "react";
import type { Api, Me } from "./api.ts";
import { LanguageSwitcher, LocaleProvider, useT, type Locale } from "./i18n.tsx";
import { matchPath } from "./logic.ts";
import { Link, navigate, useLocation } from "./router.tsx";
import { AcceptInvite, ForgotPassword, MfaChallenge, ResetPassword, Security, SignIn, SignUp, VerifyEmail } from "./screens/auth.tsx";
import { DonationsPage } from "./screens/donations.tsx";
import { DonatePage } from "./screens/donate.tsx";
import { ApplyPage } from "./screens/apply.tsx";
import { AcceptPortalInvite, PortalPage } from "./screens/portal.tsx";
import { PayPage } from "./screens/pay.tsx";
import { JoinPage } from "./screens/join.tsx";
import { SchoolPage } from "./screens/school.tsx";
import { MasjidPage } from "./screens/masjid.tsx";
import { MembershipPage } from "./screens/membership.tsx";
import { OrgPage, Orgs } from "./screens/orgs.tsx";
import { AppContext } from "./ui.tsx";

export const SESSION_EXPIRED = "session-expired";
type Auth = { status: "loading" } | { status: "out" } | { status: "in"; me: Me };

/** `locale` is only for tests; real users get the saved choice, ?lang=, or their browser language. */
export function App({ api, locale }: { api: Api; locale?: Locale }) {
  return <LocaleProvider initial={locale}><Shell api={api} /></LocaleProvider>;
}

function Shell({ api }: { api: Api }) {
  const { t } = useT();
  const [auth, setAuth] = useState<Auth>({ status: "loading" }); // the cookie is invisible to JS, so ask the server who we are
  const path = useLocation();

  const refresh = useCallback(async () => {
    try { setAuth({ status: "in", me: await api.me() }); } catch { setAuth({ status: "out" }); }
  }, [api]);
  const signOut = useCallback(async () => {
    try { await api.logout(); } catch { /* the token is dropped locally regardless */ }
    setAuth({ status: "out" }); navigate("/signin", true);
  }, [api]);
  useEffect(() => { if (auth.status === "loading") void refresh(); }, [auth.status, refresh]);
  useEffect(() => { // the API client reports a rejected session (expired elsewhere, revoked, password reset)
    const out = () => setAuth({ status: "out" });
    addEventListener(SESSION_EXPIRED, out);
    return () => removeEventListener(SESSION_EXPIRED, out);
  }, []);

  // The public membership form needs no session: show it at once, signed in or not.
  const join = matchPath("/join/:slug", path);
  const donate = matchPath("/donate/:slug", path);
  if (donate) return <><header><nav aria-label={t("nav.main")}><LanguageSwitcher /></nav></header><main><DonatePage api={api} slug={donate.slug!} /></main></>;
  const apply = matchPath("/apply/:slug", path);
  if (apply) return <><header><nav aria-label={t("nav.main")}><LanguageSwitcher /></nav></header><main><ApplyPage api={api} slug={apply.slug!} /></main></>;
  const pay = matchPath("/pay/:token", path);
  if (pay) return <><header><nav aria-label={t("nav.main")}><LanguageSwitcher /></nav></header><main><PayPage api={api} token={pay.token!} /></main></>;
  if (join) return <><header><nav aria-label={t("nav.main")}><LanguageSwitcher /></nav></header><main><JoinPage api={api} slug={join.slug!} /></main></>;

  if (auth.status === "loading") return <main><p>{t("common.loading")}</p></main>;

  if (auth.status === "out") {
    const body = path.startsWith("/signup") ? <SignUp api={api} />
      : path.startsWith("/verify-email") ? <VerifyEmail api={api} />
      : path.startsWith("/accept-invite") ? <><p role="note">{t("invite.signInFirst")}</p><SignIn api={api} onSignedIn={refresh} /></> // stay on the link so the invitation is accepted right after signing in
      : path.startsWith("/portal-invite") ? <><p role="note">{t("portal.signInFirst")}</p><SignIn api={api} onSignedIn={refresh} /></>   // stay on the link so the invitation is accepted right after signing in
      : path.startsWith("/forgot") ? <ForgotPassword api={api} />
      : path.startsWith("/reset") ? <ResetPassword api={api} />
      : <SignIn api={api} onSignedIn={async () => { await refresh(); navigate("/", true); }} />;
    return <><header><nav aria-label={t("nav.main")}><LanguageSwitcher /></nav></header><main>{body}</main></>;
  }

  const { me } = auth;
  if (me.mfaEnabled && !me.mfaVerified) return <><header><nav aria-label={t("nav.main")}><LanguageSwitcher /></nav></header><main><MfaChallenge api={api} onVerified={refresh} onSignOut={signOut} /></main></>;

  const org = matchPath("/orgs/:id", path), masjid = matchPath("/masjids/:id", path), membership = matchPath("/orgs/:id/membership", path), donations = matchPath("/orgs/:id/donations", path), school = matchPath("/orgs/:id/school", path);
  return (
    <AppContext.Provider value={{ api, me, refresh, signOut }}>
      <header><nav aria-label={t("nav.main")}><Link to="/">{t("nav.home")}</Link> <Link to="/security">{t("nav.security")}</Link> <button type="button" className="link" onClick={() => void signOut()}>{t("nav.signOut")}</button><LanguageSwitcher /></nav></header>
      <main>
        {path.startsWith("/portal-invite") ? <AcceptPortalInvite api={api} />
          : path.split("?")[0] === "/portal" ? <PortalPage />
          : path.startsWith("/accept-invite") ? <AcceptInvite api={api} />
          : school ? <SchoolPage orgId={school.id!} key={school.id} />
          : donations ? <DonationsPage orgId={donations.id!} key={donations.id} />
          : membership ? <MembershipPage orgId={membership.id!} key={membership.id} />
          : org ? <OrgPage id={org.id!} key={org.id} />
          : masjid ? <MasjidPage id={masjid.id!} key={masjid.id} />
          : path.startsWith("/security") ? <Security />
          : path.split("?")[0] === "/" || path.startsWith("/signin") ? <Orgs />
          : <section><h1>{t("notFound.title")}</h1><p><Link to="/">{t("notFound.home")}</Link></p></section>}
      </main>
    </AppContext.Provider>
  );
}
