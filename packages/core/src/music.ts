import { createTimeMap, segmentTimeline, type TimeMap } from "./timemap";
import { assertValidProject } from "./validate";
import type { MusicSettings, Project } from "./types";
import type { TempoChoice } from "./beats";

// Session 13 (SPEC 13.9 for sound, section 7 for music with ducking). Music plays under the voice from the start
// of the video, from its start point (music.startMs). Without `loop` a short track ends; with it the track repeats. A long
// one is cut at the end of the video, and the last
// second fades out. While someone speaks the music is lowered; WHEN is decided only from the word times, through
// the same time map as the captions, so a cut word never lowers the music and a surviving word always does.
//
// Everything here is pure and shared: the preview and the exporter read the same curve.

export interface Span { start: number; end: number }

export const MUSIC_DEFAULTS: MusicSettings = { assetId: "", gainDb: -18, duck: { on: true, amountDb: 12 } };
export const MUSIC_BOUNDS = {
  /** Where the track may start: uploads are at most 10 minutes. */
  startMs: [0, 10 * 60_000],
  gainDb: [-40, 0], duckAmountDb: [0, 30] } as const satisfies Record<string, readonly [number, number]>;

/**
 * The ducking shape. These are tunable constants (nobody has measured them on real speech yet):
 * the music starts falling `leadMs` before a speech block and is fully lowered exactly when the first word starts;
 * it starts rising when the last word ends and is back at full level `releaseMs` later; pauses shorter than
 * `mergeGapMs` do not let the music come back (it would pump). mergeGapMs must stay above leadMs + releaseMs, so
 * two ramps never overlap.
 */
export const DUCK_TIMING = { leadMs: 150, releaseMs: 300, mergeGapMs: 600 } as const;
export const MUSIC_FADE_OUT_MS = 1000;
/** Samples per second of the gain curve the exporter writes (a gain curve is smooth; 1 ms is plenty). */
export const MUSIC_CURVE_HZ = 1000;
export const MAX_DUCK_BLOCKS = 20_000;

