import { Children, cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactElement, type ReactNode } from "react";
import type { Api, Me } from "./api.ts";
import { useT } from "./i18n.tsx";
import { describeError, needsMfaEnrollment } from "./logic.ts";
import { Icon, StarMark } from "./icons.tsx";
import { Link } from "./router.tsx";
import { currentTheme, setTheme, type Theme } from "./theme.ts";

export interface AppState { api: Api; me: Me; refresh: () => Promise<void>; signOut: () => Promise<void> }
export const AppContext = createContext<AppState | null>(null);
export const useApp = (): AppState => { const v = useContext(AppContext); if (!v) throw new Error("outside AppContext"); return v; };

/** Label + control; the hint is read after the label via aria-describedby instead of becoming part of the label's name. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const hintId = `${useId()}-hint`;
  const controls = Children.map(children, (k) =>
    hint && isValidElement(k) && (k.type === "input" || k.type === "select" || k.type === "textarea")
      ? cloneElement(k as ReactElement<{ "aria-describedby"?: string }>, { "aria-describedby": hintId }) : k);
  return <div className="field"><label><span>{label}</span>{controls}</label>{hint && <small id={hintId}>{hint}</small>}</div>;
}

/** Shows an error as an alert; offers the fix when the cause is a missing second factor. */
export function ErrorText({ error }: { error: unknown }) {
  const { t } = useT();
  if (!error) return null;
  return (
    <p role="alert" className="error">
      {describeError(error, t)} {needsMfaEnrollment(error) && <Link to="/security">{t("security.setup")}</Link>}
    </p>
  );
}

/** Loads data once (and on `reload`); `deps` re-run it. Ignores results that arrive after unmount or a newer request. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data?: T; error?: unknown; loading: boolean }>({ loading: true });
  const run = useRef(0);
  const load = useCallback(() => {
    const id = ++run.current;
    setState((s) => ({ ...s, loading: true }));
    fn().then((data) => id === run.current && setState({ data, loading: false }), (error) => id === run.current && setState({ error, loading: false }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { load(); return () => { run.current++; }; }, [load]);
  return { ...state, reload: load };
}

/** Form wrapper: prevents double submit, shows the error, runs `onDone` on success. */
export function useSubmit<A extends unknown[]>(fn: (...a: A) => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const inFlight = useRef(false); // synchronous guard: state updates are async, so two quick submits could both pass a `busy` check
  const run = async (...a: A) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try { await fn(...a); } catch (e) { setError(e); } finally { inFlight.current = false; setBusy(false); }
  };
  const onSubmit = (...a: A) => (e: FormEvent) => { e.preventDefault(); void run(...a); };
  return { busy, error, run, onSubmit };
}

/** Light / dark switch. The label says what pressing it does; it follows the system until the person chooses. */
export function ThemeToggle() {
  const { t } = useT();
  const [theme, set] = useState<Theme>(currentTheme);
  useEffect(() => { const on = () => set(currentTheme()); addEventListener("themechange", on); return () => removeEventListener("themechange", on); }, []);
  const next: Theme = theme === "dark" ? "light" : "dark";
  return <button type="button" className="icon-btn" aria-label={t(next === "dark" ? "theme.toDark" : "theme.toLight")} onClick={() => setTheme(next)}><Icon name={theme === "dark" ? "sun" : "moon"} /></button>;
}

export function Brand({ to }: { to?: string }) {
  const { t } = useT();
  const inner = <><StarMark size={30} /><span>{t("app.name")}</span></>;
  return to ? <Link to={to} className="brand">{inner}</Link> : <span className="brand">{inner}</span>;
}

/** Skeleton line instead of a bare "Loading..." (the text stays for screen readers and tests). */
export function Loading() {
  const { t } = useT();
  return <p className="loading" role="status"><span className="bar" aria-hidden="true" /><span>{t("common.loading")}</span></p>;
}

/** An empty list says so kindly and, when it can, shows the next step. */
export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><StarMark size={36} /><p className="empty-title">{title}</p>{children && <div className="empty-body">{children}</div>}</div>;
}

/** Skips the navigation for keyboard and screen-reader users. */
export function SkipLink() {
  const { t } = useT();
  return <button type="button" className="skip" onClick={() => document.getElementById("main")?.focus()}>{t("nav.skip")}</button>;
}
