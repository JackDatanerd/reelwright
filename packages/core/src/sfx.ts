// Session 23 (SPEC 13.9): sound effects. A sound is placed on a CUT (it follows that cut through edits), on a BEAT
// (a music time, which edits do not move) or, since Session 24, on the START of the video. What "sits on" the mark is the sound's HIT POINT, a moment inside the file:
// the start of an impact, the peak of a riser. Where each sound plays is worked out here, once; the preview and the
// export both read that answer and use the same samples for the built-in sounds. Pure.
import { cleanString } from "./text";
import { cutsOf } from "./beat-cuts";
import { createTimeMap, type TimeMap } from "./timemap";
import type { Clip, Project, Sfx, SfxAnchor } from "./types";

export const SFX_RATE = 48_000;
export const MAX_SFX = 100;
/** An uploaded sound effect is short; a longer file is music. */
export const SFX_MAX_MS = 10_000;
/** The longest FILE accepted as an effect: an encoder's padding can add some milliseconds to a ten second sound. */
export const SFX_MAX_FILE_MS = SFX_MAX_MS + 100;
export const SFX_GAIN_DB = [-30, 6] as const;
export const SFX_DEFAULT_GAIN_DB = -6;
export const LICENCE_MAX = 200;
/** A sound that is cut off by the start or the end of the video is faded over this, so it cannot click. */
export const SFX_EDGE_FADE_MS = 5;

export const BUILTIN_SFX = ["riser", "hit", "whoosh"] as const;
export type BuiltinSfx = (typeof BUILTIN_SFX)[number];
export const BUILTIN_LICENCE = "Made by this project's own code (packages/core/src/sfx.ts); no third-party material.";
export const isBuiltinSfx = (v: unknown): v is BuiltinSfx => (BUILTIN_SFX as readonly unknown[]).includes(v);

const BUILTIN_MS: Record<BuiltinSfx, { length: number; hit: number }> = {
  riser: { length: 2000, hit: 1970 },
  hit: { length: 700, hit: 0 },
  whoosh: { length: 600, hit: 300 },
};
export const builtinHitMs = (name: BuiltinSfx): number => BUILTIN_MS[name].hit;

/** Where a sound's file comes from, as one string for lists and caches. */
export const sfxKey = (s: { builtin?: BuiltinSfx; assetId?: string }): string => (s.builtin ? `builtin:${s.builtin}` : `asset:${s.assetId}`);

// ---- the built-in sounds ----

/** Repeatable noise in -1..1 (the same on every machine). */
function noise(seed: number): () => number {
  let x = seed >>> 0;
  return () => {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    return x / 0x80000000 - 1;
  };
}

const cache = new Map<BuiltinSfx, Float32Array>();

/** One channel at SFX_RATE, peak at -6 dBFS. */
export function builtinSound(name: BuiltinSfx): Float32Array {
  const had = cache.get(name);
  if (had) return had;
  const n = (BUILTIN_MS[name].length * SFX_RATE) / 1000;
  const x = new Float32Array(n);
  const rnd = noise(name === "riser" ? 0x5eed1 : name === "hit" ? 0x5eed2 : 0x5eed3);
  if (name === "riser") {
    // Noise that gets brighter and a tone that climbs, both swelling to the hit point, then a 30 ms fall.
    const top = (BUILTIN_MS.riser.hit * SFX_RATE) / 1000;
    let low = 0, phase = 0;
    for (let i = 0; i < n; i++) {
      const u = Math.min(1, i / top);
      low += (0.02 + 0.5 * u * u) * (rnd() - low);
      phase += (2 * Math.PI * (200 + 1400 * u * u)) / SFX_RATE;
      const env = i <= top ? u * u * u : 1 - (i - top) / (n - top);
      x[i] = env * (0.6 * low + 0.4 * Math.sin(phase));
    }
  } else if (name === "hit") {
    // A falling low thump with a short click on the first samples.
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SFX_RATE;
      phase += (2 * Math.PI * (45 + 110 * Math.exp(-t * 14))) / SFX_RATE;
      x[i] = Math.cos(phase) * Math.exp(-t * 7) * Math.min(1, (n - i) / 480) + 0.5 * rnd() * Math.exp(-t * 180);
    }
  } else {
    // Air passing: filtered noise, loudest and brightest in the middle.
    let low = 0, lower = 0;
    for (let i = 0; i < n; i++) {
      const s = Math.sin((Math.PI * i) / n);
      const a = 0.03 + 0.25 * s * s;
      low += a * (rnd() - low);
      lower += 0.02 * (low - lower);
      x[i] = (low - lower) * s * s * s;
    }
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(x[i]!));
  for (let i = 0; i < n; i++) x[i] = x[i]! * (0.5 / peak);
  cache.set(name, x);
  return x;
}

