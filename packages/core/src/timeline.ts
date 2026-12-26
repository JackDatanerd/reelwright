import { REFRAME_LIMITS } from "./reframe";
import { DOCUMENT_LIMITS } from "./document";
import { splitOverlays, withOverlays } from "./broll";
import { splitSfx, withSfx } from "./sfx";
import { SPEED } from "./speed";
import { deriveCaptions } from "./captions";
import type { CaptionOptions } from "./chunker";
import { CoreError } from "./errors";
import { OTHER_RATIOS } from "./ratio";
import { splitKeys } from "./reframe";
import { createTimeMap, type TimeMap } from "./timemap";
import { assertValidProject } from "./validate";
import type { Clip, Project, Token } from "./types";

// Session 12: timeline operations. All are pure (a new Project, version + 1, or the SAME project
// object with a reason when nothing happens). The time map lays clips end to end, so every
// operation that changes the sequence is a ripple edit, and captions are derived from the time map,
// so they cannot drift from the sound.

export type TimelineNote =
  | "unknown_clip"
  | "unknown_token"
  | "clip_start"
  | "other_asset"
  | "crosses_edge"
  | "no_change"
  | "between_cuts"
  | "timing_would_change"
  | "bad_speed"
  | "id_in_use"
  | "broll_full"
  | "too_many_clips"
  | "too_many_keys";

export interface TimelineResult {
  project: Project;
  changed: boolean;
  note?: TimelineNote;
}

export const TIMELINE_MESSAGE: Record<TimelineNote, string> = {
  unknown_clip: "That clip is not in the timeline.",
  unknown_token: "That place is not in the transcript.",
  clip_start: "The clip already starts here.",
  other_asset: "A clip can only use one video.",
  crosses_edge: "The start of a clip cannot pass its end.",
  no_change: "Nothing to change.",
  bad_speed: "Speed can be set from 0.5x to 2x.",
  between_cuts: "This spot is inside a cut. Bring the cut back or pick a spot next to a word that stays.",
  timing_would_change: "Splitting exactly here would change how a cut fades, so it was not done. Pick a spot a word further on.",
  id_in_use: "That clip id is already used.",
  too_many_clips: "This project has as many lines as it can hold.",
  too_many_keys: "This clip has as many framing keys as it can hold. Remove some before splitting it.",
  broll_full: "Splitting here would make more pieces of B-roll than a project can hold. Remove one first.",
};

const same = (project: Project, note: TimelineNote): TimelineResult => ({ project, changed: false, note });
const bump = (p: Project, sequence: Clip[]): Project => ({ ...p, sequence, version: p.version + 1 });

function range(p: Project, clip: Clip): { a: number; b: number } {
  return { a: p.tokens.findIndex((t) => t.id === clip.firstTokenId), b: p.tokens.findIndex((t) => t.id === clip.lastTokenId) };
}

/** The source spans a set of clips plays, in order, with pieces that join exactly merged. Used to prove a split moved nothing. */
function mergedSpans(tm: TimeMap, clipIds: readonly string[]): Array<[number, number]> {
  const ids = new Set(clipIds);
  const out: Array<[number, number]> = [];
  for (const s of tm.segments) {
    if (!ids.has(s.clipId)) continue;
    const last = out[out.length - 1];
    if (last && last[1] === s.srcStart) last[1] = s.srcEnd;
    else out.push([s.srcStart, s.srcEnd]);
  }
  return out;
}

const withoutKeys = (clip: Clip, keys: Array<keyof Clip>): Clip => {
  const copy: Clip = { ...clip };
  for (const k of keys) delete copy[k];
  return copy;
};

/**
 * Split a clip so that `tokenId` is the first token of the new second clip (inserted right after).
 * Nothing moves: the timeline, every word time and every cut stay exactly as they were. If the split
 * falls inside a caption, the caption breaks there (a clip start always starts a caption, the same result
 * as pressing Enter on that word); no break flag is stored, so reused lines are not touched. When no exact
 * split exists the project is returned unchanged with a reason.
 */
