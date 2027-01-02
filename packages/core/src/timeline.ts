import { REFRAME_LIMITS } from "./reframe";
import { dropStaleNudges } from "./anchors";
import { brollAt, brollSpans, overlaySpans, splitOverlays, withOverlays, type BrollSpan, type OverlaySpan } from "./broll";
import { duplicateClip, takenClipIds } from "./clips";
import { DOCUMENT_LIMITS, overfills } from "./document";
import { placeSfx, splitSfx, withSfx } from "./sfx";
import { quietStretches, tightHole } from "./quiet";
import { SPEED, sameSpeed, speedAt } from "./speed";
import { deriveCaptions } from "./captions";
import type { CaptionOptions } from "./chunker";
import { CoreError } from "./errors";
import { OTHER_RATIOS } from "./ratio";
import { fitKeys, keysInRange, keysProblem, pathAt, pathYAt, splitKeys, type ReframeKey } from "./reframe";
import { clipSpans, createTimeMap, cutMark, heardRange, segmentSource, type TimeMap } from "./timemap";
import { assertValidProject } from "./validate";
import type { Clip, Overlay, Project, Token } from "./types";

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
  | "empty_half"
  | "project_full"
  | "timing_would_change"
  | "bad_speed"
  | "id_in_use"
  | "broll_full"
  | "too_many_keys"
  | "too_many_clips"
  | "nothing_left"
  | "last_clip"
  | "no_next"
  | "not_continuous"
  | "different_speed"
  | "different_framing"
  | "different_effects"
  | "broll_would_change";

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
  empty_half: "Splitting here would make a line with nothing in it. Pick a spot with something that stays on both sides.",
  project_full: "This project is as big as it can get, so this change would stop it saving. Remove a video's script or some lines first.",
  too_many_clips: "This project has as many lines as it can hold.",
  too_many_keys: "This clip has as many framing keys as it can hold. Remove some before splitting it.",
  broll_full: "Splitting here would make more pieces of B-roll than a project can hold. Remove one first.",
  nothing_left: "That would leave nothing to play. Remove the clip instead.",
  last_clip: "A project needs at least one clip. Cut words in the script instead.",
  no_next: "There is no line after this one to join.",
  not_continuous: "Only a line and the one that carries straight on from it in the same video can be joined.",
  different_speed: "These two lines play at different speeds. Give them the same speed first.",
  different_framing: "These two lines are framed differently. Give both the same Fit, or Fill at the same position, first.",
  different_effects: "These two lines have different effects. Make them match first.",
  broll_would_change: "Joining would change where B-roll shows. Remove the B-roll on these lines first.",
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
 * split exists, here or among the unheard tokens around it, the project is returned unchanged with a reason.
 */
export function splitClip(input: Project, clipId: string, tokenId: string, newClipId: string): TimelineResult {
  const p = withoutStaleNudges(input, clipId);
  const r = splitAround(p, clipId, tokenId, newClipId);
  if (!r.changed) return { ...r, project: input };
  return overfills(input, r.project) ? same(input, "project_full") : r;
}

/** Whether any token in [from, to] (positions) is not cut: a line made only of cut tokens has nothing in it. */
const keepsSomething = (p: Project, removed: ReadonlySet<string>, from: number, to: number): boolean => p.tokens.slice(from, to + 1).some((t) => !removed.has(t.id));

/** After `clip` was split so that token `k` starts `newId`: a cover chosen in the second half goes with it. */
function splitCover(candidate: Project, clip: Clip, k: number, newId: string): Project {
  const cover = candidate.publish?.cover;
  if (cover?.clipId !== clip.id) return candidate;
  const tm = createTimeMap(candidate);
  const shows = (id: string) => tm.segments.some((s) => s.clipId === id && cover.srcMs >= s.srcStart && cover.srcMs < s.srcEnd);
  // A cover whose moment is cut goes by where the moment lies.
  const second = !shows(clip.id) && (shows(newId) || cover.srcMs >= candidate.tokens[k]!.start);
  return second ? { ...candidate, publish: { ...candidate.publish!, cover: { ...cover, clipId: newId } } } : candidate;
}

function withoutStaleNudges(p: Project, clipId: string): Project {
  const at = p.sequence.findIndex((c) => c.id === clipId);
  const clip = p.sequence[at];
  if (!clip?.cutAt) return p;
  const clean = dropStaleNudges(p, clip);
  if (clean === clip) return p;
  const sequence = p.sequence.slice();
  sequence[at] = clean;
  return { ...p, sequence };
}