/**
 * The hit point of a sound that was uploaded, from its samples (any rate). A sound that builds (loudest in its second
 * half) hits at its loudest moment; one that starts loud hits where it first reaches half its peak.
 */
export function detectHitMs(x: ArrayLike<number>, rate: number): number {
  const win = Math.max(1, Math.round(rate / 200));
  const peaks: number[] = [];
  for (let a = 0; a < x.length; a += win) {
    let p = 0;
    for (let i = a; i < Math.min(x.length, a + win); i++) p = Math.max(p, Math.abs(x[i]!));
    peaks.push(p);
  }
  let best = 0;
  for (let i = 1; i < peaks.length; i++) if (peaks[i]! > peaks[best]!) best = i;
  if (!(peaks[best]! > 0)) return 0;
  const at = best >= peaks.length / 2 ? best : peaks.findIndex((p) => p >= peaks[best]! / 2);
  return Math.min(SFX_MAX_MS, Math.round((at * win * 1000) / rate));
}

// ---- where each sound plays ----

export interface SfxPlacement {
  sfx: Sfx;
  /** Timeline ms of the mark: the hit point lands here. */
  atMs: number;
  /** On a cut (the export moves it to the frame the cut really falls on). */
  cut: boolean;
}

/** Every sound that can play, in time order, and those whose mark is gone (cut removed, or past the end). */
export function placeSfx(p: Project, tm: TimeMap = createTimeMap(p)): { placed: SfxPlacement[]; lost: Sfx[] } {
  const placed: SfxPlacement[] = [];
  const lost: Sfx[] = [];
  if (!p.sfx?.length) return { placed, lost };
  const cuts = cutsOf(tm, p);
  for (const sfx of p.sfx) {
    const a = sfx.anchor;
    if (a.on === "start") {
      if (tm.duration > 0) placed.push({ sfx, atMs: 0, cut: false });
      else lost.push(sfx);
      continue;
    }
    if (a.on === "beat") {
      if (a.atMs < tm.duration) placed.push({ sfx, atMs: a.atMs, cut: false });
      else lost.push(sfx);
      continue;
    }
    const c = cuts.find((c) => c.clipId === a.clipId && c.anchor === a.wordId);
    if (c) placed.push({ sfx, atMs: c.at, cut: true });
    else lost.push(sfx);
  }
  placed.sort((x, y) => x.atMs - y.atMs);
  return { placed, lost };
}

/** One sound ready to mix: `samples` interleaved with `channels` channels at SFX_RATE. */
export interface SfxVoice {
  samples: Float32Array;
  channels: 1 | 2;
  /** Output sample of the mark. */
  mark: number;
  hitMs: number;
  gainDb: number;
}

export const msToSample = (ms: number): number => Math.round((ms * SFX_RATE) / 1000);
export const sfxGain = (db: number): number => Math.pow(10, db / 20);

