// @vitest-environment jsdom
// Session 12b: both themes come from one set of tokens (app/tokens.css), and every text colour passes a contrast check.
// This reads the real CSS files, so a change to a colour there is checked here.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_INIT_SCRIPT, THEME_KEY, parseChoice, resolveTheme } from "../lib/theme";
import { ThemeSwitch } from "../app/theme-switch";

const css = (f: string) => readFileSync(join(__dirname, "..", "app", f), "utf8");
function block(source: string, selector: string): Record<string, string> {
  const at = source.indexOf(selector + " {");
  if (at < 0) throw new Error(`no block ${selector}`);
  const body = source.slice(source.indexOf("{", at) + 1, source.indexOf("}", at));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}
const tokens = css("tokens.css");
const THEMES = { dark: block(tokens, ':root, :root[data-theme="dark"]'), light: block(tokens, ':root[data-theme="light"]') };

// WCAG 2.x relative luminance and contrast ratio.
function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const ratio = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };

describe("contrast checker (so the check below can be trusted)", () => {
  it("matches known WCAG values", () => {
    expect(ratio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(ratio("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
    expect(ratio("#767676", "#ffffff")).toBeGreaterThan(4.5);
    expect(ratio("#ffffff", "#ffffff")).toBe(1);
  });
});

// Text on the colours it is actually drawn on (see globals.css): body text, muted text, text in accent fills, accent text, errors, warnings.
const TEXT: [string, string][] = [
  ["--fg", "--bg"], ["--fg", "--surface"], ["--fg", "--surface-2"],
  ["--fg-muted", "--bg"], ["--fg-muted", "--surface"], ["--fg-muted", "--surface-2"],
  ["--on-accent", "--accent"],
  ["--accent-text", "--bg"], ["--accent-text", "--surface"], ["--accent-text", "--surface-2"],
  ["--bad", "--bg"], ["--bad", "--surface"], ["--bad", "--surface-2"],
  ["--warn", "--surface"], ["--warn", "--surface-2"],
];
// Outlines and the playhead must be seen against the panels (WCAG 1.4.11: 3:1).
const GRAPHIC: [string, string][] = [["--focus", "--surface"], ["--focus", "--surface-2"], ["--focus", "--bg"], ["--accent-text", "--surface-2"], ["--playhead", "--surface-2"], ["--playhead", "--surface"]];

describe.each(["dark", "light"] as const)("%s theme", (name) => {
  const t = THEMES[name];
  it("defines every colour as #rrggbb", () => {
    for (const k of ["--bg", "--surface", "--surface-2", "--line", "--fg", "--fg-muted", "--accent", "--on-accent", "--accent-text", "--focus", "--bad", "--warn", "--playhead"]) expect(t[k], k).toMatch(/^#[0-9a-f]{6}$/i);
  });
  it.each(TEXT)("text %s on %s has at least 4.5:1", (fg, bg) => { expect(ratio(t[fg]!, t[bg]!), `${fg} on ${bg}: ${t[fg]} / ${t[bg]}`).toBeGreaterThanOrEqual(4.5); });
  it.each(GRAPHIC)("outline %s against %s has at least 3:1", (fg, bg) => { expect(ratio(t[fg]!, t[bg]!), `${fg} on ${bg}: ${t[fg]} / ${t[bg]}`).toBeGreaterThanOrEqual(3); });
});

describe("tokens", () => {
  it("light defines exactly the same tokens as dark", () => {
    expect(Object.keys(THEMES.light).sort()).toEqual(Object.keys(THEMES.dark).sort());
  });
  it("the themes really differ, with the same lime accent fill", () => {
    expect(THEMES.light["--bg"]).not.toBe(THEMES.dark["--bg"]);
    expect(THEMES.light["--fg"]).not.toBe(THEMES.dark["--fg"]);
    expect(THEMES.light["--accent"]).toBe(THEMES.dark["--accent"]);
  });
  it("type and spacing tokens exist and are shared", () => {
    const shared = block(tokens, ":root");
    for (const k of ["--font-ui", "--text-sm", "--text-md", "--text-lg", "--space-1", "--space-2", "--space-4", "--space-6", "--radius-m"]) expect(shared[k], k).toBeTruthy();
  });
  it("globals.css has no colour of its own, except the black behind video and the white of a video flash", () => {
    const g = css("globals.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const found = [...g.matchAll(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g)].map((m) => m[0]);
    expect(new Set(found)).toEqual(new Set(["#000", "#fff"]));
  });
  it("every var() used in globals.css is defined in tokens.css", () => {
    const defined = new Set(Object.keys(THEMES.dark).concat(Object.keys(block(tokens, ":root"))));
    const used = [...css("globals.css").matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(30);
    expect([...new Set(used)].filter((u) => !defined.has(u))).toEqual([]);
  });
});

describe("choosing a theme", () => {
  it("System follows the device; Light and Dark ignore it; anything else means System", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(parseChoice("light")).toBe("light");
    expect(parseChoice("dark")).toBe("dark");
    for (const junk of [null, undefined, "", "system", "blue", "LIGHT"]) expect(parseChoice(junk)).toBe("system");
  });
});

let systemDark = true;
let listeners: (() => void)[] = [];
beforeEach(() => {
  systemDark = true; listeners = []; localStorage.clear(); delete document.documentElement.dataset.theme;
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("dark") ? systemDark : false, addEventListener: (_: string, f: () => void) => listeners.push(f), removeEventListener: (_: string, f: () => void) => { listeners = listeners.filter((x) => x !== f); } }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const now = () => document.documentElement.dataset.theme;
const runInit = () => new Function(THEME_INIT_SCRIPT)();

describe("the script that runs before the first paint", () => {
  it("follows the device when nothing is saved", () => {
    runInit(); expect(now()).toBe("dark");
    systemDark = false; runInit(); expect(now()).toBe("light");
  });
  it("a saved Light or Dark wins over the device", () => {
    localStorage.setItem(THEME_KEY, "light"); runInit(); expect(now()).toBe("light");
    systemDark = false; localStorage.setItem(THEME_KEY, "dark"); runInit(); expect(now()).toBe("dark");
  });
  it("a junk saved value is ignored", () => {
    localStorage.setItem(THEME_KEY, "purple"); systemDark = false; runInit(); expect(now()).toBe("light");
  });
  it("blocked storage still follows the device; a missing matchMedia means dark", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    systemDark = false; runInit(); expect(now()).toBe("light");
    vi.restoreAllMocks();
    vi.stubGlobal("matchMedia", () => { throw new Error("none"); });
    runInit(); expect(now()).toBe("dark");
  });
});

describe("the theme switch", () => {
  const select = () => screen.getByLabelText("Theme") as HTMLSelectElement;
  it("offers System, Light and Dark, and starts on System", () => {
    render(<ThemeSwitch />);
    expect(Array.from(select().options).map((o) => o.text)).toEqual(["System", "Light", "Dark"]);
    expect(select().value).toBe("system");
  });
  it("Light and Dark apply at once and are remembered; System forgets the choice and follows the device", () => {
    render(<ThemeSwitch />);
    fireEvent.change(select(), { target: { value: "light" } });
    expect(now()).toBe("light"); expect(localStorage.getItem(THEME_KEY)).toBe("light");
    fireEvent.change(select(), { target: { value: "dark" } });
    expect(now()).toBe("dark"); expect(localStorage.getItem(THEME_KEY)).toBe("dark");
    systemDark = false;
    fireEvent.change(select(), { target: { value: "system" } });
    expect(now()).toBe("light"); expect(localStorage.getItem(THEME_KEY)).toBeNull();
  });
  it("shows the remembered choice after a reload", async () => {
    localStorage.setItem(THEME_KEY, "light");
    render(<ThemeSwitch />);
    await vi.waitFor(() => expect(select().value).toBe("light"));
  });
  it("on System it follows the device while the page is open, and stops following once a choice is made", async () => {
    render(<ThemeSwitch />);
    await vi.waitFor(() => expect(listeners.length).toBe(1));
    systemDark = false; listeners.forEach((f) => f());
    expect(now()).toBe("light");
    fireEvent.change(select(), { target: { value: "dark" } });
    expect(listeners.length).toBe(0);
    systemDark = true; systemDark = false; // a device change now does nothing
    expect(now()).toBe("dark");
  });
  it("still works when storage is blocked (the choice lasts until reload)", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    render(<ThemeSwitch />);
    fireEvent.change(select(), { target: { value: "light" } });
    expect(now()).toBe("light");
  });
});
