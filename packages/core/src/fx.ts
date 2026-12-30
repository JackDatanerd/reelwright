// Session 20 (SPEC 13.7): the effects. ONE function of time, `fxAt`, says what every effect does at a moment; the
// preview calls it at each animation frame and the exporter at each output frame, so they cannot differ in timing or
// shape. Pure. Beat and hit times are timeline times (the music starts with the video).
import { createTimeMap, type TimeMap } from "./timemap";
import type { Clip, ClipFx, Project } from "./types";

export const FX = {
  punchZoom: 1.15,
  /** A punch on a beat or hit: in at once, eased back out over this long. */
  punchMs: 320,
  shakeMs: 240,
  /** Share of the picture's width at the start of a shake. */
  shakeShift: 0.015,
  flashMs: 200,
  flashAlpha: 0.6,
  /** No more than three flashes a second (a common photosensitivity limit): triggers closer than this are skipped. */
  flashGapMs: 334,
  /** Each side of the cut. */
  whipMs: 133,
  whipShift: 0.12,
  /** Horizontal blur, as a share of the width, in three steps from the cut outwards. */
  whipBlur: [0.03, 0.015, 0.006],
} as const;

export interface Fx {
  /** 1 = the picture as it is. Scaled about the centre. */
  zoom: number;
  /** Shift of the picture, as shares of the frame: positive = right / down. */
  dx: number;
  dy: number;
  /** 0..1: how far the picture is mixed towards white. Captions are not affected. */
  flash: number;
  /** Horizontal blur, sigma as a share of the width. */
  blur: number;
}
export const NO_FX: Fx = { zoom: 1, dx: 0, dy: 0, flash: 0, blur: 0 };
export const isStill = (f: Fx): boolean => f.zoom === 1 && f.dx === 0 && f.dy === 0 && f.flash === 0 && f.blur === 0;

/** One clip's effects on the timeline. Plain numbers, so an export plan can carry them. */
export interface FxSpan {
  start: number;
  end: number;
  punch?: true;
  /** Triggered punch-ins. */
  punches?: number[];
  punchFrom?: number;
  /** Slides in at `start`, and the picture before slides out. */
  whip?: true;
  shake?: number[];
  flash?: number[];
  /** A trigger that fired in the line before and is still running as this one starts (the sound runs straight on). */
  shakeFrom?: number;
  flashFrom?: number;
}

/** The last value <= t in an ascending list. */
function lastAtOrBefore(sorted: readonly number[], t: number): number | null {
  let lo = 0, hi = sorted.length - 1, found: number | null = null;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (sorted[m]! <= t) { found = sorted[m]!; lo = m + 1; } else hi = m - 1; }
  return found;
}

export function fxAt(spans: readonly FxSpan[], t: number): Fx {
  let lo = 0, hi = spans.length - 1, i = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (spans[m]!.start <= t) { i = m; lo = m + 1; } else hi = m - 1; }
  const s = spans[i];
  if (!s || t >= s.end) return NO_FX;
  const out: Fx = { ...NO_FX };
  if (s.punch) out.zoom = FX.punchZoom;
  const punched = (s.punches ? lastAtOrBefore(s.punches, t) : null) ?? s.punchFrom ?? null;
  if (punched !== null && !s.punch && t - punched < FX.punchMs) {
    const left = 1 - (t - punched) / FX.punchMs;
    out.zoom = 1 + (FX.punchZoom - 1) * left * left;
  }

  const shook = (s.shake ? lastAtOrBefore(s.shake, t) : null) ?? s.shakeFrom ?? null;
  if (shook !== null && t - shook < FX.shakeMs) {
    const u = (t - shook) / FX.shakeMs;
    const a = FX.shakeShift * (1 - u);
    out.dx += a * Math.cos(2 * Math.PI * 3 * u);
    out.dy += 0.6 * a * Math.sin(2 * Math.PI * 4 * u);
    out.zoom *= 1 + 2 * a; // enough that the shift never shows an edge
  }
  const lit = (s.flash ? lastAtOrBefore(s.flash, t) : null) ?? s.flashFrom ?? null;
  if (lit !== null && t - lit < FX.flashMs) out.flash = FX.flashAlpha * (1 - (t - lit) / FX.flashMs);

  // Whip-pan: in at the start of this clip, out at its end when the next one whips in. A line too short for both
  // gives each half of its time, so neither is cut off part way.
  // A line with nothing left to play has no picture to whip to or from.
  let n = i + 1;
  while (n < spans.length && spans[n]!.end <= spans[n]!.start) n++;
  const next = spans[n];
  const whipsOut = next?.whip === true && next.start - s.end <= 1;
  const lasts = s.whip && whipsOut ? Math.min(FX.whipMs, (s.end - s.start) / 2) : FX.whipMs;
  const whip = (from: number, side: number) => {
    const u = from / lasts; // 0 at the cut, 1 where it has settled
    const d = FX.whipShift * (1 - u) * (1 - u);
    out.dx += side * d;
    out.zoom *= 1 + 2 * d;
    out.blur = FX.whipBlur[Math.min(2, Math.floor(u * 3))]!;
  };
  if (s.whip && t - s.start < lasts) whip(t - s.start, 1);
  else if (whipsOut && s.end - t <= lasts) whip(Math.max(0, s.end - t), -1);
  return out;
}

