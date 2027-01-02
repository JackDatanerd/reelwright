import { CoreError } from "./errors";
import { assertValidProject } from "./validate";
import { quietStretches, tightHole } from "./quiet";
import { isNormalSpeed, outputMs, sameSpeed, speedAt, unwarp, warp, type SpeedKey } from "./speed";
import type { Clip, Project, Token } from "./types";

// SPEC 4: all mapping between source and timeline time goes through this module.
//
// Model: a clip plays the source span [first.start, last.end] minus the spans of
// its removed tokens. Surviving pieces ("segments") are played back to back, and
// clips are laid end to end in sequence order. Silence shorter than the gap
// threshold is not a token, so it is kept (it is part of a surviving segment).
//
// Session 9 (SPEC 6): around every surviving word next to a cut, CUT_PADDING_MS is kept. It comes from the silence
// that is already there; only what that silence lacks is taken from the removed span (never more than a quarter of it
// per side, so a cut always removes at least half of what was cut). So a cut word with a pause beside it is not heard
// at all. Padding only shrinks a cut, so it can never trim into a word that survives. Each boundary between pieces that do not play straight through gets a
// CROSSFADE_MS audio crossfade. The crossfade uses `tail` ms of source audio after the end of one
// piece and `lead` ms before the start of the next, so the timeline (and every word time on it) is
// exactly what it was without the fade.
//
// Session 22: a clip may play faster or slower (speed.ts). Source spans are unchanged; only how long each piece lasts on the
// timeline is, and `lead`/`tail` are OUTPUT ms (the source they take is that times the speed).

/** Kept on each side of a cut where the cut is long enough (ms). */
export const CUT_PADDING_MS = 40;
/** Audio crossfade at a boundary (ms): `tail` of the piece before plus `lead` of the piece after. */
export const CROSSFADE_MS = 15;
/** The least a piece between two cuts must last to be worth playing (ms). */
export const MIN_PIECE_MS = 10;

export interface TimeMapOptions {
  paddingMs?: number;
  crossfadeMs?: number;
}

export interface Segment {
  clipId: string;
  assetId: string;
  srcStart: number;
  srcEnd: number;
  tlStart: number;
  tlEnd: number;
  /** The clip's speed keys (source ms); absent when the piece plays at normal speed. */
  speed?: SpeedKey[];
  /** Extra source audio before `srcStart` used only for the crossfade into this piece (ms, 0 when it plays straight on). */
  lead: number;
  /** Extra source audio after `srcEnd` used only for the crossfade out of this piece (ms). */
  tail: number;
}

/**
 * Which side of a boundary a time belongs to. Segments are half-open:
 * 'start' (default) uses [start, end), for the start of a word;
 * 'end' uses (start, end], for the end of a word.
 */
export type Edge = "start" | "end";

export interface SourcePoint {
  clipId: string;
  assetId: string;
  srcMs: number;
}

export interface TimeMap {
  segments: readonly Segment[];
  /** Total output length in ms. */
  duration: number;
  clipStart(clipId: string): number;
  clipEnd(clipId: string): number;
  /** Timeline time of a source time inside one clip; null if it is cut or outside the clip. */
  toTimeline(clipId: string, srcMs: number, edge?: Edge): number | null;
  /** Source time (and owning clip) at a timeline time; null outside [0, duration]. */
  toSource(timelineMs: number, edge?: Edge): SourcePoint | null;
}

