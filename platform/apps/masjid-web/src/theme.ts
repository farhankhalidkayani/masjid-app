/** Light / dark: follows the system until the person chooses, then remembers the choice. Storage can be blocked, so every access is guarded. */
export type Theme = "light" | "dark";
const KEY = "theme";
const safe = <T,>(fn: () => T, fallback: T): T => { try { return fn(); } catch { return fallback; } };

export const systemTheme = (): Theme => safe(() => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"), "light");
export const savedTheme = (): Theme | null => { const v = safe(() => localStorage.getItem(KEY), null); return v === "light" || v === "dark" ? v : null; };
export const currentTheme = (): Theme => (document.documentElement.dataset.theme as Theme | undefined) ?? savedTheme() ?? systemTheme();

/** Applies the saved choice before the first paint (called from main.tsx). Without one the CSS follows the system by itself. */
export function applySavedTheme(): void { const t = savedTheme(); if (t) document.documentElement.dataset.theme = t; }

export function setTheme(t: Theme): void {
  document.documentElement.dataset.theme = t;
  safe(() => localStorage.setItem(KEY, t), undefined);
  dispatchEvent(new Event("themechange"));
}
