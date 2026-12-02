import { Children, cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactElement, type ReactNode } from "react";
import type { Api, Me } from "./api.ts";
import { useT } from "./i18n.tsx";
import { describeError, needsMfaEnrollment } from "./logic.ts";
import { Link } from "./router.tsx";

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