function clipSegmentsSource(p: Project, clip: Clip, paddingMs: number): Array<[number, number]> {
  const first = p.tokens.findIndex((t) => t.id === clip.firstTokenId);
  const last = p.tokens.findIndex((t) => t.id === clip.lastTokenId);
  const range = p.tokens.slice(first, last + 1);
  const spanStart = clip.spanStart ?? range[0]!.start;
  const spanEnd = clip.spanEnd ?? range[range.length - 1]!.end;
  const cut = new Set(clip.removed);
  // Every token cut: nothing survives for any padding to sit beside, so the line plays nothing. A half of a split line
  // reaches past its last token, and would otherwise keep a few frames there.
  if (range.every((t) => cut.has(t.id))) return [];
  const holes: Array<[number, number]> = [];
  // Neighbouring cut tokens are one cut, together with the short silence between them that has no token of its own
  // (a pause under 200 ms): otherwise cutting a stretch of words would leave a sliver of pause between each pair.
  let inCut = false;
  for (const t of range) {
    if (!cut.has(t.id) || t.end <= t.start) { if (!cut.has(t.id)) inCut = false; continue; }
    const prev = holes[holes.length - 1];
    if (prev && (inCut || t.start <= prev[1])) prev[1] = Math.max(prev[1], t.end);
    else holes.push([t.start, t.end]);
    inCut = true;
  }

  // Padding is kept only next to something that survives: not at the very start or end of the clip.
  const words = range.filter((t) => t.kind === "word" && !cut.has(t.id));
  const cuts: Array<[number, number]> = holes.map(([rawStart, rawEnd]) => {
    const most = Math.min(paddingMs, Math.floor((rawEnd - rawStart) / 4));
    // How much silence is already kept between the cut and the word beside it.
    // A half of a split line reaches into a pause whose other side is in the other half. The silence there runs on to the
    // next word in the video, as it did before the split; measuring only to the reach would pad the cut differently and
    // make an exact split impossible.
    let before = spanStart;
    if (clip.spanStart !== undefined && !words.some((w) => w.end <= rawStart)) before = sourceWord(p, clip, rawStart, -1)?.end ?? spanStart;
    for (const w of words) if (w.end <= rawStart) before = Math.max(before, w.end);
    const after = words.find((w) => w.start >= rawEnd)?.start ?? (clip.spanEnd !== undefined ? sourceWord(p, clip, rawEnd, 1)?.start : undefined) ?? spanEnd;
    const pad = (quiet: number) => Math.max(0, Math.min(most, paddingMs - quiet));
    return [
      rawStart > spanStart ? rawStart + pad(rawStart - before) : rawStart,
      rawEnd < spanEnd ? rawEnd - pad(after - rawEnd) : rawEnd,
    ];
  });
  const tight = new Set(clip.tightened);
  if (tight.size > 0) {
    for (const q of quietStretches(range, cut, spanStart, spanEnd)) {
      const hole = q.gapIds.some((id) => tight.has(id)) ? tightHole(q) : null;
      if (hole) cuts.push(hole);
    }
    cuts.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  }

  const out: Array<[number, number]> = [];
  let cursor = spanStart;
  for (const [hs, he] of cuts) {
    if (hs > cursor) out.push([cursor, hs]);
    cursor = Math.max(cursor, he);
  }
  if (spanEnd > cursor) out.push([cursor, spanEnd]);
  // What two cuts leave between them can be a few ms of padding: no sound anyone hears, but a jump for the player and a
  // whole frame for the export. Never the first or last piece (a split line's reach lies there), nor part of a word.
  for (let i = out.length - 2; i > 0; i--) {
    const [from, to] = out[i]!;
    if (to - from < MIN_PIECE_MS && !words.some((w) => w.start < to && w.end > from)) out.splice(i, 1);
  }

  // Session 19: nudged cuts.
  if (clip.cutAt) {
    out.forEach((piece, i) => {
      const word = cutMark(p, clip.id, piece[0], piece[1]);
      const end = word ? clip.cutAt![word.id] : undefined;
      if (word === null || end === undefined) return;
      const { lo, hi } = cutBounds(p, word);
      const next = out[i + 1];
      if (end >= lo && end <= hi && end > piece[0] && (next === undefined || end < next[0])) piece[1] = end;
    });
  }
  return out;
}

/** The nearest word of the clip's video, in or outside the clip, that ends by `at` (dir -1) or starts from it (dir 1). */
function sourceWord(p: Project, clip: Clip, at: number, dir: 1 | -1): Token | undefined {
  let best: Token | undefined;
  for (const t of p.tokens) {
    if (t.kind !== "word" || t.assetId !== clip.assetId) continue;
    if (dir === 1 ? t.start >= at && (!best || t.start < best.start) : t.end <= at && (!best || t.end > best.end)) best = t;
  }
  return best;
}

/** The source spans one clip plays, in order. */
export function clipSpans(p: Project, clip: Clip): Array<[number, number]> {
  return clipSegmentsSource(p, clip, CUT_PADDING_MS);
}

/** From the first source moment a clip plays to the last; null when it plays nothing. */
export function heardRange(p: Project, clip: Clip): { start: number; end: number } | null {
  const spans = clipSpans(p, clip);
  return spans.length ? { start: spans[0]![0], end: spans[spans.length - 1]![1] } : null;
}

/** The last surviving word of a clip that is heard in the source span [from, to). */
export function lastWordIn(p: Project, clipId: string, from: number, to: number): Token | null {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (!clip) return null;
  const first = p.tokens.findIndex((t) => t.id === clip.firstTokenId);
  const cut = new Set(clip.removed);
  for (let i = p.tokens.findIndex((t) => t.id === clip.lastTokenId); i >= first; i--) {
    const t = p.tokens[i]!;
    if (t.kind === "word" && !cut.has(t.id) && t.start < to && t.end > from) return t;
  }
  return null;
}

/** The least of a pause a piece must play for the pause to name its cut. */
export const MIN_PAUSE_MARK_MS = 50;

/**
 * The token that names the cut at the end of the source span [from, to): the last word heard in it, else the last pause in
 * it (a piece can be all silence, and its cut still takes a nudge or a sound). Null when it holds neither.
 */