/** The stereo samples [from, from + count) of the effects track of a video that is `total` samples long. */
export function sfxTrack(voices: readonly SfxVoice[], from: number, count: number, total: number): Float32Array {
  const out = new Float32Array(count * 2);
  const fade = msToSample(SFX_EDGE_FADE_MS);
  for (const v of voices) {
    const start = v.mark - msToSample(v.hitMs); // output sample of the file's first sample
    const length = Math.floor(v.samples.length / v.channels);
    const gain = sfxGain(v.gainDb);
    const a = Math.max(from, start, 0);
    const b = Math.min(from + count, start + length, total);
    const cut = start + length > total;
    for (let n = a; n < b; n++) {
      const i = (n - start) * v.channels;
      let g = cut && total - n < fade ? (gain * (total - n)) / fade : gain;
      if (start < 0 && n < fade) g = (g * n) / fade; // it began before the video did
      const o = (n - from) * 2;
      out[o] = out[o]! + g * v.samples[i]!;
      out[o + 1] = out[o + 1]! + g * v.samples[i + v.channels - 1]!;
    }
  }
  return out;
}

// ---- editing ----

export type SfxNote = "too_many" | "taken" | "unknown_sound" | "bad_mark" | "licence_needed" | "no_change";
export const SFX_MESSAGE: Record<SfxNote, string> = {
  too_many: `A project can hold ${MAX_SFX} sound effects.`,
  taken: "That sound is already on this mark.",
  unknown_sound: "That sound effect is no longer there.",
  bad_mark: "That cut or beat is not there.",
  licence_needed: "Say where this sound came from and under what licence.",
  no_change: "Nothing to change.",
};
export interface SfxResult {
  project: Project;
  changed: boolean;
  note?: SfxNote;
  /** Set when only some of the marks could be filled: how many were, and how many were not. */
  added?: number;
  left?: number;
}
const same = (project: Project, note: SfxNote): SfxResult => ({ project, changed: false, note });

export function withSfx(p: Project, sfx: readonly Sfx[]): Project {
  const next: Project = { ...p };
  if (sfx.length) next.sfx = [...sfx];
  else delete next.sfx;
  return next;
}
const edited = (p: Project, sfx: readonly Sfx[]): SfxResult => ({ project: { ...withSfx(p, sfx), version: p.version + 1 }, changed: true });

export const cleanLicence = (s: string): string => [...cleanString(s).replace(/\s+/gu, " ").trim()].slice(0, LICENCE_MAX).join("").trim();
const clampGain = (v: number, fallback: number): number => (Number.isFinite(v) ? Math.min(SFX_GAIN_DB[1], Math.max(SFX_GAIN_DB[0], Math.round(v))) : fallback);
const clampHit = (v: number, fallback: number): number => (Number.isFinite(v) ? Math.min(SFX_MAX_MS, Math.max(0, Math.round(v))) : fallback);

export type NewSound = { builtin: BuiltinSfx } | { assetId: string; licence: string; hitMs: number };

function freeId(used: ReadonlySet<string>): string {
  let n = 1;
  while (used.has(`fx-${n}`)) n++;
  return `fx-${n}`;
}

const sameAnchor = (a: SfxAnchor, b: SfxAnchor): boolean =>
  a.on === "start" ? b.on === "start" : a.on === "beat" ? b.on === "beat" && a.atMs === b.atMs : b.on === "cut" && a.clipId === b.clipId && a.wordId === b.wordId;

