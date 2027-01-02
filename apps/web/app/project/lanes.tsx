"use client";
// The lanes of SPEC 13.1 that are pictures of the whole project: time ruler, sections, captions, voice.
// They place themselves with the same `at` function as every other lane, and are memoised so that the moving
// playhead does not redraw them.
import { memo, useState } from "react";
import { segmentSource, type Caption, type Segment } from "@reelwright/core";
import { rulerText, rulerTicks } from "../../lib/timeline";
import type { Wave } from "../../lib/waveform";

/** Where a moment is drawn: `css` for a style, `px` for arithmetic (in a lane `width` wide). */
export interface Place {
  css: (ms: number) => string;
  span: (start: number, end: number) => { left: string; width: string };
  px: (ms: number) => number;
  width: number;
  /** The time drawn at `x` px: the reverse of `px`. */
  ms: (x: number) => number;
  /** The CSS width of every lane: the strip's own. */
  lane: string;
}

export const Ruler = memo(function Ruler({ total, at, seek }: { total: number; at: Place; seek: (x: number) => void }) {
  return (
    // A mouse shortcut only: the keyboard has the position slider under the preview.
    <div className="tl-ruler" style={{ width: at.lane }} data-testid="ruler" aria-hidden="true" onClick={(e) => seek(e.clientX - e.currentTarget.getBoundingClientRect().left)}>
      {rulerTicks(total, at.width).map((t) => <span key={t} className="tl-tick" style={{ left: at.css(t) }} data-ms={t}>{rulerText(t)}</span>)}
    </div>
  );
});

export const SectionLane = memo(function SectionLane({ runs, at, seek }: { runs: ReadonlyArray<{ key: string; label: string; start: number; end: number }>; at: Place; seek: (ms: number) => void }) {
  return (
    <div className="tl-sections" style={{ width: at.lane }} data-testid="section-lane" role="group" aria-label="Sections">
      {runs.map((r) => <button key={r.key} className="tl-section" style={at.span(r.start, r.end)} title={r.label} onClick={() => seek(r.start)}>{r.label}</button>)}
    </div>
  );
});

/** A bar being dragged: by how many px, and which end of it (or all of it). */
export interface BarDrag { key: string; part: "start" | "end" | "move"; x0: number; dx: number }

/** Pointer handlers for dragging one part of one bar. Nothing changes until the pointer is let go. */
export function useBarDrag(done: (d: BarDrag) => void) {
  const [drag, setDrag] = useState<BarDrag | null>(null);
  const on = (key: string, part: BarDrag["part"]) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      e.stopPropagation();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setDrag({ key, part, x0: e.clientX, dx: 0 });
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => { const x = e.clientX; setDrag((d) => (d && d.key === key && d.part === part ? { ...d, dx: x - d.x0 } : d)); },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      if (!drag || drag.key !== key || drag.part !== part) return;
      const dx = e.clientX - drag.x0;
      setDrag(null);
      if (Math.abs(dx) >= 2) done({ ...drag, dx });
    },
    // The browser took the pointer for itself: nothing moves.
    onPointerCancel: () => setDrag(null),
  });
  return { drag, on };
}

/** A time moved by `dx` px across the lanes. */
export const moved = (at: Place, ms: number, dx: number): number => Math.max(0, Math.round(at.ms(at.px(ms) + dx)));

export const CaptionLane = memo(function CaptionLane({ captions, at, seek, edge }: { captions: readonly Caption[]; at: Place; seek: (ms: number) => void; edge?: ((firstTokenId: string, edge: "start" | "end", toMs: number) => void) | undefined }) {
  const { drag, on } = useBarDrag((d) => {
    const c = captions.find((x) => `${x.clipId}:${x.firstTokenId}` === d.key);
    if (c && d.part !== "move") edge?.(c.firstTokenId, d.part, moved(at, c[d.part], d.dx));
  });
  return (
    <div className="tl-captions" style={{ width: at.lane }} data-testid="caption-lane" role="group" aria-label="Captions lane">
      {/* Not tab stops: a long video has thousands, and every caption is already reachable through the script. */}
      {/* The edge handles are for a pointer; the "Caption timing" panel does the same from the keyboard and on a phone. */}
      {captions.map((c) => {
        const key = `${c.clipId}:${c.firstTokenId}`;
        const mine = drag?.key === key ? drag : null;
        const start = mine?.part === "start" ? Math.min(moved(at, c.start, mine.dx), c.end) : c.start;
        const end = mine?.part === "end" ? Math.max(moved(at, c.end, mine.dx), c.start) : c.end;
        return (
          <span key={key}>
            <button tabIndex={-1} className="tl-caption" data-moved={c.auto ? "true" : undefined} style={at.span(start, end)} title={c.text} aria-label={`Caption: ${c.text}`} onClick={() => seek(c.start)}>{c.text}</button>
            {edge && (["start", "end"] as const).map((part) => <span key={part} className="tl-edge" data-edge={part} aria-hidden="true" style={{ left: at.css(part === "start" ? start : end) }} {...on(key, part)} />)}
          </span>
        );
      })}
    </div>
  );
});