export function cutMark(p: Project, clipId: string, from: number, to: number): Token | null {
  const word = lastWordIn(p, clipId, from, to);
  if (word) return word;
  const clip = p.sequence.find((c) => c.id === clipId);
  if (!clip) return null;
  const first = p.tokens.findIndex((t) => t.id === clip.firstTokenId);
  const cut = new Set(clip.removed);
  for (let i = p.tokens.findIndex((t) => t.id === clip.lastTokenId); i >= first; i--) {
    const t = p.tokens[i]!;
    // Enough of it to be a pause: the few ms of padding left between two cuts are no place for a sound.
    if (t.kind !== "word" && !cut.has(t.id) && Math.min(t.end, to) - Math.max(t.start, from) >= MIN_PAUSE_MARK_MS) return t;
  }
  // A split half can reach into a pause that went to the other half. The pause still names the cut there, or a sound on
  // that cut would have nothing to hold on to.
  const reached = (t: Token) => t.kind !== "word" && t.assetId === clip.assetId && Math.min(t.end, to) - Math.max(t.start, from) >= MIN_PAUSE_MARK_MS;
  const after = clip.spanEnd === undefined ? undefined : p.tokens[p.tokens.findIndex((t) => t.id === clip.lastTokenId) + 1];
  if (after && reached(after)) return after;
  const ahead = clip.spanStart === undefined ? undefined : p.tokens[first - 1];
  if (ahead && reached(ahead)) return ahead;
  return null;
}

/**
 * How far the end of the piece that ends with `word` may be moved (source ms): no earlier than the word's end (or the
 * end of a held pause after it), and no later than one crossfade before the next word starts, whether that word is
 * cut or not. So it only ever moves through silence. `lo > hi` means there is no room at all.
 */
export function cutBounds(p: Project, word: Token): { lo: number; hi: number; nextWord: Token | null } {
  // A pause that names a cut (a piece with no word in it) may itself be shortened, unless it is held.
  const floor = word.kind === "word" || word.hold === true ? word.end : word.start;
  let lo = floor;
  let last = word.end;
  for (let i = p.tokens.indexOf(word) + 1; i < p.tokens.length && p.tokens[i]!.assetId === word.assetId; i++) {
    const t = p.tokens[i]!;
    if (t.kind === "word") return { lo, hi: t.start - CROSSFADE_MS, nextWord: t };
    if (t.hold === true) lo = t.end;
    last = t.end;
  }
  return { lo, hi: last, nextWord: null };
}

type Span = Pick<Segment, "srcStart" | "srcEnd" | "tlStart" | "tlEnd" | "speed">;

/** Timeline time of a source time in (or at either end of) one piece. */
export function segmentTimeline(s: Span, srcMs: number): number {
  return s.tlStart + outputMs(s.speed, s.srcStart, srcMs);
}

/** Source time (whole ms) at a timeline time of one piece. The two ends are exact; outside them the speed is held. */
export function segmentSource(s: Span, timelineMs: number): number {
  if (!s.speed) return s.srcStart + (timelineMs - s.tlStart);
  if (timelineMs === s.tlStart) return s.srcStart;
  if (timelineMs === s.tlEnd) return s.srcEnd;
  const src = Math.round(unwarp(s.speed, Math.round(warp(s.speed, s.srcStart)) + (timelineMs - s.tlStart)));
  return timelineMs > s.tlStart && timelineMs < s.tlEnd ? Math.min(s.srcEnd - 1, Math.max(s.srcStart, src)) : src;
}

/** Whether `b` carries on from `a` with nothing to blend: the same video, the next sample, the same speed. */
export function playsStraightOn(a: Pick<Segment, "assetId" | "srcEnd" | "speed">, b: Pick<Segment, "assetId" | "srcStart" | "speed">): boolean {
  return a.assetId === b.assetId && a.srcEnd === b.srcStart && sameSpeed(a.speed, b.speed);
}

/**
 * A line may reach a little past its own words: a split half (spanStart / spanEnd) keeps the padding or the shortened
 * pause that was there, and a nudged cut (cutAt) runs on into a pause. If the line next to it now plays that stretch
 * itself (the cut was brought back), the reach gives way, so no sound is heard twice.
 */