/** Put one sound on each of `anchors`, in one step. Marks that already carry this sound are skipped. */
export function addSfx(p: Project, sound: NewSound, anchors: readonly SfxAnchor[], gainDb: number = SFX_DEFAULT_GAIN_DB): SfxResult {
  let source: Pick<Sfx, "builtin" | "assetId" | "licence" | "hitMs">;
  if ("builtin" in sound) {
    if (!isBuiltinSfx(sound.builtin)) return same(p, "unknown_sound");
    source = { builtin: sound.builtin, hitMs: builtinHitMs(sound.builtin) };
  } else {
    const licence = cleanLicence(sound.licence);
    if (!licence) return same(p, "licence_needed");
    source = { assetId: sound.assetId, licence, hitMs: clampHit(sound.hitMs, 0) };
  }
  const tm = createTimeMap(p);
  const cuts = cutsOf(tm, p);
  const list = [...(p.sfx ?? [])];
  const used = new Set(list.map((s) => s.id));
  let added = 0, taken = 0, left = 0;
  for (const anchor of anchors) {
    const there = anchor.on === "start" ? tm.duration > 0 : anchor.on === "beat" ? Number.isInteger(anchor.atMs) && anchor.atMs >= 0 && anchor.atMs < tm.duration : cuts.some((c) => c.clipId === anchor.clipId && c.anchor === anchor.wordId);
    if (!there) return same(p, "bad_mark");
    if (list.some((s) => sfxKey(s) === sfxKey(source) && sameAnchor(s.anchor, anchor))) { taken++; continue; }
    // Fill what room there is, and say how many marks went without.
    if (list.length >= MAX_SFX) { left++; continue; }
    const id = freeId(used);
    used.add(id);
    list.push({ id, ...source, anchor: { ...anchor }, gainDb: clampGain(gainDb, SFX_DEFAULT_GAIN_DB) });
    added++;
  }
  if (!added) return same(p, left ? "too_many" : taken ? "taken" : "no_change");
  // One file has one licence: the one just given also applies where it was used before.
  const final = source.assetId === undefined ? list : list.map((s) => (s.assetId === source.assetId ? { ...s, licence: source.licence! } : s));
  const done = edited(p, final);
  return left ? { ...done, note: "too_many", added, left } : done;
}

export function removeSfx(p: Project, id: string): SfxResult {
  const list = p.sfx ?? [];
  if (!list.some((s) => s.id === id)) return same(p, "unknown_sound");
  return edited(p, list.filter((s) => s.id !== id));
}

export function updateSfx(p: Project, id: string, change: { gainDb?: number; hitMs?: number; licence?: string }): SfxResult {
  const list = p.sfx ?? [];
  const old = list.find((s) => s.id === id);
  if (!old) return same(p, "unknown_sound");
  const licence = change.licence === undefined || old.assetId === undefined ? old.licence : cleanLicence(change.licence);
  if (old.assetId !== undefined && !licence) return same(p, "licence_needed");
  const gainDb = change.gainDb === undefined ? old.gainDb : clampGain(change.gainDb, old.gainDb);
  // The built-in sounds have a known hit point.
  const hitMs = change.hitMs === undefined || old.assetId === undefined ? old.hitMs : clampHit(change.hitMs, old.hitMs);
  const sameFile = (s: Sfx): boolean => old.assetId !== undefined && s.assetId === old.assetId;
  // The hit point and the licence belong to the file, so every use of it follows; the level is this one's own.
  const hitChanged = change.hitMs !== undefined && old.assetId !== undefined && list.some((s) => sameFile(s) && s.hitMs !== hitMs);
  if (gainDb === old.gainDb && hitMs === old.hitMs && licence === old.licence && !hitChanged) return same(p, "no_change");
  return edited(p, list.map((s) => {
    const next = s === old ? { ...s, gainDb, hitMs } : s;
    return sameFile(s) ? { ...next, licence: licence!, ...(change.hitMs !== undefined ? { hitMs } : {}) } : next;
  }));
}

/**
 * The sounds after `clip` was split so that token `k` starts the clip `newId`. A sound on a cut goes with the cut, to
 * whichever half now holds it: that need not be the half of the word it was named by.
 */
