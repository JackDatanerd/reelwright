"use client";
// The lanes of SPEC 13.1 that are pictures of the whole project: time ruler, sections, captions, voice.
// They place themselves with the same `at` function as every other lane, and are memoised so that the moving
// playhead does not redraw them.
import { memo } from "react";
import { segmentSource, type Caption, type Segment } from "@reelwright/core";
import { rulerText, rulerTicks } from "../../lib/timeline";
import type { Wave } from "../../lib/waveform";

/** Where a moment is drawn: `css` for a style, `px` for arithmetic (in a lane `width` wide). */
export interface Place {
  css: (ms: number) => string;
  span: (start: number, end: number) => { left: string; width: string };
  px: (ms: number) => number;
  width: number;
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

export const CaptionLane = memo(function CaptionLane({ captions, at, seek }: { captions: readonly Caption[]; at: Place; seek: (ms: number) => void }) {
  return (
    <div className="tl-captions" style={{ width: at.lane }} data-testid="caption-lane" role="group" aria-label="Captions lane">
      {/* Not tab stops: a long video has thousands, and every caption is already reachable through the script. */}
      {captions.map((c) => <button key={`${c.clipId}:${c.firstTokenId}`} tabIndex={-1} className="tl-caption" style={at.span(c.start, c.end)} title={c.text} aria-label={`Caption: ${c.text}`} onClick={() => seek(c.start)}>{c.text}</button>)}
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