export function splitClip(p: Project, clipId: string, tokenId: string, newClipId: string): TimelineResult {
  const at = p.sequence.findIndex((c) => c.id === clipId);
  const clip = p.sequence[at];
  if (clip === undefined) return same(p, "unknown_clip");
  if (p.sequence.some((c) => c.id === newClipId)) return same(p, "id_in_use");
  if (p.sequence.length >= DOCUMENT_LIMITS.maxClips) return same(p, "too_many_clips");
  const { a, b } = range(p, clip);
  const k = p.tokens.findIndex((t) => t.id === tokenId);
  if (k < 0 || k < a || k > b) return same(p, "unknown_token");
  if (k === a) return same(p, "clip_start");
  const removed = new Set(clip.removed);
  if (removed.has(p.tokens[k - 1]!.id) && removed.has(p.tokens[k]!.id)) return same(p, "between_cuts");

  // Cut the clip in two. Try the boundary at the next token's start first (keeps the silence with the
  // first clip, which is where its caption hold looks), then at the previous token's end.
  const prevTok = p.tokens[k - 1]!;
  const nextTok = p.tokens[k]!;
  const baseClip = clip;
  const base = p;
  const before = mergedSpans(createTimeMap(base), [clipId]);
  const inA = (id: string) => p.tokens.findIndex((t) => t.id === id) < k;
  for (const m of [...new Set([nextTok.start, prevTok.end])]) {
    let first: Clip = { ...baseClip, removed: baseClip.removed.filter(inA) };
    let second: Clip = { ...baseClip, id: newClipId, firstTokenId: tokenId, removed: baseClip.removed.filter((id) => !inA(id)) };
    first.lastTokenId = prevTok.id;
    if (baseClip.cutAt) {
      // Each half keeps the nudged ends of its own words.
      for (const [half, mine] of [[first, true], [second, false]] as const) {
        const own = Object.entries(baseClip.cutAt).filter(([id]) => inA(id) === mine);
        if (own.length) half.cutAt = Object.fromEntries(own);
        else delete half.cutAt;
      }
    }
    first = withoutKeys(first, ["tightened", "spanEnd", "reframe", "reframeAt"]);
    second = withoutKeys(second, ["tightened", "spanStart", "reframe", "reframeAt"]);
    if (baseClip.reframe) {
      // Both halves follow the path the whole clip had (a key is added on the line at the split).
      const [k1, k2] = splitKeys(baseClip.reframe.keys, m);
      first.reframe = { keys: k1 };
      second.reframe = { keys: k2 };
    }
    for (const ratio of OTHER_RATIOS) {
      const framing = baseClip.reframeAt?.[ratio];
      if (framing === undefined) continue;
      const [a, b] = framing === "fit" ? (["fit", "fit"] as const) : splitKeys(framing.keys, m).map((keys) => ({ keys }));
      first.reframeAt = { ...first.reframeAt, [ratio]: a! };
      second.reframeAt = { ...second.reframeAt, [ratio]: b! };
    }
    const framings = [first, second].flatMap((c) => [c.reframe, ...OTHER_RATIOS.map((r) => c.reframeAt?.[r])]);
    if (framings.some((f) => f !== undefined && f !== "fit" && f.keys.length > REFRAME_LIMITS.maxKeys)) return same(p, "too_many_keys");
    if (second.fx?.whip) {
      // The whip belongs to the start of the clip, which stays with the first half.
      const { whip: _w, ...rest } = second.fx;
      if (Object.keys(rest).length) second.fx = rest; else delete second.fx;
    }
    if (m !== prevTok.end) first.spanEnd = m;
    if (m !== nextTok.start) second.spanStart = m;
    const t1 = (baseClip.tightened ?? []).filter(inA);
    const t2 = (baseClip.tightened ?? []).filter((id) => !inA(id));
    if (t1.length) first.tightened = t1;
    if (t2.length) second.tightened = t2;
    const sequence = base.sequence.slice();
    sequence.splice(at, 1, first, second);
    const candidate = bump(withOverlays(base, []), sequence);
    try {
      assertValidProject(candidate);
      const after = mergedSpans(createTimeMap(candidate), [clipId, newClipId]);
      if (JSON.stringify(after) !== JSON.stringify(before)) continue;
      const sounds = withSfx(candidate, splitSfx(base, clip, k, newClipId));
      if (!base.overlays) return { project: sounds, changed: true };
      // Session 21: B-roll across the split becomes two pieces that carry on into each other.
      const overlays = splitOverlays(base, clip, k, newClipId, createTimeMap(candidate).clipStart(newClipId));
      if (overlays === null) return same(p, "broll_full");
      return { project: withOverlays(sounds, overlays), changed: true };
    } catch (e) {
      if (!(e instanceof CoreError)) throw e;
    }
  }
  return same(p, "timing_would_change");
}