export function splitSfx(before: Project, after: Project, clip: Clip, k: number, newId: string): Sfx[] {
  const list = before.sfx ?? [];
  if (!list.some((s) => s.anchor.on === "cut" && s.anchor.clipId === clip.id)) return [...list];
  const index = new Map(before.tokens.map((t, i) => [t.id, i]));
  const was = cutsOf(createTimeMap(before), before);
  const is = cutsOf(createTimeMap(after), after);
  return list.map((s) => {
    const a = s.anchor;
    if (a.on !== "cut" || a.clipId !== clip.id) return s;
    const old = was.find((c) => c.clipId === clip.id && c.anchor === a.wordId);
    const now = old && is.find((c) => (c.clipId === clip.id || c.clipId === newId) && c.srcEnd === old.srcEnd);
    if (now?.anchor) return { ...s, anchor: { ...a, clipId: now.clipId, wordId: now.anchor } };
    // Not on a cut now: it stays with its word.
    return index.get(a.wordId)! >= k ? { ...s, anchor: { ...a, clipId: newId } } : s;
  });
}

/**
 * "Use this line again": the copy's cuts get the same sounds, as far as the project has room. `after` already holds the
 * copy. A sound on a line with no word of its own is named by a word of the line before, so it is matched by where the
 * cut falls in the source, and named by the copy's own cut.
 */
export function copySfx(before: Project, after: Project, clipId: string, newId: string): Project {
  const list = before.sfx ?? [];
  if (!list.some((s) => s.anchor.on === "cut" && s.anchor.clipId === clipId)) return after;
  const used = new Set(list.map((s) => s.id));
  const was = cutsOf(createTimeMap(before), before);
  const is = cutsOf(createTimeMap(after), after);
  const clip = before.sequence.find((c) => c.id === clipId);
  const index = new Map(before.tokens.map((t, i) => [t.id, i]));
  const own = (word: string) => clip !== undefined && index.get(word)! >= index.get(clip.firstTokenId)! && index.get(word)! <= index.get(clip.lastTokenId)!;
  const copies: Sfx[] = [];
  for (const s of list) {
    if (s.anchor.on !== "cut" || s.anchor.clipId !== clipId || list.length + copies.length >= MAX_SFX) continue;
    let wordId: string | null = s.anchor.wordId;
    if (!own(wordId)) {
      const old = was.find((c) => c.clipId === clipId && c.anchor === wordId);
      wordId = (old && is.find((c) => c.clipId === newId && c.srcEnd === old.srcEnd)?.anchor) ?? null;
    }
    if (wordId === null) continue;
    const id = freeId(used);
    used.add(id);
    copies.push({ ...s, id, anchor: { ...s.anchor, clipId: newId, wordId } });
  }
  return copies.length ? withSfx(after, [...list, ...copies]) : after;
}

/** What is wrong with the sound effects of a project. A mark that is gone is not wrong: the sound is just not played. */
export function sfxProblems(p: Project): string[] {
  const list = p.sfx ?? [];
  const issues: string[] = [];
  if (list.length > MAX_SFX) issues.push("too many sound effects");
  const ids = new Set<string>();
  for (const s of list) {
    if (ids.has(s.id)) issues.push(`duplicate sound effect id ${s.id}`);
    ids.add(s.id);
    if ((s.builtin === undefined) === (s.assetId === undefined)) issues.push(`sound effect ${s.id}: needs exactly one source`);
    if (s.builtin !== undefined && !isBuiltinSfx(s.builtin)) issues.push(`sound effect ${s.id}: unknown sound`);
    if (s.assetId !== undefined && !s.licence) issues.push(`sound effect ${s.id}: no licence recorded`);
    if (!Number.isInteger(s.hitMs) || s.hitMs < 0 || s.hitMs > SFX_MAX_MS) issues.push(`sound effect ${s.id}: bad hit point`);
    if (!Number.isInteger(s.gainDb) || s.gainDb < SFX_GAIN_DB[0] || s.gainDb > SFX_GAIN_DB[1]) issues.push(`sound effect ${s.id}: bad level`);
    if (s.anchor.on === "beat" && (!Number.isInteger(s.anchor.atMs) || s.anchor.atMs < 0)) issues.push(`sound effect ${s.id}: bad beat time`);
  }
  return issues;
}