/** Triggers inside [start, end), no two closer than `gapMs`. */
function within(times: readonly number[], start: number, end: number, gapMs: number): number[] {
  const out: number[] = [];
  for (const t of times) if (t >= start && t < end && (out.length === 0 || t - out[out.length - 1]! >= gapMs)) out.push(t);
  return out;
}

/** The spans for a project, one per clip in timeline order, or [] when no clip has an effect. */
export function fxSpans(p: Project, tm: TimeMap = createTimeMap(p)): FxSpan[] {
  if (!p.sequence.some((c) => c.fx)) return [];
  const triggers = p.music?.triggers;
  // The flash limit holds across clips too, so it is applied once, over the whole timeline.
  let lastFlash = -Infinity;
  let lastShake = -Infinity;
  let lastPunch = -Infinity;
  /** Where the run of lines that follow on from each other began. */
  let runStart = 0;
  const position = new Map(p.tokens.map((t, i) => [t.id, i]));
  const runsOn = (c: Clip, index: number) => {
    const prev = p.sequence[index - 1];
    return prev !== undefined && prev.assetId === c.assetId && position.get(prev.lastTokenId)! + 1 === position.get(c.firstTokenId)!;
  };
  return p.sequence.map((c, index) => {
    const start = tm.clipStart(c.id), end = tm.clipEnd(c.id);
    const fx: ClipFx = c.fx ?? {};
    const span: FxSpan = { start, end };
    if (end <= start) return span; // every word cut: nothing to put an effect on
    if (fx.punch) span.punch = true;
    if (fx.whip && start > 0) span.whip = true; // nothing to whip from at the very start
    const times = (on: "beat" | "hit") => (on === "beat" ? triggers?.beats : triggers?.hits) ?? [];
    const before = p.sequence[index - 1]?.fx;
    const carries = runsOn(c, index);
    if (!carries) runStart = start;
    if (!carries || before?.shake !== fx.shake) lastShake = -Infinity;
    if (!carries || before?.punchOn !== fx.punchOn) lastPunch = -Infinity;
    if (fx.punchOn && !fx.punch) {
      if (start - lastPunch < FX.punchMs) span.punchFrom = lastPunch;
      const at = within(times(fx.punchOn).filter((t) => t - lastPunch >= FX.punchMs), start, end, FX.punchMs);
      if (at.length) { span.punches = at; lastPunch = at[at.length - 1]!; }
    }
    if (fx.shake) {
      if (start - lastShake < FX.shakeMs) span.shakeFrom = lastShake;
      const at = within(times(fx.shake).filter((t) => t - lastShake >= FX.shakeMs), start, end, FX.shakeMs);
      if (at.length) { span.shake = at; lastShake = at[at.length - 1]!; }
    }
    if (carries && fx.flash && before?.flash === fx.flash && lastFlash >= runStart && start - lastFlash < FX.flashMs) span.flashFrom = lastFlash;
    if (fx.flash) {
      const at = within(times(fx.flash).filter((t) => t - lastFlash >= FX.flashGapMs), start, end, FX.flashGapMs);
      if (at.length) { span.flash = at; lastFlash = at[at.length - 1]!; }
    }
    return span;
  });
}

/** True when a clip wants to fire on beats or hits and the project has no saved times for that. */
export function missingTriggers(p: Project): boolean {
  return !p.music?.triggers && p.sequence.some((c) => c.fx?.punchOn !== undefined || c.fx?.shake !== undefined || c.fx?.flash !== undefined);
}

const cleanFx = (fx: ClipFx): ClipFx | undefined => {
  const out: ClipFx = {};
  if (fx.punch) out.punch = true;
  else if (fx.punchOn) out.punchOn = fx.punchOn;
  if (fx.whip) out.whip = true;
  if (fx.shake) out.shake = fx.shake;
  if (fx.flash) out.flash = fx.flash;
  return Object.keys(out).length ? out : undefined;
};

/** Change one clip's effects; `false` or `null` turns one off. Same project back when nothing changes. */
export function setClipFx(p: Project, clipId: string, change: { punch?: boolean; punchOn?: "beat" | "hit" | null; whip?: boolean; shake?: "beat" | "hit" | null; flash?: "beat" | "hit" | null }): Project {
  const at = p.sequence.findIndex((c) => c.id === clipId);
  const clip = p.sequence[at];
  if (!clip) return p;
  const merged = { ...clip.fx, ...change } as Record<string, unknown>;
  // A line is punched in throughout, or on the beats: choosing one takes the other off.
  if (change.punchOn) delete merged.punch;
  if (change.punch) delete merged.punchOn;
  const next = cleanFx(merged as ClipFx);
  if (JSON.stringify(cleanFx(clip.fx ?? {})) === JSON.stringify(next)) return p;
  const copy: Clip = { ...clip };
  if (next) copy.fx = next; else delete copy.fx;
  const sequence = p.sequence.slice();
  sequence[at] = copy;
  return { ...p, sequence, version: p.version + 1 };
}

export const TRIGGER_LIMIT = 6000;

/** Save the beat and hit times of the chosen track with the project, so the export uses the very same ones. */
export function setMusicTriggers(p: Project, triggers: { beats: readonly number[]; hits: readonly number[] }): Project {
  if (!p.music) return p;
  const next = { beats: triggers.beats.slice(0, TRIGGER_LIMIT), hits: triggers.hits.slice(0, TRIGGER_LIMIT) };
  if (JSON.stringify(p.music.triggers) === JSON.stringify(next)) return p;
  return { ...p, music: { ...p.music, triggers: next }, version: p.version + 1 };
}