/** Spoken time on the timeline: every surviving word, as the time map plays it. Merged, in order. */
export function speechSpans(project: Project, tm: TimeMap = createTimeMap(project)): Span[] {
  assertValidProject(project);
  const raw: Span[] = [];
  const byId = new Map(project.tokens.map((t, i) => [t.id, i] as const));
  for (const clip of project.sequence) {
    const cut = new Set(clip.removed);
    const from = byId.get(clip.firstTokenId)!;
    const to = byId.get(clip.lastTokenId)!;
    const segs = tm.segments.filter((s) => s.clipId === clip.id);
    for (let i = from; i <= to; i++) {
      const t = project.tokens[i]!;
      if (t.kind !== "word" || cut.has(t.id)) continue;
      for (const s of segs) {
        const a = Math.max(t.start, s.srcStart);
        const b = Math.min(t.end, s.srcEnd);
        if (b <= a) continue;
        const span = { start: segmentTimeline(s, a), end: segmentTimeline(s, b) };
        // A word of a millisecond or two can round to no time at all on a sped piece, which an export plan refuses.
        if (span.end > span.start) raw.push(span);
      }
    }
  }
  raw.sort((x, y) => x.start - y.start || x.end - y.end);
  const out: Span[] = [];
  for (const r of raw) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/** Speech spans joined across short pauses: one block is one stretch the music stays down. */
export function duckBlocks(spans: readonly Span[], mergeGapMs: number = DUCK_TIMING.mergeGapMs): Span[] {
  const out: Span[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && s.start - last.end < mergeGapMs) last.end = Math.max(last.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

/** The blocks for a project, ready for a plan. */
export const projectDuckBlocks = (project: Project): Span[] => duckBlocks(speechSpans(project));

const dbToGain = (db: number): number => Math.pow(10, db / 20);

/**
 * Music level (linear, 1 = full scale) at a timeline time, for a list of duck blocks: base level, minus the duck
 * amount inside a block and on its two ramps (linear in dB), times the fade-out in the last second.
 */
export function createMusicGain(blocks: readonly Span[], music: Pick<MusicSettings, "gainDb" | "duck">, durationMs: number): (tMs: number) => number {
  const depth = music.duck.on ? music.duck.amountDb : 0;
  const base = dbToGain(music.gainDb);
  const fade = Math.min(MUSIC_FADE_OUT_MS, Math.max(1, durationMs));
  const { leadMs, releaseMs } = DUCK_TIMING;
  return (t) => {
    if (t < 0 || t >= durationMs) return 0;
    let down = 0; // 0 = full level, 1 = fully ducked
    if (depth > 0 && blocks.length > 0) {
      // The last block that starts at or before t + leadMs. Blocks are at least mergeGapMs apart, which is more than
      // a release plus a lead, so no earlier block can still be ramping at this time: this one decides alone.
      let lo = 0, hi = blocks.length - 1, i = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (blocks[m]!.start - leadMs <= t) { i = m; lo = m + 1; } else hi = m - 1; }
      const b = blocks[i];
      if (b) {
        if (t >= b.start && t <= b.end) down = 1;
        else if (t < b.start) down = (t - (b.start - leadMs)) / leadMs;
        else down = t <= b.end + releaseMs ? 1 - (t - b.end) / releaseMs : 0;
      }
    }
    const fadeOut = t > durationMs - fade ? (durationMs - t) / fade : 1;
    return base * dbToGain(-depth * down) * fadeOut;
  };
}

/** The gain curve the exporter multiplies the music by, one value per 1 / MUSIC_CURVE_HZ second, covering the whole video. */
export function sampleMusicGain(blocks: readonly Span[], music: Pick<MusicSettings, "gainDb" | "duck">, durationMs: number, hz: number = MUSIC_CURVE_HZ): Float32Array {
  const n = Math.ceil((durationMs * hz) / 1000) + 1;
  const gain = createMusicGain(blocks, music, durationMs);
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) out[k] = gain((k * 1000) / hz);
  return out;
}

// ---- editing ----

const clampTo = ([lo, hi]: readonly [number, number], v: number, fallback: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback);
/** Whole dB inside the allowed range; a value that is not a number (NaN, Infinity) leaves `fallback`. */
export const clampMusicGainDb = (v: number, fallback: number = MUSIC_DEFAULTS.gainDb): number => clampTo(MUSIC_BOUNDS.gainDb, v, fallback);
export const clampDuckAmountDb = (v: number, fallback: number = MUSIC_DEFAULTS.duck.amountDb): number => clampTo(MUSIC_BOUNDS.duckAmountDb, v, fallback);

/** Put a track under the video with the default level. Replacing keeps the user's own levels. */
export function setMusicTrack(p: Project, assetId: string): Project {
  if (p.music && p.music.assetId === assetId) return p;
  // Another track has other beats: the saved times go, and so does a start point chosen in the old one.
  const { triggers: _old, tempo: _oldTempo, startMs: _start, bar: _bar, ...levels } = p.music ?? { ...MUSIC_DEFAULTS };
  const next: MusicSettings = p.music ? { ...levels, duck: { ...p.music.duck }, assetId } : { ...MUSIC_DEFAULTS, assetId, duck: { ...MUSIC_DEFAULTS.duck } };
  return { ...p, music: next, version: p.version + 1 };
}

/** Count the track's beats at half or double speed, or as heard (null). Saved hit times are not touched. */
export function setMusicTempo(p: Project, tempo: TempoChoice | null): Project {
  if (!p.music || (p.music.tempo ?? null) === tempo) return p;
  const { tempo: _old, bar: _bar, ...rest } = p.music; // another count, so another first beat of the bar
  return { ...p, music: tempo ? { ...rest, tempo } : rest, version: p.version + 1 };
}

export function removeMusic(p: Project): Project {
  if (p.music === null) return p;
  return { ...p, music: null, version: p.version + 1 };
}

/** Change levels. Out-of-range values are clamped; changing nothing returns the same project. */
export function setMusicLevels(p: Project, change: { gainDb?: number; duckOn?: boolean; duckAmountDb?: number }): Project {
  const m = p.music;
  if (m === null) return p;
  const next: MusicSettings = {
    ...m,
    gainDb: change.gainDb === undefined ? m.gainDb : clampMusicGainDb(change.gainDb, m.gainDb),
    duck: {
      on: change.duckOn === undefined ? m.duck.on : change.duckOn,
      amountDb: change.duckAmountDb === undefined ? m.duck.amountDb : clampDuckAmountDb(change.duckAmountDb, m.duck.amountDb),
    },
  };
  if (next.gainDb === m.gainDb && next.duck.on === m.duck.on && next.duck.amountDb === m.duck.amountDb) return p;
  return { ...p, music: next, version: p.version + 1 };
}

/**
 * Where in the track to start, and whether to repeat it. Either one moves every beat against the picture, so the saved
 * beat times and the chosen bar go; the caller saves the times again from the track it has.
 */
export function setMusicTiming(p: Project, change: { startMs?: number; loop?: boolean }): Project {
  const m = p.music;
  if (m === null) return p;
  const [lo, hi] = MUSIC_BOUNDS.startMs;
  const startMs = change.startMs === undefined || !Number.isFinite(change.startMs) ? m.startMs ?? 0 : Math.min(hi, Math.max(lo, Math.round(change.startMs)));
  const loop = change.loop ?? m.loop === true;
  if (startMs === (m.startMs ?? 0) && loop === (m.loop === true)) return p;
  const { startMs: _s, loop: _l, bar: _b, triggers: _t, ...rest } = m;
  return { ...p, music: { ...rest, ...(startMs > 0 ? { startMs } : {}), ...(loop ? { loop: true as const } : {}) }, version: p.version + 1 };
}

/** Say which beat (by its place in the list of beats on the timeline) starts a bar. */
export function setMusicBar(p: Project, beatIndex: number): Project {
  if (!p.music || !Number.isInteger(beatIndex) || beatIndex < 0) return p;
  const bar = beatIndex % 4;
  if (bar === (p.music.bar ?? 0)) return p;
  const { bar: _old, ...rest } = p.music;
  return { ...p, music: bar ? { ...rest, bar: bar as 1 | 2 | 3 } : rest, version: p.version + 1 };
}
