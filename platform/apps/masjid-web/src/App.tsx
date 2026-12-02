import { useCallback, useEffect, useState, type ReactNode } from "react";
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
import { Icon, StarMark } from "./icons.tsx";
import { AppContext, Brand, SkipLink, ThemeToggle } from "./ui.tsx";

export const SESSION_EXPIRED = "session-expired";
type Auth = { status: "loading" } | { status: "out" } | { status: "in"; me: Me };

/** `locale` is only for tests; real users get the saved choice, ?lang=, or their browser language. */
export function App({ api, locale }: { api: Api; locale?: Locale }) {
  return <LocaleProvider initial={locale}><Shell api={api} /></LocaleProvider>;
}

/** Signed-out and public pages: a slim top bar (brand, language, theme) over the page. `auth` adds the split brand panel used by sign-in and sign-up. */
function Bare({ children, auth = false }: { children: React.ReactNode; auth?: boolean }) {
  const { t } = useT();
  return (
    <>
      <SkipLink />
      <header className="topbar"><nav aria-label={t("nav.main")}><Brand /><span className="grow" /><LanguageSwitcher /><ThemeToggle /></nav></header>
      {auth ? (
        <main id="main" tabIndex={-1} className="auth">
          <aside className="auth-art" aria-hidden="true"><StarMark size={44} /><p className="auth-name">{t("app.name")}</p><p className="auth-tag">{t("brand.tagline")}</p></aside>
          <div className="auth-body">{children}</div>
        </main>
      ) : <main id="main" tabIndex={-1} className="narrow">{children}</main>}
    </>
  );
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
  if (donate) return <Bare><DonatePage api={api} slug={donate.slug!} /></Bare>;
  const apply = matchPath("/apply/:slug", path);
  if (apply) return <Bare><ApplyPage api={api} slug={apply.slug!} /></Bare>;
  const pay = matchPath("/pay/:token", path);
  if (pay) return <Bare><PayPage api={api} token={pay.token!} /></Bare>;
  if (join) return <Bare><JoinPage api={api} slug={join.slug!} /></Bare>;

  if (auth.status === "loading") return <Bare><p className="loading" role="status"><span className="bar" aria-hidden="true" /><span>{t("common.loading")}</span></p></Bare>;

  if (auth.status === "out") {
    const body = path.startsWith("/signup") ? <SignUp api={api} />
      : path.startsWith("/verify-email") ? <VerifyEmail api={api} />
      : path.startsWith("/accept-invite") ? <><p role="note">{t("invite.signInFirst")}</p><SignIn api={api} onSignedIn={refresh} /></> // stay on the link so the invitation is accepted right after signing in
      : path.startsWith("/portal-invite") ? <><p role="note">{t("portal.signInFirst")}</p><SignIn api={api} onSignedIn={refresh} /></>   // stay on the link so the invitation is accepted right after signing in
      : path.startsWith("/forgot") ? <ForgotPassword api={api} />
      : path.startsWith("/reset") ? <ResetPassword api={api} />
      : <SignIn api={api} onSignedIn={async () => { await refresh(); navigate("/", true); }} />;
    return <Bare auth>{body}</Bare>;
  }

  const { me } = auth;
  if (me.mfaEnabled && !me.mfaVerified) return <Bare auth><MfaChallenge api={api} onVerified={refresh} onSignOut={signOut} /></Bare>;

  const org = matchPath("/orgs/:id", path), masjid = matchPath("/masjids/:id", path), membership = matchPath("/orgs/:id/membership", path), donations = matchPath("/orgs/:id/donations", path), school = matchPath("/orgs/:id/school", path);
  return (
    <AppContext.Provider value={{ api, me, refresh, signOut }}>
      <div className="shell">
        <SkipLink />
        <header className="sidebar">
          <Brand to="/" />
          <nav aria-label={t("nav.main")} className="side-nav">
            <Link to="/" aria-current={path.split("?")[0] === "/" ? "page" : undefined}><Icon name="home" /><span>{t("nav.home")}</span></Link>
            <Link to="/security" aria-current={path.startsWith("/security") ? "page" : undefined}><Icon name="shield" /><span>{t("nav.security")}</span></Link>
            <button type="button" className="nav-out" onClick={() => void signOut()}><Icon name="logout" /><span>{t("nav.signOut")}</span></button>
          </nav>
          <div className="side-foot"><LanguageSwitcher /><ThemeToggle /></div>
        </header>
      <main id="main" tabIndex={-1}>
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
      </div>
    </AppContext.Provider>
  );
}