function joinReaches(p: Project, played: Array<Array<[number, number]>>): void {
  for (let i = 0; i + 1 < p.sequence.length; i++) {
    const a = p.sequence[i]!, b = p.sequence[i + 1]!;
    const last = played[i]![played[i]!.length - 1], first = played[i + 1]![0];
    if (!last || !first || a.assetId !== b.assetId) continue;
    // Only a reach can end past where the next line starts after this line's own tokens, whether a split or a nudge made it.
    if (a.spanEnd !== undefined || a.cutAt !== undefined) {
      const own = p.tokens.find((t) => t.id === a.lastTokenId)!.end;
      if (first[0] >= own && first[0] < last[1] && first[0] > last[0]) last[1] = first[0];
      // The whole piece is heard again at the start of the next line (the word before it was cut): it is not played twice.
      else if (first[0] >= own && first[0] === last[0] && first[1] >= last[1]) played[i]!.pop();
    }
    if (b.spanStart !== undefined && first[0] === b.spanStart) {
      const own = p.tokens.find((t) => t.id === b.firstTokenId)!.start;
      if (last[1] <= own && last[1] > first[0] && last[1] < first[1]) first[0] = last[1];
      // The same from the other side.
      else if (last[1] <= own && last[1] >= first[1] && last[0] <= first[0]) played[i + 1]!.shift();
    }
  }
}

export function createTimeMap(p: Project, options: TimeMapOptions = {}): TimeMap {
  assertValidProject(p);
  const paddingMs = Math.max(0, Math.floor(options.paddingMs ?? CUT_PADDING_MS));
  const crossfadeMs = Math.max(0, Math.floor(options.crossfadeMs ?? CROSSFADE_MS));
  const segments: Segment[] = [];
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();
  let t = 0;
  const played = p.sequence.map((clip) => clipSegmentsSource(p, clip, paddingMs));
  joinReaches(p, played);
  for (const [n, clip] of p.sequence.entries()) {
    starts.set(clip.id, t);
    for (const [s, e] of played[n]!) {
      const speed = isNormalSpeed(clip.speed) ? undefined : clip.speed;
      const len = outputMs(speed, s, e);
      segments.push({ clipId: clip.id, assetId: clip.assetId, srcStart: s, srcEnd: e, tlStart: t, tlEnd: t + len, ...(speed ? { speed } : {}), lead: 0, tail: 0 });
      t += len;
    }
    ends.set(clip.id, t);
  }
  const duration = t;

  // Crossfades. A boundary where the next piece continues the same source needs none (it plays straight through).
  const tailShare = Math.floor(crossfadeMs / 2);
  for (let i = 0; i + 1 < segments.length; i++) {
    const a = segments[i]!;
    const b = segments[i + 1]!;
    if (playsStraightOn(a, b)) continue;
    if (crossfadeMs === 0) continue;
    let tail = tailShare;
    let lead = crossfadeMs - tailShare;
    const va = speedAt(a.speed, a.srcEnd);
    const vb = speedAt(b.speed, b.srcStart);
    if (a.assetId === b.assetId && b.srcStart >= a.srcEnd) {
      // Further on in the same video (a cut, inside a line or where it was split): the extra audio comes from what lies
      // between, and the two pieces must not use the same sound twice.
      const room = b.srcStart - a.srcEnd;
      tail = Math.min(tail, Math.floor(Math.floor(room / 2) / va));
      lead = Math.min(lead, Math.floor((room - tail * va) / vb));
    } else {
      lead = Math.min(lead, Math.floor(b.srcStart / vb));
    }
    a.tail = tail;
    b.lead = lead;
  }

  const inside = (v: number, lo: number, hi: number, edge: Edge) => (edge === "start" ? v >= lo && v < hi : v > lo && v <= hi);

  return {
    segments,
    duration,
    clipStart(clipId) {
      const v = starts.get(clipId);
      if (v === undefined) throw new CoreError("unknown_clip", `no clip ${clipId}`);
      return v;
    },
    clipEnd(clipId) {
      const v = ends.get(clipId);
      if (v === undefined) throw new CoreError("unknown_clip", `no clip ${clipId}`);
      return v;
    },
    toTimeline(clipId, srcMs, edge = "start") {
      if (!starts.has(clipId)) throw new CoreError("unknown_clip", `no clip ${clipId}`);
      for (const s of segments) {
        if (s.clipId === clipId && inside(srcMs, s.srcStart, s.srcEnd, edge)) return segmentTimeline(s, srcMs);
      }
      return null;
    },
    toSource(timelineMs, edge = "start") {
      for (const s of segments) {
        if (inside(timelineMs, s.tlStart, s.tlEnd, edge)) {
          return { clipId: s.clipId, assetId: s.assetId, srcMs: segmentSource(s, timelineMs) };
        }
      }
      return null;
    },
  };
}

/** Convenience wrappers matching the SPEC names. Build a TimeMap once if you call these in a loop. */
export function toTimeline(p: Project, clipId: string, srcMs: number, edge: Edge = "start"): number | null {
  return createTimeMap(p).toTimeline(clipId, srcMs, edge);
}

export function toSource(p: Project, timelineMs: number, edge: Edge = "start"): SourcePoint | null {
  return createTimeMap(p).toSource(timelineMs, edge);
}
