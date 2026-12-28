"use client";
// Session 28 (SPEC 13.14, target page 2): the parts only the phone layout has. Every button here calls
// the same function the desktop editor calls; nothing in this file edits a project by itself.
import { useEffect, useRef, useState, type ReactNode } from "react";

export const PHONE_TABS = [
  { id: "script", label: "Script" }, { id: "media", label: "Media" }, { id: "captions", label: "Captions" },
  { id: "sound", label: "Sound" }, { id: "effects", label: "Effects" },
] as const;
/** "checks" is opened from the top bar, not from the bottom tabs. */
export type PhoneTab = (typeof PHONE_TABS)[number]["id"] | "checks";

export function PhoneTabs({ tab, media, onChange }: { tab: PhoneTab; media: boolean; onChange: (t: PhoneTab) => void }) {
  return (
    <nav className="phone-tabs" aria-label="Sections">
      {PHONE_TABS.filter((t) => media || t.id !== "media").map((t) => (
        <button key={t.id} aria-current={tab === t.id ? "page" : undefined} onClick={() => onChange(t.id)}>{t.label}</button>
      ))}
    </nav>
  );
}

/** The "⋯" menu of the top bar. Its contents are passed in; choosing a button closes it. */
export function PhoneMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // A tap anywhere else, or Escape from anywhere, puts it away.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { const t = e.target as Node; if (!menu.current?.contains(t) && !button.current?.contains(t)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <>
      <button ref={button} className="secondary" aria-label="More" aria-expanded={open} aria-controls="phone-menu" onClick={() => setOpen((o) => !o)}>⋯</button>
      <div ref={menu} id="phone-menu" className="phone-menu" hidden={!open}
        onClick={(e) => { if (e.target instanceof HTMLElement && e.target.closest("button")) setOpen(false); }}>{children}</div>
    </>
  );
}

export interface WordBarProps {
  count: number;
  canCaption: boolean;
  canSpell: boolean;
  extending: boolean;
  disabled: boolean;
  markLabel: string;
  cut: () => void;
  split: () => void;
  merge: () => void;
  spell: () => void;
  mark: () => void;
  add: () => void;
  hideLabel: string;
  hide: () => void;
  extend: () => void;
  close: () => void;
}

/** What can be done with the tapped word or words: the phone's answer to Delete, Enter, Backspace, F2 and Shift+click. */
export function WordBar(p: WordBarProps) {
  return (
    <div className="wordbar" role="toolbar" aria-label="Actions for the picked words">
      <button disabled={p.disabled} onClick={p.cut}>{p.count > 1 ? "Cut words" : "Cut"}</button>
      <button className="secondary" disabled={p.disabled || !p.canCaption} onClick={p.split}>Start caption</button>
      <button className="secondary" disabled={p.disabled || !p.canCaption} onClick={p.merge}>Join captions</button>
      <button className="secondary" disabled={p.disabled || !p.canSpell} onClick={p.spell}>Fix spelling</button>
      <button className="secondary" disabled={p.disabled} onClick={p.mark}>{p.markLabel}</button>
      <button className="secondary" disabled={p.disabled || !p.canSpell} onClick={p.add}>Add word after</button>
      <button className="secondary" disabled={p.disabled} onClick={p.hide}>{p.hideLabel}</button>
      {p.extending && <p className="muted">Tap another word</p>}
      <button className="secondary" aria-pressed={p.extending} onClick={p.extend}>Select more</button>
      <button className="secondary" onClick={p.close}>Done</button>
    </div>
  );
}

export interface LineActionsProps {
  line: number;
  trimming: boolean;
  disabled: boolean;
  canRemove: boolean;
  trim: () => void;
  swap: () => void;
  retime: () => void;
  step: (edge: "start" | "end", direction: "longer" | "shorter") => void;
  split: () => void;
  remove: () => void;
  again: () => void;
  join: () => void;
  canJoin: boolean;
}

/** Under the line being worked on: Trim, Swap clip, Retime, and the trim buttons (one word edge a press). */
export function LineActions(p: LineActionsProps) {
  return (
    <div className="line-head line-actions">
      <button className="secondary" disabled={p.disabled} aria-expanded={p.trimming} onClick={p.trim}>Trim</button>
      <button className="secondary" disabled={p.disabled} onClick={p.swap}>Swap clip</button>
      <button className="secondary" disabled={p.disabled} onClick={p.retime}>Retime</button>
      {p.trimming && (
        <div className="trim-sheet" role="group" aria-label={`Trim line ${p.line}`}>
          {(["start", "end"] as const).map((edge) => (
            <div key={edge} className="trim-row">
              <span>{edge === "start" ? "Start" : "End"}</span>
              <button className="secondary" disabled={p.disabled} aria-label={`Make the ${edge} shorter`} onClick={() => p.step(edge, "shorter")}>− Shorter</button>
              <button className="secondary" disabled={p.disabled} aria-label={`Make the ${edge} longer`} onClick={() => p.step(edge, "longer")}>+ Longer</button>
            </div>
          ))}
          <p className="muted">Each press moves the edge by one word or pause. Undo brings it back.</p>
          <div className="trim-row">
            <button className="secondary" disabled={p.disabled} onClick={p.split}>Split at the playhead</button>
            <button className="secondary" disabled={p.disabled || !p.canRemove} onClick={p.remove}>Remove this line</button>
          </div>
          <div className="trim-row">
            <button className="secondary" disabled={p.disabled} onClick={p.again}>Use this line again</button>
            <button className="secondary" disabled={p.disabled || !p.canJoin} onClick={p.join}>Join with the next line</button>
          </div>
        </div>
      )}
    </div>
  );
}

export interface Stat { id: string; label: string; value: string }
/** The figures beside the preview. Only measured ones are passed in (SPEC 3: no invented numbers). */
export function StatRail({ stats, open }: { stats: readonly Stat[]; open: () => void }) {
  return (
    <div className="rail rail-left" data-testid="stat-rail">
      {stats.map((s) => (
        <button key={s.id} className="secondary stat" onClick={open}><span className="muted">{s.label}</span><strong>{s.value}</strong></button>
      ))}
    </div>
  );
}
