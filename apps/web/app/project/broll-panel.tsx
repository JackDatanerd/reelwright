"use client";
// Session 21 (SPEC 13.8): B-roll. Put another video's picture over some words, or over a whole line; the voice stays.
import { useState } from "react";
import { MAX_OVERLAYS, type OverlaySpan, type Project, DOCUMENT_LIMITS } from "@reelwright/core";
import type { BrollFile } from "../../lib/broll";
import { clipLabel } from "../../lib/timeline";

export interface BrollPanelProps {
  project: Project;
  videos: readonly BrollFile[];
  spans: readonly OverlaySpan[];
  /** The words an "Add" would cover; null when none are picked or they cross lines. */
  words: { text: string; count: number } | null;
  /** The line "Swap clip" would act on, or "" when there is none. */
  line: string;
  disabled: boolean;
  add: (assetId: string) => void;
  swap: (assetId: string) => void;
  change: (id: string, c: { srcStartMs?: number; fit?: boolean }) => void;
  remove: (id: string) => void;
  goTo: (ms: number) => void;
}

const secs = (ms: number) => (ms / 1000).toFixed(1);

/** The words a piece of B-roll is anchored to, shortened for a list. */
function wordsOf(p: Project, clipId: string, firstId: string, lastId: string): string {
  // A split can hang a piece on the token just outside its line: it covers that line's lead-in or tail, not those words.
  const clip = p.sequence.find((c) => c.id === clipId);
  const at = (id: string) => p.tokens.findIndex((t) => t.id === id);
  if (clip && at(lastId) < at(clip.firstTokenId)) return "the quiet before its first word";
  if (clip && at(firstId) > at(clip.lastTokenId)) return "the quiet after its last word";
  const a = p.tokens.findIndex((t) => t.id === firstId);
  const b = p.tokens.findIndex((t) => t.id === lastId);
  const words = p.tokens.slice(a, b + 1).flatMap((t) => (t.kind === "word" ? [t.text ?? ""] : []));
  // A piece on pauses only is what a split leaves; a line with no words at all is a silent shot.
  if (!words.length) return p.tokens.slice(a, b + 1).some((t) => t.kind === "gap") && p.tokens.some((t) => t.kind === "word" && t.assetId === p.tokens[a]!.assetId) ? "a pause" : "a silent shot";
  return words.length > 6 ? `${words.slice(0, 3).join(" ")} … ${words.slice(-2).join(" ")}` : words.join(" ");
}

export function BrollPanel({ project, videos, spans, words, line, disabled, add, swap, change, remove, goTo }: BrollPanelProps) {
  const ready = videos.filter((v) => v.status === "ready");
  const [pick, setPick] = useState("");
  const chosen = ready.some((v) => v.id === pick) ? pick : ready[0]?.id ?? "";
  const list = project.overlays ?? [];
  const full = list.length >= MAX_OVERLAYS;
  const at = (id: string) => spans.find((s) => s.id === id);
  const sorted = [...list].sort((x, y) => (at(x.id)?.start ?? Infinity) - (at(y.id)?.start ?? Infinity));
  if (ready.length < 2 && !list.length) return <p className="muted">Upload a second video in the Media tab to use as B-roll. You do not need to transcribe it.</p>;
  return (
    <>
      <div className="field"><label htmlFor="broll-video">Video</label>
        <select id="broll-video" value={chosen} onChange={(e) => setPick(e.currentTarget.value)}>
          {ready.map((v) => <option key={v.id} value={v.id}>{v.filename}{v.durationMs ? ` (${secs(v.durationMs)} s)` : ""}</option>)}
        </select></div>
      <div className="row">
        <button className="secondary" disabled={disabled || !chosen || !words || full} onClick={() => add(chosen)}>Add B-roll to {words && words.count > 1 ? `${words.count} words` : "this word"}</button>
        <button className="secondary" disabled={disabled || !chosen || !line} onClick={() => swap(chosen)}>Swap clip{line ? ` for ${line}` : ""}</button>
      </div>
      <p className="muted">Only the picture changes; your voice and captions stay, and the B-roll is silent. Pick words in the script (click, then Shift+click). Swap clip covers the whole line.</p>
      {full && <p className="warn">A project can hold {MAX_OVERLAYS} pieces of B-roll.</p>}
      <ul className="list broll-list" aria-label="B-roll in this project">
        {sorted.map((o, i) => {
          const span = at(o.id);
          const file = videos.find((v) => v.id === o.assetId);
          const short = span && file?.durationMs ? span.end - span.start - Math.max(0, file.durationMs - o.srcStartMs) : 0;
          const name = `B-roll ${i + 1}`;
          return (
            <li key={o.id} aria-label={name}>
              <span><strong>{file?.filename ?? "A video"}</strong> on {clipLabel(project, o.clipId)}: “{wordsOf(project, o.clipId, o.firstTokenId, o.lastTokenId)}”</span>
              {span
                ? <span className="muted">{secs(span.start)} to {secs(span.end)} s</span>
                : <span className="warn">Hidden: its words are cut or trimmed away.</span>}
              {short > 50 && <span className="warn">The video ends {secs(short)} s early; your own picture comes back.</span>}
              <span className="row">
                <label>Starts at (s) <input key={o.srcStartMs} type="number" min={0} max={(videos.find((v) => v.id === o.assetId)?.durationMs ?? DOCUMENT_LIMITS.maxTimeMs) / 1000} step={0.1} defaultValue={o.srcStartMs / 1000} disabled={disabled} aria-label={`${name}: starts at, seconds into its video`}
                  onBlur={(e) => {
                    if (e.currentTarget.value === "") { e.currentTarget.value = String(o.srcStartMs / 1000); return; } // cleared, not set to 0
                    const typed = Number(e.currentTarget.value), most = Number(e.currentTarget.max);
                    if (typed > most) e.currentTarget.value = String(most); // past the end of that video there is nothing to start on
                    change(o.id, { srcStartMs: Math.min(typed, most) * 1000 });
                  }}
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} /></label>
                <label className="check"><input type="checkbox" checked={o.fit === true} disabled={disabled} onChange={(e) => change(o.id, { fit: e.currentTarget.checked })} /> Whole picture</label>
              </span>
              <span className="row">
                <button className="secondary" disabled={!span} onClick={() => span && goTo(span.start)}>Go to {name}</button>
                <button className="secondary" disabled={disabled} onClick={() => remove(o.id)}>Remove {name}</button>
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}
