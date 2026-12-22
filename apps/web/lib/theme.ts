// Session 12b: dark and light themes from one set of tokens (app/tokens.css).
// The choice is "system" (follow the device, the default), "light" or "dark", remembered in localStorage.
export type ThemeChoice = "system" | "light" | "dark";
export type Theme = "light" | "dark";
export const THEME_KEY = "reelwright-theme";
export const THEME_CHOICES: readonly { id: ThemeChoice; label: string }[] = [
  { id: "system", label: "System" }, { id: "light", label: "Light" }, { id: "dark", label: "Dark" },
];

export const parseChoice = (v: string | null | undefined): ThemeChoice => (v === "light" || v === "dark" ? v : "system");
export const resolveTheme = (c: ThemeChoice, systemDark: boolean): Theme => (c === "system" ? (systemDark ? "dark" : "light") : c);

/** Runs in <head> before the first paint, so the page never flashes the wrong theme. Same rules as above. */
export const THEME_INIT_SCRIPT = `(function(){var t="dark";try{t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}catch(e){}try{var c=localStorage.getItem(${JSON.stringify(THEME_KEY)});if(c==="light"||c==="dark")t=c}catch(e){}document.documentElement.dataset.theme=t})()`;

export function systemIsDark(): boolean {
  try { return window.matchMedia("(prefers-color-scheme: dark)").matches; } catch { return true; }
}
export function readChoice(): ThemeChoice {
  try { return parseChoice(localStorage.getItem(THEME_KEY)); } catch { return "system"; }
}
/** Show the theme now. Remembering it is separate, because storage can be blocked. */
export function applyChoice(c: ThemeChoice): Theme {
  const t = resolveTheme(c, systemIsDark());
  document.documentElement.dataset.theme = t;
  return t;
}
export function saveChoice(c: ThemeChoice): void {
  try { if (c === "system") localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, c); } catch { /* blocked: the choice lasts until reload */ }
}
