"use client";
import { useEffect, useState } from "react";
import { THEME_CHOICES, applyChoice, parseChoice, readChoice, saveChoice, type ThemeChoice } from "../lib/theme";

/** System, Light or Dark. "System" follows the device, also while the page is open. */
export function ThemeSwitch() {
  // The server cannot know the choice, so the first render says "system" and the real one is read after mount.
  const [choice, setChoice] = useState<ThemeChoice>("system");
  useEffect(() => { setChoice(readChoice()); }, []);
  useEffect(() => {
    if (choice !== "system") return;
    let mq: MediaQueryList;
    try { mq = window.matchMedia("(prefers-color-scheme: dark)"); } catch { return; }
    const on = () => applyChoice("system");
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [choice]);
  return (
    <label className="theme-switch">
      <span className="muted">Theme</span>
      <select aria-label="Theme" value={choice} onChange={(e) => {
        const next = parseChoice(e.currentTarget.value);
        setChoice(next); saveChoice(next); applyChoice(next);
      }}>
        {THEME_CHOICES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
      </select>
    </label>
  );
}