function splitAround(p: Project, clipId: string, tokenId: string, newClipId: string): TimelineResult {
  const asked = splitExactlyAt(p, clipId, tokenId, newClipId);
  if (asked.note !== "timing_would_change") return asked;
  // Cut words and pauses are not heard, so the split may move among them: the same words stay on each side.
  const clip = p.sequence.find((c) => c.id === clipId)!;
  const cut = new Set(clip.removed);
  const { a, b } = range(p, clip);
  const k = p.tokens.findIndex((t) => t.id === tokenId);
  const heard = (i: number) => p.tokens[i]!.kind === "word" && !cut.has(p.tokens[i]!.id);
  const others: number[] = [];
  for (let i = k - 1; i > a && !heard(i); i--) others.push(i);
  for (let i = k + 1; i <= b && !heard(i - 1); i++) others.push(i);
  others.sort((x, y) => Math.abs(x - k) - Math.abs(y - k));
  for (const i of others) {
    const r = splitExactlyAt(p, clipId, p.tokens[i]!.id, newClipId);
    if (r.changed) return r;
  }
  return asked;
}

function splitExactlyAt(p: Project, clipId: string, tokenId: string, newClipId: string): TimelineResult {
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
  if (!keepsSomething(p, removed, a, k - 1) || !keepsSomething(p, removed, k, b)) return same(p, "empty_half");

  // Cut the clip in two. The first half stops at `end` and the second starts at `start` (source ms). Both are usually
  // the same token edge; try the next token's start first (keeps the silence with the first clip, which is where its
  // caption hold looks), then the previous token's end. Where a cut or a shortened pause lies across the split, the
  // halves stop and start where the sound did, reaching past their own words if they must.
  const prevTok = p.tokens[k - 1]!;
  const nextTok = p.tokens[k]!;
  const baseClip = clip;
  const base = p;
  const tm = createTimeMap(base);
  const before = mergedSpans(tm, [clipId]);
  const inA = (id: string) => p.tokens.findIndex((t) => t.id === id) < k;
  const ends = [nextTok.start, prevTok.end];
  const startsAt = [nextTok.start, prevTok.end];
  const mine = tm.segments.filter((x) => x.clipId === clipId);
  for (let n = 0; n + 1 < mine.length; n++) {
    const gone = [mine[n]!.srcEnd, mine[n + 1]!.srcStart] as const;
    if (gone[0] < gone[1] && gone[0] <= nextTok.end && gone[1] >= prevTok.start) { ends.push(gone[0]); startsAt.push(gone[1]); }
  }
  const pairs: Array<[number, number]> = [[nextTok.start, nextTok.start], [prevTok.end, prevTok.end]];
  for (const e of ends) for (const s of startsAt) pairs.push([e, s]);
  // A pause marked as shortened that lost no sound (it was short enough already) would lose some once one side of it is
  // in the other half. Where nothing else fits, the halves leave that mark off: the pause plays as it did.
  const lastSource = baseClip.spanEnd ?? p.tokens[b]!.end;
  const idle = new Set(quietStretches(p.tokens.slice(a, b + 1), removed, baseClip.spanStart ?? p.tokens[a]!.start, lastSource).filter((q) => tightHole(q) === null).flatMap((q) => q.gapIds));
  const marks = baseClip.tightened ?? [];
  const markSets = marks.some((id) => idle.has(id)) ? [marks, marks.filter((id) => !idle.has(id))] : [marks];
  // The first pair that keeps the sound may still lose B-roll or a sound at the split, where another pair would not.
  const shownBefore = base.overlays ? brollSpans(base, tm) : [];
  const soundsBefore = base.sfx ? placeSfx(base, tm).lost.length : 0;
  let best: { project: Project; cost: number } | null = null;
  let full = false;
  for (const tightenedNow of markSets) for (const [end, start] of pairs) {
    if (best?.cost === 0) break;
    if (end < prevTok.end || start > nextTok.start) continue;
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
    // Both halves follow the path the whole clip had. A key is added on the line where each half stops or starts: the two
    // differ when a half reaches into a cut.
    // A nudged end plays on past `end`, so the first half's path has to run that far too.
    const firstEnd = Math.max(end, heardRange(base, { ...first, ...(end !== prevTok.end ? { spanEnd: end } : {}) })?.end ?? end);
    const secondStart = Math.min(start, heardRange(base, { ...second, ...(start !== nextTok.start ? { spanStart: start } : {}) })?.start ?? start);
    const halves = (keys: readonly ReframeKey[], followed: boolean) => {
      let a = splitKeys(keys, firstEnd)[0], b = splitKeys(keys, secondStart)[1];
      // Where Auto-reframe's positions stop short of the split, the key added there would say they reach it. The picture
      // is the same without it (a path holds past its ends), and the half is still known to need following.
      if (followed && a.length > 1 && keys[keys.length - 1]!.t < firstEnd) a = a.slice(0, -1);
      if (followed && b.length > 1 && keys[0]!.t > secondStart) b = b.slice(1);
      return [a, b] as const;
    };
    if (baseClip.reframe) {
      const [k1, k2] = halves(baseClip.reframe.keys, !!baseClip.followed?.includes("9:16"));
      first.reframe = { keys: k1 };
      second.reframe = { keys: k2 };
    }
    for (const ratio of OTHER_RATIOS) {
      const framing = baseClip.reframeAt?.[ratio];
      if (framing === undefined) continue;
      const [a, b] = framing === "fit" ? (["fit", "fit"] as const) : halves(framing.keys, !!baseClip.followed?.includes(ratio)).map((keys) => ({ keys }));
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
    if (end !== prevTok.end) first.spanEnd = end;
    if (start !== nextTok.start) second.spanStart = start;
    const t1 = tightenedNow.filter(inA);
    const t2 = tightenedNow.filter((id) => !inA(id));
    if (t1.length) first.tightened = t1;
    if (t2.length) second.tightened = t2;
    const sequence = base.sequence.slice();
    sequence.splice(at, 1, first, second);
    const candidate = bump(withOverlays(base, []), sequence);
    try {
      assertValidProject(candidate);
      const after = mergedSpans(createTimeMap(candidate), [clipId, newClipId]);
      if (JSON.stringify(after) !== JSON.stringify(before)) continue;
      const sounds = withSfx(splitCover(candidate, clip, k, newClipId), splitSfx(base, candidate, clip, k, newClipId));
      // Session 21: B-roll across the split becomes two pieces that carry on into each other.
      const overlays = base.overlays ? splitOverlays(base, candidate, clip, k, newClipId) : [];
      if (overlays === null) { full = true; continue; }
      const project = base.overlays ? withOverlays(sounds, overlays) : sounds;
      const map = createTimeMap(project);
      const lost = base.sfx ? Math.max(0, placeSfx(project, map).lost.length - soundsBefore) : 0;
      const changed = base.overlays ? brollDifference(shownBefore, brollSpans(project, map)) : 0;
      // Rounding at another speed moves a boundary by a millisecond or two.
      const cost = lost * 1_000_000 + (changed > 2 ? changed : 0);
      if (!best || cost < best.cost) best = { project, cost };
    } catch (e) {
      if (!(e instanceof CoreError)) throw e;
    }
  }
  if (best) return { project: best.project, changed: true };
  return same(p, full ? "broll_full" : "timing_would_change");
}

/** How long (ms) two sets of B-roll show something different. */
function brollDifference(a: readonly BrollSpan[], b: readonly BrollSpan[]): number {
  const edges = [...new Set([...a, ...b].flatMap((s) => [s.start, s.end]))].sort((x, y) => x - y);
  let ms = 0;
  for (let i = 0; i + 1 < edges.length; i++) {
    const t = edges[i]!;
    const x = brollAt(a, t), y = brollAt(b, t);
    const equal = x === null || y === null ? x === y : x.assetId === y.assetId && x.fit === y.fit && Math.abs(x.srcStart - x.start - (y.srcStart - y.start)) <= 2;
    if (!equal) ms += edges[i + 1]! - t;
  }
  return ms;
}

/**
 * Move one edge of a clip to another token of the same video, inside or outside its current range.
 * `edge: "start"` sets the first token, `"end"` the last. Cuts and shortened pauses on tokens that fall
 * outside the new range are dropped (undo brings them back). The edge's span override is cleared.
 */
export function trimClip(input: Project, clipId: string, edge: "start" | "end", tokenId: string): TimelineResult {
  const p = withoutStaleNudges(input, clipId);
  const r = trimExactly(p, clipId, edge, tokenId);
  return r.changed ? r : { ...r, project: input };
}

function trimExactly(p: Project, clipId: string, edge: "start" | "end", tokenId: string): TimelineResult {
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
  if (edge === "end") dropEndNudge(p, clip, next);
  const sequence = p.sequence.slice();
  sequence[at] = next;
  const project = bump(p, sequence);
  if (clipSpans(project, next).length === 0 && clipSpans(p, clip).length > 0) return same(p, "nothing_left");
  return { project, changed: true };
}

/**
 * A nudge is of one cut. When a trim moves where the line stops being heard, the nudge at its old end, and any left on
 * the word it now stops at, would hold the end where it was, so they go. Cut words alone move nothing and keep them.
 */
function dropEndNudge(p: Project, clip: Clip, next: Clip): void {
  if (!next.cutAt) return;
  const endOf = (c: Clip) => {
    const bare = withoutKeys(c, ["cutAt"]);
    const project = { ...p, sequence: p.sequence.map((x) => (x.id === clip.id ? bare : x)) };
    const last = clipSpans(project, bare).at(-1);
    return last ? { at: last[1], mark: cutMark(project, clip.id, last[0], last[1])?.id } : null;
  };
  const before = endOf(clip), after = endOf(next);
  if (before?.at === after?.at) return;
  const gone = new Set([before?.mark, after?.mark]);
  const own = Object.entries(next.cutAt).filter(([id]) => !gone.has(id));
  if (own.length) next.cutAt = Object.fromEntries(own);
  else delete next.cutAt;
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

/**
 * Where a trim handle dragged by `deltaMs` of TIMELINE time (negative = to the left) would move the edge: the token that
 * would become the clip's new first or last one, or null when the drag changes nothing. Dragging inwards follows what is
 * heard, through cuts and speed; dragging outwards counts from the edge token. A drag that does not get past the first
 * (or last) heard token leaves the clip alone, so cut words at its edge are not thrown away by a small movement.
 */
export function dragTrimToken(p: Project, clipId: string, edge: "start" | "end", deltaMs: number, tm: TimeMap = createTimeMap(p)): string | null {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (clip === undefined || deltaMs === 0 || !Number.isFinite(deltaMs)) return null;
  const { a, b } = range(p, clip);
  const current = edge === "start" ? clip.firstTokenId : clip.lastTokenId;
  const mine = tm.segments.filter((s) => s.clipId === clipId);
  const inward = edge === "start" ? deltaMs > 0 : deltaMs < 0;
  if (inward && mine.length) {
    const from = tm.clipStart(clipId), to = tm.clipEnd(clipId);
    const at = Math.max(from, Math.min(to - 1, Math.round((edge === "start" ? from : to) + deltaMs)));
    const seg = mine.find((s) => at >= s.tlStart && at < s.tlEnd) ?? mine[mine.length - 1]!;
    const token = nearestTrimToken(p, clipId, edge, segmentSource(seg, at));
    const i = p.tokens.findIndex((t) => t.id === token);
    const cut = new Set(clip.removed);
    let heard = edge === "start" ? a : b;
    while (heard > a - 1 && heard < b + 1 && cut.has(p.tokens[heard]!.id)) heard += edge === "start" ? 1 : -1;
    if (i < 0 || (edge === "start" ? i <= heard : i >= heard)) return null;
    // Trimming down to a pause alone would play the whole of it, however much it had been shortened.
    const trimmed = trimClip(p, clipId, edge, token!);
    if (trimmed.changed) {
      const after = createTimeMap(trimmed.project);
      if (after.clipEnd(clipId) - after.clipStart(clipId) > to - from) return null;
    }
    return token;
  }
  const base = edge === "start" ? p.tokens[a]!.start : p.tokens[b]!.end;
  const token = nearestTrimToken(p, clipId, edge, base + deltaMs * speedAt(clip.speed, base));
  return token === current ? null : token;
}

/** Take clips out and close the gap. The time map lays clips end to end, so everything after moves left. */
export function rippleDeleteClip(p: Project, clipId: string): TimelineResult & { removedMs: number } {
  const at = p.sequence.findIndex((c) => c.id === clipId);
  if (at < 0) return { ...same(p, "unknown_clip"), removedMs: 0 };
  if (p.sequence.length < 2) return { ...same(p, "last_clip"), removedMs: 0 };
  const tm = createTimeMap(p);
  const sequence = p.sequence.slice();
  sequence.splice(at, 1);
  const project = bump(withOverlays(p, (p.overlays ?? []).filter((o) => o.clipId !== clipId)), sequence);
  // The whole timeline is measured: the line before can lose its reach once it has a new neighbour.
  return { project, changed: true, removedMs: tm.duration - createTimeMap(project).duration };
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

/**
 * Several clips moved at once: each `toIndex` is where that clip is in the RESULT, so no move shifts another. Clips
 * not named keep their order in the places left over. Two asking for one place take it in the order listed, and none
 * is pushed past the end. A clip listed twice goes where it was last asked to.
 */
export function reorderClips(p: Project, moves: readonly { clipId: string; toIndex: number }[]): TimelineResult {
  const byId = new Map(p.sequence.map((c) => [c.id, c]));
  const wanted = [...new Map(moves.filter((m) => byId.has(m.clipId)).map((m) => [m.clipId, m.toIndex]))].sort((a, b) => a[1] - b[1]);
  const n = p.sequence.length;
  const slots: number[] = [];
  for (const [, to] of wanted) slots.push(Math.max(0, to, (slots[slots.length - 1] ?? -1) + 1));
  for (let k = slots.length - 1; k >= 0; k--) slots[k] = Math.min(slots[k]!, n - (slots.length - k));
  const placed = new Map(wanted.map(([id], k) => [slots[k]!, byId.get(id)!]));
  const moved = new Set(wanted.map(([id]) => id));
  const rest = p.sequence.filter((c) => !moved.has(c.id));
  let next = 0;
  const sequence = p.sequence.map((_, i) => placed.get(i) ?? rest[next++]!);
  return sequence.every((c, i) => c === p.sequence[i]) ? same(p, "no_change") : { project: bump(p, sequence), changed: true };
}

/** Where a dragged clip lands when dropped at `timelineMs` (judged by the middles of the other clips). */
export function dropIndex(p: Project, clipId: string, timelineMs: number, tm: TimeMap = createTimeMap(p)): number {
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
    if ((c.auto ?? c).start !== c.words[0]!.start) issues.push(`caption at ${c.start} does not start with its first word`);
    if (c.wordEnd !== c.words[c.words.length - 1]!.end) issues.push(`caption at ${c.start} does not end with its last word`);
    if ((c.auto ?? c).end < c.wordEnd) issues.push(`caption at ${c.start} ends before its last word`);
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
  const removed = new Set(clip.removed);
  if (!keepsSomething(p, removed, a, k - 1) || !keepsSomething(p, removed, k, b)) return null;
  const tokenId = p.tokens[k]!.id;
  // After the last word there is no spot further on to suggest, so a pause that cannot be split off is not offered.
  const wordAfter = p.tokens.slice(k, b + 1).some((t) => t.kind === "word" && !removed.has(t.id));
  if (!wordAfter && splitClip(p, clip.id, tokenId, unusedClipId(p)).note === "timing_would_change") return null;
  return { clipId: clip.id, tokenId };
}

function unusedClipId(p: Project): string {
  const used = takenClipIds(p);
  let n = 1;
  while (used.has(`probe-${n}`)) n++;
  return `probe-${n}`;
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
  // The ramp runs from the first moment that is heard to the last, not across words cut off its edges.
  const heard = heardRange(p, clip);
  const start = heard?.start ?? clip.spanStart ?? p.tokens[a]!.start;
  const end = heard?.end ?? clip.spanEnd ?? p.tokens[b]!.end;
  const { speed: _old, ...rest } = clip;
  let next: Clip = rest;
  if (from !== to && end > start) next = { ...rest, speed: [{ t: start, pct: from }, { t: end, pct: to }] };
  else if (from !== 100) next = { ...rest, speed: [{ t: start, pct: from }] };
  // A constant speed set again changes nothing, wherever its one key was put before a trim.
  const unchanged = from === to && clip.speed?.length === 1 && clip.speed[0]!.pct === from;
  if (unchanged || JSON.stringify(next.speed) === JSON.stringify(clip.speed)) return same(p, "no_change");
  const sequence = p.sequence.slice();
  sequence[at] = next;
  const project = bump(p, sequence);
  return overfills(p, project) ? same(p, "project_full") : { project, changed: true };
}

/** Use a line again: a second, independent copy right after it, with its own cuts and B-roll. */
export function reuseClip(p: Project, clipId: string, newClipId: string): TimelineResult {
  if (!p.sequence.some((c) => c.id === clipId)) return same(p, "unknown_clip");
  if (p.sequence.some((c) => c.id === newClipId)) return same(p, "id_in_use");
  if (p.sequence.length >= DOCUMENT_LIMITS.maxClips) return same(p, "too_many_clips");
  const project = duplicateClip(p, clipId, newClipId);
  return overfills(p, project) ? same(p, "project_full") : { project, changed: true };
}

/** Crop centres are whole numbers out of 10 000; a split rounds the key it adds. */
const FRAMING_SLACK = 2;
/** The padding a cut keeps on its two sides: this much of a stretch between two lines can be heard either way. */
const PADDING_BOTH_SIDES_MS = 80;

const sameAt = (a: readonly ReframeKey[], ta: number, b: readonly ReframeKey[], tb: number): boolean =>
  Math.abs(pathAt(a, ta) - pathAt(b, tb)) <= FRAMING_SLACK && Math.abs(pathYAt(a, ta) - pathYAt(b, tb)) <= FRAMING_SLACK;

/** Where a line is heard, first to last moment (source ms); null when nothing of it is. */
const heardBounds = (spans: ReadonlyArray<[number, number]>): [number, number] | null => (spans.length ? [spans[0]![0], spans[spans.length - 1]![1]] : null);

/**
 * One path that shows what `a` showed over the first line and what `b` showed over the second, or null when no path can.
 * `between` is how much of the stretch from one line to the other is heard once they are one.
 */
function joinPaths(a: readonly ReframeKey[], b: readonly ReframeKey[], first: [number, number] | null, second: [number, number] | null, between: number): ReframeKey[] | null {
  if (!first) return [...b];
  if (!second) return [...a];
  // A pause that both lines skipped and the joined one plays must not swing from one framing to the other.
  if (between > PADDING_BOTH_SIDES_MS && !sameAt(a, first[1], b, second[0])) return null;
  const follows = (keys: readonly ReframeKey[]) => ([[a, first], [b, second]] as const).every(([own, [from, to]]) =>
    [from, to, ...[...own, ...keys].map((k) => k.t).filter((t) => t > from && t < to)].every((t) => sameAt(keys, t, own, t)));
  // First the two paths as they are (what a split made comes back exactly), then only what each line shows of them.
  const whole = [...a, ...b.filter((k) => k.t > a[a.length - 1]!.t)];
  const head = [...a.filter((k) => k.t < first[1]), ...keysInRange(a, first[1], first[1])];
  const tail = [...keysInRange(b, second[0], second[0]), ...b.filter((k) => k.t > second[0])].filter((k) => k.t > first[1]);
  for (const candidate of [whole, [...head, ...tail]]) {
    const keys = fitKeys(candidate);
    if (keysProblem(keys) === null && follows(keys)) return keys;
  }
  return null;
}

/** A piece that covers the quiet at one end is now told to at another too. */
const addPause = (was: Overlay["pauses"], end: "in" | "out"): "in" | "out" | "both" => (was === undefined || was === end ? end : "both");

/** How much more or less B-roll time a join may show: the silence between two lines with no token of its own. */
const JOIN_SLACK_MS = 250;

/** For each word of these lines that has B-roll: the video it shows and the moment of it. */
function brollByWord(p: Project, tm: TimeMap, clipIds: readonly string[]): Map<string, { assetId: string; ms: number }> {
  const spans = overlaySpans(p, tm);
  const out = new Map<string, { assetId: string; ms: number }>();
  for (const id of clipIds) {
    const clip = p.sequence.find((c) => c.id === id);
    if (!clip) continue;
    const { a, b } = range(p, clip);
    for (const t of p.tokens.slice(a, b + 1)) {
      if (t.kind !== "word" || clip.removed.includes(t.id)) continue;
      const at = tm.toTimeline(id, t.start, "start");
      const s = at === null ? null : brollAt(spans, at);
      if (s) out.set(t.id, { assetId: s.assetId, ms: s.srcStart + (at! - s.start) });
    }
  }
  return out;
}

/**
 * B-roll of two lines about to become one. Trimming a line keeps B-roll on words that left it, hidden; where that would
 * lie on the other line's words it is cut back to its own line, or dropped, so two pieces never claim one word.
 */
function apartOverlays(p: Project, x: Clip, y: Clip, index: ReadonlyMap<string, number>): Overlay[] {
  const rx = range(p, x), ry = range(p, y);
  const from = (o: Overlay) => index.get(o.firstTokenId)!, to = (o: Overlay) => index.get(o.lastTokenId)!;
  const meets = (o: Overlay, r: { a: number; b: number }) => from(o) <= r.b && to(o) >= r.a;
  const kept = (p.overlays ?? []).flatMap((o): Overlay[] => {
    if (o.clipId === x.id && meets(o, ry)) {
      const { toEnd: _t, ...rest } = o;
      return from(o) > rx.b ? [] : [{ ...rest, lastTokenId: x.lastTokenId }];
    }
    if (o.clipId === y.id && meets(o, rx)) {
      const { fromStart: _f, ...rest } = o;
      return to(o) < ry.a ? [] : [{ ...rest, firstTokenId: y.firstTokenId }];
    }
    return [o];
  });
  // Two hidden pieces beyond both lines can still sit on the same words: the first line's stays.
  const mine = kept.filter((o) => o.clipId === x.id);
  return kept.filter((o) => o.clipId !== y.id || !mine.some((m) => meets(o, { a: from(m), b: to(m) })));
}

/**
 * A split can leave the first line only the tail of a piece that the second line carries on. That tail goes when the two
 * become one, so the piece that carries on starts in its video where the tail did.
 */
function withTailStart(list: Overlay[], p: Project, x: Clip, y: Clip, spans: readonly OverlaySpan[]): Overlay[] {
  const after = p.tokens[p.tokens.findIndex((t) => t.id === x.lastTokenId) + 1]?.id;
  const tail = (p.overlays ?? []).find((o) => o.clipId === x.id && o.firstTokenId === after && o.lastTokenId === after && o.toEnd);
  const from = tail && spans.find((s) => s.id === tail.id);
  if (!tail || !from || spans.some((s) => s.clipId === x.id && s.id !== tail.id && s.end === from.start)) return list;
  return list.map((o) => {
    const on = o.clipId === y.id && o.assetId === tail.assetId && o.fit === tail.fit ? spans.find((s) => s.id === o.id) : undefined;
    return on && on.start === from.end && on.srcStart === from.srcStart + (from.end - from.start) ? { ...o, srcStartMs: tail.srcStartMs } : o;
  });
}

/**
 * The opposite of a split: make a line and the one after it a single line again. Only when the second carries straight on
 * from the first in the same video, and both are shown the same way (speed, framing, effects). B-roll keeps showing on the
 * same words; sounds on cuts and the cover follow. The first line's label stays.
 */
export function joinClips(p: Project, clipId: string): TimelineResult {
  const at = p.sequence.findIndex((c) => c.id === clipId);
  const x = p.sequence[at];
  if (x === undefined) return same(p, "unknown_clip");
  const y = p.sequence[at + 1];
  if (y === undefined) return same(p, "no_next");
  const last = p.tokens.findIndex((t) => t.id === x.lastTokenId);
  if (y.assetId !== x.assetId || p.tokens[last + 1]?.id !== y.firstTokenId) return same(p, "not_continuous");
  if (!sameSpeed(x.speed, y.speed)) return same(p, "different_speed");
  const effects = (c: Clip) => JSON.stringify([c.fx?.punch === true, c.fx?.punchOn ?? null, c.fx?.shake ?? null, c.fx?.flash ?? null]);
  if (effects(x) !== effects(y)) return same(p, "different_effects");

  const next: Clip = withoutKeys({ ...x, lastTokenId: y.lastTokenId, removed: [...x.removed, ...y.removed] }, ["spanEnd", "tightened", "cutAt", "reframe", "reframeAt"]);
  if (y.spanEnd !== undefined) next.spanEnd = y.spanEnd;
  // Either half's choice of the whole picture stands for the joined line (with crop positions, neither half has it).
  if (y.wholePicture && !x.reframe) next.wholePicture = true;
  if (x.label === undefined && y.label !== undefined) next.label = y.label;
  const tightened = [...(x.tightened ?? []), ...(y.tightened ?? [])];
  if (tightened.length) next.tightened = tightened;
  const cutAt = { ...x.cutAt, ...y.cutAt };
  if (Object.keys(cutAt).length) next.cutAt = cutAt;
  if ((x.reframe === undefined) !== (y.reframe === undefined)) return same(p, "different_framing");
  // As heard in the timeline: a reach into the other line gives way there, so it is not part of what either line shows.
  const tm = createTimeMap(p);
  const playedBy = (id: string) => tm.segments.filter((s) => s.clipId === id).map((s): [number, number] => [s.srcStart, s.srcEnd]);
  const first = heardBounds(playedBy(x.id)), second = heardBounds(playedBy(y.id));
  const between = first && second ? clipSpans(p, next).reduce((sum, [from, to]) => sum + Math.max(0, Math.min(to, second[0]) - Math.max(from, first[1])), 0) : 0;
  if (x.reframe && y.reframe) {
    const keys = joinPaths(x.reframe.keys, y.reframe.keys, first, second, between);
    if (keys === null) return same(p, "different_framing");
    next.reframe = { keys };
  }
  for (const ratio of OTHER_RATIOS) {
    const f = x.reframeAt?.[ratio], g = y.reframeAt?.[ratio];
    if (f === undefined && g === undefined) continue;
    // With no 9:16 crop to follow, a ratio that is not set shows the whole picture, as "fit" does.
    const whole = (v: typeof f) => v === "fit" || (v === undefined && !x.reframe);
    if (whole(f) && whole(g)) { next.reframeAt = { ...next.reframeAt, [ratio]: "fit" }; continue; }
    if (f === undefined || g === undefined || f === "fit" || g === "fit") return same(p, "different_framing");
    const keys = joinPaths(f.keys, g.keys, first, second, between);
    if (keys === null) return same(p, "different_framing");
    next.reframeAt = { ...next.reframeAt, [ratio]: { keys } };
  }

  // Still Auto-reframe's own positions only where both halves were.
  const followed = x.followed?.filter((r) => y.followed?.includes(r));
  if (followed?.length) next.followed = followed;
  else delete next.followed;

  // B-roll that a split made into two pieces becomes one again.
  const spans = overlaySpans(p, tm);
  const index = new Map(p.tokens.map((t, i) => [t.id, i]));
  const list = withTailStart(apartOverlays(p, x, y, index), p, x, y, spans);
  let overlays = list.map((o) => (o.clipId === y.id ? { ...o, clipId: x.id } : o));
  // Two pieces are neighbours when no word is heard between them.
  const silent = (from: number, to: number, clip: Clip) => p.tokens.slice(from, to).every((t) => t.kind !== "word" || clip.removed.includes(t.id));
  // Only pieces that show: a hidden one on the cut words beside the edge is not the neighbour.
  const showing = list.filter((o) => spans.some((s) => s.id === o.id));
  const left = showing.filter((o) => o.clipId === x.id).find((o) => silent(index.get(o.lastTokenId)! + 1, last + 1, x));
  const right = showing.filter((o) => o.clipId === y.id).find((o) => silent(last + 1, index.get(o.firstTokenId)!, y));
  if (left && right && left.assetId === right.assetId && left.fit === right.fit) {
    const l = spans.find((s) => s.id === left.id), r = spans.find((s) => s.id === right.id);
    // A hidden piece that sits on the cut words between them gives way, as it does in a split; one that shows does not.
    const inside = overlays.filter((o) => o.id !== left.id && o.id !== right.id && o.clipId === x.id && index.get(o.firstTokenId)! <= index.get(right.lastTokenId)! && index.get(o.lastTokenId)! >= index.get(left.firstTokenId)!);
    if (l && r && !inside.some((o) => spans.some((s) => s.id === o.id)) && l.end === r.start && l.srcStart + (l.end - l.start) === r.srcStart) {
      overlays = overlays.filter((o) => o.id !== right.id && !inside.includes(o)).map((o) => {
        if (o.id !== left.id) return o;
        const { toEnd: _t, ...rest } = o;
        // What the right piece was told to cover, the one piece is told to cover too.
        let pauses = rest.pauses;
        if (right.pauses === "in" || right.pauses === "both") pauses = addPause(pauses, "in");
        if (right.pauses === "out" || right.pauses === "both") pauses = addPause(pauses, "out");
        return { ...rest, lastTokenId: right.lastTokenId, ...(right.toEnd ? { toEnd: true as const } : {}), ...(pauses ? { pauses } : {}) };
      });
    }
  }

  const sequence = p.sequence.slice();
  sequence.splice(at, 2, next);
  let joined = bump(withOverlays(p, overlays), sequence);
  if (p.sfx) joined = withSfx(joined, p.sfx.map((s) => (s.anchor.on === "cut" && s.anchor.clipId === y.id ? { ...s, anchor: { ...s.anchor, clipId: x.id } } : s)));
  if (p.publish?.cover?.clipId === y.id) joined = { ...joined, publish: { ...p.publish, cover: { ...p.publish.cover, clipId: x.id } } };
  if (!p.overlays) {
    assertValidProject(joined);
    return { project: joined, changed: true };
  }
  // B-roll marked as reaching the end of the first line, or the start of the second, would now reach the far end of the
  // joined one. Where that moves it, the mark at the old line edge is taken off and the piece holds to its own words.
  const was = brollByWord(p, tm, [x.id, y.id]);
  const shown = (project: Project, map: TimeMap, ids: readonly string[]) => overlaySpans(project, map).reduce((sum, s) => sum + (ids.includes(s.clipId) ? s.end - s.start : 0), 0);
  const covered = shown(p, tm, [x.id, y.id]);
  // The pauses at the old line edge: a piece that showed over one keeps it by being anchored to it.
  const free = (id: string, from: number, to: number) => !overlays.some((o) => o.id !== id && o.clipId === x.id && index.get(o.firstTokenId)! <= to && index.get(o.lastTokenId)! >= from);
  const inner = overlays.map((o) => {
    const own = list.find((l) => l.id === o.id);
    const span = spans.find((s) => s.id === o.id);
    if (own?.clipId === x.id && o.lastTokenId === own.lastTokenId && o.toEnd) {
      const { toEnd: _t, ...rest } = o;
      const from = index.get(o.lastTokenId)! + 1;
      const closing = (from > last || silent(from, last + 1, x)) && span?.end === tm.clipEnd(x.id) && free(o.id, from, last);
      return closing ? { ...rest, lastTokenId: x.lastTokenId, pauses: addPause(rest.pauses, "out") } : rest;
    }
    if (own?.clipId === y.id && o.fromStart) {
      const { fromStart: _f, ...rest } = o;
      const to = index.get(o.firstTokenId)! - 1;
      const leading = (to <= last || silent(last + 1, to + 1, y)) && span?.start === tm.clipStart(y.id) && free(o.id, last + 1, to);
      return leading ? { ...rest, firstTokenId: y.firstTokenId, pauses: addPause(rest.pauses, "in") } : rest;
    }
    return o;
  });
  // The same without the new marks, for when there was nothing at the line edge for them to cover.
  const plain = inner.map((o, i) => (o === overlays[i] ? o : (({ pauses: _p, ...rest }) => ({ ...rest, firstTokenId: overlays[i]!.firstTokenId, lastTokenId: overlays[i]!.lastTokenId, ...(overlays[i]!.pauses ? { pauses: overlays[i]!.pauses } : {}) }))(o)));
  // Of these, the one that shows nearest to as long as before; losing B-roll counts double.
  let best: { project: Project; cost: number } | null = null;
  for (const attempt of [overlays, inner, plain]) {
    const project = withOverlays(joined, attempt);
    const map = createTimeMap(project);
    const is = brollByWord(project, map, [x.id]);
    // A frame or so of difference comes from padding, not from another picture.
    const moved = was.size !== is.size || [...was].some(([id, w]) => { const n = is.get(id); return !n || n.assetId !== w.assetId || Math.abs(n.ms - w.ms) > 40; });
    // Nor may it spread over, or drop off, a stretch with no words in it. Joining itself brings back up to a short
    // silence between the two lines.
    const more = shown(project, map, [x.id]) - covered;
    if (moved || Math.abs(more) > JOIN_SLACK_MS) continue;
    const cost = more < 0 ? -2 * more : more;
    if (!best || cost < best.cost) best = { project, cost };
  }
  if (best) {
    assertValidProject(best.project);
    return { project: best.project, changed: true };
  }
  return same(p, "broll_would_change");
}