/**
 * Move one edge of a clip to another token of the same video, inside or outside its current range.
 * `edge: "start"` sets the first token, `"end"` the last. Cuts and shortened pauses on tokens that fall
 * outside the new range are dropped (undo brings them back). The edge's span override is cleared.
 */
export function trimClip(p: Project, clipId: string, edge: "start" | "end", tokenId: string): TimelineResult {
  const at = p.sequence.findIndex((c) => c.id === clipId);
  const clip = p.sequence[at];
  if (clip === undefined) return same(p, "unknown_clip");
  const k = p.tokens.findIndex((t) => t.id === tokenId);
  if (k < 0) return same(p, "unknown_token");
  if (p.tokens[k]!.assetId !== clip.assetId) return same(p, "other_asset");
  let { a, b } = range(p, clip);
  if (edge === "start") {
    if (k > b) return same(p, "crosses_edge");
    if (k === a) return same(p, "no_change");
    a = k;
  } else {
    if (k < a) return same(p, "crosses_edge");
    if (k === b) return same(p, "no_change");
    b = k;
  }
  const keep = new Set(p.tokens.slice(a, b + 1).map((t) => t.id));
  const next: Clip = {
    ...clip,
    firstTokenId: p.tokens[a]!.id,
    lastTokenId: p.tokens[b]!.id,
    removed: clip.removed.filter((id) => keep.has(id)),
  };
  delete next.tightened;
  if (clip.cutAt) {
    const own = Object.entries(clip.cutAt).filter(([id]) => keep.has(id));
    if (own.length) next.cutAt = Object.fromEntries(own);
    else delete next.cutAt;
  }
  const tight = (clip.tightened ?? []).filter((id) => keep.has(id));
  if (tight.length) next.tightened = tight;
  delete next[edge === "start" ? "spanStart" : "spanEnd"];
  const sequence = p.sequence.slice();
  sequence[at] = next;
  return { project: bump(p, sequence), changed: true };
}

/** The token a trim handle dropped at `srcMs` (source time) should land on: the nearest token edge of this clip's video. */
export function nearestTrimToken(p: Project, clipId: string, edge: "start" | "end", srcMs: number): string | null {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (clip === undefined) return null;
  const { a, b } = range(p, clip);
  const pool: Token[] = p.tokens.filter((t) => t.assetId === clip.assetId);
  const idx = new Map(p.tokens.map((t, i) => [t.id, i]));
  let best: Token | null = null;
  let bestD = Infinity;
  for (const t of pool) {
    const i = idx.get(t.id)!;
    if (edge === "start" ? i > b : i < a) continue;
    const d = Math.abs((edge === "start" ? t.start : t.end) - srcMs);
    if (d < bestD) { best = t; bestD = d; }
  }
  return best?.id ?? null;
}

/** Take clips out and close the gap. The time map lays clips end to end, so everything after moves left. */
export function rippleDeleteClip(p: Project, clipId: string): TimelineResult & { removedMs: number } {
  const at = p.sequence.findIndex((c) => c.id === clipId);
  if (at < 0) return { ...same(p, "unknown_clip"), removedMs: 0 };
  const tm = createTimeMap(p);
  const removedMs = tm.clipEnd(clipId) - tm.clipStart(clipId);
  const sequence = p.sequence.slice();
  sequence.splice(at, 1);
  return { project: bump(withOverlays(p, (p.overlays ?? []).filter((o) => o.clipId !== clipId)), sequence), changed: true, removedMs };
}

/** Move a clip to a new place in the order. Same place = no edit. */
export function reorderClip(p: Project, clipId: string, toIndex: number): TimelineResult {
  const at = p.sequence.findIndex((c) => c.id === clipId);
  if (at < 0) return same(p, "unknown_clip");
  if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= p.sequence.length) throw new CoreError("bad_index", `bad index ${toIndex}`);
  if (toIndex === at) return same(p, "no_change");
  const sequence = p.sequence.slice();
  const [clip] = sequence.splice(at, 1);
  sequence.splice(toIndex, 0, clip!);
  return { project: bump(p, sequence), changed: true };
}

/** Where a dragged clip lands when dropped at `timelineMs` (judged by the middles of the other clips). */
export function dropIndex(p: Project, clipId: string, timelineMs: number): number {
  const tm = createTimeMap(p);
  let index = 0;
  for (const c of p.sequence) {
    if (c.id === clipId) continue;
    const mid = (tm.clipStart(c.id) + tm.clipEnd(c.id)) / 2;
    if (timelineMs > mid) index++;
  }
  return index;
}

