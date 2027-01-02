"use client";
// Text on screen: hook titles and any other words over the video. Each has its own words, time, place and look; the
// look has every setting the captions have.
import { useState } from "react";
import { TITLE_LIMITS, addTitle, removeTitle, titleStyle, updateTitle, type EditResult, type HistoryMerge, type Project, type Title } from "@reelwright/core";
import { DEFAULT_TITLE_STYLE, TEMPLATES, normalizeCaptionStyle, resolveTitle, withBox, withTemplate, type CaptionStyleSetting } from "@reelwright/templates";
import { StylePanel } from "./style-panel";

export const newTitleId = (): string => `title-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

const seconds = (ms: number) => String(Math.round(ms / 100) / 10);

export function TitlesPanel({ project, disabled, durationMs, playheadMs, suggestion, apply, seek }: {
  project: Project;
  disabled: boolean;
  /** Length of the video now. */
  durationMs: number;
  playheadMs: () => number;
  /** Words offered for a hook title: the post title, or a saved moment's hook. */
  suggestion: string;
  apply: (next: Project, merge?: HistoryMerge) => void;
  seek: (ms: number) => void;
}) {
  const titles = project.titles ?? [];
  const [openId, setOpenId] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const chosen = titles.find((t) => t.id === openId) ?? null;

  const run = (r: EditResult, merge?: HistoryMerge) => {
    if (r.changed) { setProblem(""); apply(r.project, merge); } else if (r.reason !== "no change") setProblem(r.reason ?? "");
  };
  const add = (text: string, start: number) => {
    const id = newTitleId();
    const r = addTitle(project, { id, text, start, duration: TITLE_LIMITS.defaultMs, style: { ...DEFAULT_TITLE_STYLE } });
    run(r);
    if (r.changed) { setOpenId(id); seek(start); }
  };
  const change = (t: Title, c: Partial<Omit<Title, "id">>, key: string) => run(updateTitle(project, t.id, c), { key: `title-${t.id}-${key}`, at: Date.now() });
  const setStyle = (t: Title, next: CaptionStyleSetting, merge?: HistoryMerge) => run(updateTitle(project, t.id, { style: { ...next } }), merge);

  return (
    <div className="titles" data-testid="titles">
      <div className="row">
        <button className="secondary" disabled={disabled || titles.length >= TITLE_LIMITS.max || durationMs <= 0} onClick={() => add(suggestion || "Your hook here", 0)}>Add hook title</button>
        <button className="secondary" disabled={disabled || titles.length >= TITLE_LIMITS.max || durationMs <= 0} onClick={() => add("Your text", Math.round(Math.max(0, Math.min(playheadMs(), durationMs - TITLE_LIMITS.minMs))))}>Add text at the playhead</button>
      </div>
      {titles.length === 0 && <p className="muted">Write words over the video: a hook at the start, a name, a point worth reading.</p>}
      <ul className="list">
        {titles.map((t, n) => (
          <li key={t.id}>
            <div className="row">
              <button className="secondary title-pick" aria-expanded={chosen?.id === t.id} onClick={() => { const opening = openId !== t.id; setOpenId(opening ? t.id : null); if (opening) seek(Math.min(t.start, Math.max(0, durationMs - 1))); }}>
                {t.text.split("\n")[0] || `Title ${n + 1}`}
              </button>
              <span className="muted">{t.start >= durationMs ? "after the end: not shown" : `${seconds(t.start)}–${seconds(Math.min(durationMs, t.start + t.duration))} s`}</span>
              <button className="secondary" disabled={disabled} aria-label={`Remove title ${n + 1}`} onClick={() => run(removeTitle(project, t.id))}>Remove</button>
            </div>
            {chosen?.id === t.id && <TitleEditor key={t.id} project={project} title={t} disabled={disabled} change={change} setStyle={setStyle} playheadMs={playheadMs} />}
          </li>
        ))}
      </ul>
      {problem && <p className="error" role="alert">{problem}</p>}
    </div>
  );
}

function TitleEditor({ project, title, disabled, change, setStyle, playheadMs }: {
  project: Project;
  title: Title;
  disabled: boolean;
  change: (t: Title, c: Partial<Omit<Title, "id">>, key: string) => void;
  setStyle: (t: Title, next: CaptionStyleSetting, merge?: HistoryMerge) => void;
  playheadMs: () => number;
}) {
  const setting = normalizeCaptionStyle(title.style);
  const shown = resolveTitle(titleStyle(title, project.captionStyle));
  const box = setting.box ?? DEFAULT_TITLE_STYLE.box!;
  const place = (label: string, key: "cx" | "cy" | "w", min: number) => (
    <div className="field">
      <label htmlFor={`title-${title.id}-${key}`}>{label} <span className="muted">{Math.round(box[key] * 100)}%</span></label>
      <input id={`title-${title.id}-${key}`} type="range" min={min} max={100} value={Math.round(box[key] * 100)} disabled={disabled}
        onChange={(e) => setStyle(title, withBox(title.style, { ...box, [key]: Number(e.currentTarget.value) / 100 }), { key: `title-${title.id}-${key}`, at: Date.now() })} />
    </div>
  );
  const time = (label: string, value: number, set: (ms: number) => Partial<Title>, min: number) => (
    <label className="title-time">{label}
      <input type="number" step={0.1} min={min} defaultValue={seconds(value)} key={value} disabled={disabled}
        onBlur={(e) => { const s = Number(e.currentTarget.value); if (e.currentTarget.value !== "" && Number.isFinite(s)) change(title, set(Math.round(s * 1000)), label); }}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
    </label>
  );
  return (
    <div className="title-editor">
      <div className="field">
        <label htmlFor={`title-${title.id}-text`}>Words</label>
        <textarea id={`title-${title.id}-text`} rows={3} maxLength={TITLE_LIMITS.maxText} value={title.text} disabled={disabled} onChange={(e) => change(title, { text: e.currentTarget.value }, "text")} />
      </div>
      <div className="row">
        {time("Starts at (s)", title.start, (ms) => ({ start: ms }), 0)}
        {time("Stays for (s)", title.duration, (ms) => ({ duration: ms }), TITLE_LIMITS.minMs / 1000)}
        <button className="secondary" disabled={disabled} onClick={() => change(title, { start: Math.round(playheadMs()) }, "playhead")}>Start at the playhead</button>
        <button className="secondary" disabled={disabled} onClick={() => change(title, { start: 0, duration: TITLE_LIMITS.maxMs }, "whole")}>Whole video</button>
      </div>
      {place("Left to right", "cx", 0)}
      {place("Top to bottom", "cy", 0)}
      {place("Widest", "w", 30)}
      <div className="field">
        <label htmlFor={`title-${title.id}-template`}>Based on</label>
        <select id={`title-${title.id}-template`} value={setting.templateId} disabled={disabled} onChange={(e) => setStyle(title, withTemplate(title.style, e.currentTarget.value))}>
          {TEMPLATES.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </div>
      <StylePanel title={title.id} style={title.style} shown={shown} disabled={disabled} choose={(next, merge) => setStyle(title, next, merge)} />
    </div>
  );
}