export interface TitleBar { id: string; text: string; start: number; end: number }

export const TitleLane = memo(function TitleLane({ titles, at, total, seek, change }: { titles: readonly TitleBar[]; at: Place; total: number; seek: (ms: number) => void; change: (id: string, start: number, duration: number) => void }) {
  const shaped = (t: TitleBar, d: BarDrag | null) => {
    if (!d || d.key !== t.id) return t;
    if (d.part === "start") return { ...t, start: Math.min(moved(at, t.start, d.dx), t.end - 300) };
    if (d.part === "end") return { ...t, end: Math.max(moved(at, t.end, d.dx), t.start + 300) };
    const length = t.end - t.start;
    const start = Math.max(0, Math.min(total - length, moved(at, t.start, d.dx)));
    return { ...t, start, end: start + length };
  };
  const { drag, on } = useBarDrag((d) => {
    const t = titles.find((x) => x.id === d.key);
    if (!t) return;
    const next = shaped(t, d);
    change(t.id, Math.max(0, next.start), next.end - Math.max(0, next.start));
  });
  return (
    <div className="tl-titles" style={{ width: at.lane }} data-testid="title-lane" role="group" aria-label="Titles lane">
      {titles.map((raw) => {
        const t = shaped(raw, drag);
        return (
          <span key={t.id}>
            <button tabIndex={-1} className="tl-title" style={at.span(t.start, t.end)} title={t.text} aria-label={`Title: ${t.text}`} onClick={() => seek(t.start)} {...on(t.id, "move")}>{t.text}</button>
            {(["start", "end"] as const).map((part) => <span key={part} className="tl-edge" data-edge={part} aria-hidden="true" style={{ left: at.css(t[part]) }} {...on(t.id, part)} />)}
          </span>
        );
      })}
    </div>
  );
});

const HEIGHT = 32;
/** The shape of the voice as it will be heard: each piece of the timeline drawn from its own stretch of the source. */
export function voicePath(segments: readonly Segment[], waves: ReadonlyMap<string, Wave>, px: Place["px"], width: number): string {
  // One bar per 2 px, and never more than 4000 bars however long the video is.
  const bar = Math.max(2, width / 4000);
  let d = "";
  for (const s of segments) {
    const wave = waves.get(s.assetId);
    if (!wave) continue;
    const x0 = px(s.tlStart);
    const x1 = px(s.tlEnd);
    if (!(x1 > x0)) continue;
    const sourceAt = (x: number) => segmentSource(s, s.tlStart + ((x - x0) / (x1 - x0)) * (s.tlEnd - s.tlStart));
    for (let x = x0; x < x1; x += bar) {
      const from = Math.floor((sourceAt(x) / 1000) * wave.peaksPerSec);
      const to = Math.max(from + 1, Math.floor((sourceAt(Math.min(x + bar, x1)) / 1000) * wave.peaksPerSec));
      let peak = 0;
      for (let i = from; i < to && i < wave.peaks.length; i++) peak = Math.max(peak, wave.peaks[i]!);
      const h = Math.max(1, peak * HEIGHT);
      d += `M${x.toFixed(1)} ${((HEIGHT - h) / 2).toFixed(1)}h${(bar * 0.7).toFixed(1)}v${h.toFixed(1)}h-${(bar * 0.7).toFixed(1)}z`;
    }
  }
  return d;
}

export const VoiceLane = memo(function VoiceLane({ segments, waves, at }: { segments: readonly Segment[]; waves: ReadonlyMap<string, Wave>; at: Place }) {
  const d = voicePath(segments, waves, at.px, at.width);
  if (!d) return null;
  return (
    <div className="tl-voice" style={{ width: at.lane }} data-testid="voice-lane" role="img" aria-label="Voice waveform">
      <svg viewBox={`0 0 ${at.width} ${HEIGHT}`} preserveAspectRatio="none" width="100%" height={HEIGHT}><path d={d} fill="currentColor" /></svg>
    </div>
  );
});