/**
 * Checks that captions are locked to the sound: every word sits where the time map puts it, captions
 * are in order without overlap, and each stays inside its clip. Empty = fine.
 */
export function captionSyncProblems(p: Project, options?: CaptionOptions): string[] {
  const issues: string[] = [];
  const tm = createTimeMap(p);
  const caps = deriveCaptions(p, options);
  const seen = new Set<string>();
  let prevEnd = -1;
  for (const c of caps) {
    const clip = p.sequence.find((x) => x.id === c.clipId);
    if (clip === undefined) { issues.push(`caption of unknown clip ${c.clipId}`); continue; }
    for (const w of c.words) {
      const t = p.tokens.find((x) => x.id === w.tokenId)!;
      const s = tm.toTimeline(c.clipId, t.start, "start") ?? tm.toTimeline(c.clipId, t.start, "end");
      if (s !== null && s !== w.start) issues.push(`word ${w.tokenId}: starts at ${w.start}, the time map says ${s}`);
      if (seen.has(`${c.clipId}:${w.tokenId}`)) issues.push(`word ${w.tokenId} is in two captions`);
      seen.add(`${c.clipId}:${w.tokenId}`);
    }
    if (c.start !== c.words[0]!.start) issues.push(`caption at ${c.start} does not start with its first word`);
    if (c.wordEnd !== c.words[c.words.length - 1]!.end) issues.push(`caption at ${c.start} does not end with its last word`);
    if (c.end < c.wordEnd) issues.push(`caption at ${c.start} ends before its last word`);
    if (c.start < tm.clipStart(c.clipId) || c.end > tm.clipEnd(c.clipId)) issues.push(`caption at ${c.start} leaves its clip`);
    if (c.start < prevEnd) issues.push(`caption at ${c.start} overlaps the one before`);
    prevEnd = c.end;
  }
  return issues;
}

/**
 * Where "split the clip at the playhead" should cut: the token that becomes the first of the second clip.
 * Inside a token the nearer edge wins. Null at the very start of a clip, past the end, or in a clip of one token.
 */
export function splitTokenAt(p: Project, timelineMs: number): { clipId: string; tokenId: string } | null {
  const at = createTimeMap(p).toSource(timelineMs, "start");
  if (at === null) return null;
  const clip = p.sequence.find((c) => c.id === at.clipId);
  if (clip === undefined) return null;
  const { a, b } = range(p, clip);
  let k = -1;
  for (let i = a; i <= b; i++) {
    const t = p.tokens[i]!;
    if (at.srcMs < t.start) { k = i; break; } // in the silence before this token
    if (at.srcMs < t.end) { k = at.srcMs - t.start > (t.end - t.start) / 2 ? i + 1 : i; break; }
  }
  if (k <= a || k > b) return null;
  return { clipId: clip.id, tokenId: p.tokens[k]!.id };
}

/**
 * Session 22: how fast a clip plays. `from` and `to` are percent (100 = normal): equal = constant, different = a ramp
 * running evenly from the clip's first moment to its last. 100 and 100 takes the speed off. The keys are stored in source
 * ms (see speed.ts), so a later split, trim or reorder keeps each moment at the speed it had.
 */
export function setClipSpeed(p: Project, clipId: string, from: number, to: number = from): TimelineResult {
  const at = p.sequence.findIndex((c) => c.id === clipId);
  const clip = p.sequence[at];
  if (clip === undefined) return same(p, "unknown_clip");
  for (const v of [from, to]) if (!Number.isInteger(v) || v < SPEED.minPct || v > SPEED.maxPct) return same(p, "bad_speed");
  const { a, b } = range(p, clip);
  const start = clip.spanStart ?? p.tokens[a]!.start;
  const end = clip.spanEnd ?? p.tokens[b]!.end;
  const { speed: _old, ...rest } = clip;
  let next: Clip = rest;
  if (from !== to && end > start) next = { ...rest, speed: [{ t: start, pct: from }, { t: end, pct: to }] };
  else if (from !== 100) next = { ...rest, speed: [{ t: start, pct: from }] };
  if (JSON.stringify(next.speed) === JSON.stringify(clip.speed)) return same(p, "no_change");
  const sequence = p.sequence.slice();
  sequence[at] = next;
  return { project: bump(p, sequence), changed: true };
}
