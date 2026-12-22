import { CoreError } from "./errors";
import { assertValidProject } from "./validate";
import { quietStretches, tightHole } from "./quiet";
import type { Clip, Project } from "./types";

// SPEC 4: all mapping between source and timeline time goes through this module.
//
// Model: a clip plays the source span [first.start, last.end] minus the spans of
// its removed tokens. Surviving pieces ("segments") are played back to back, and
// clips are laid end to end in sequence order. Silence shorter than the gap
// threshold is not a token, so it is kept (it is part of a surviving segment).
//
// Session 9 (SPEC 6): where a cut sits between two surviving pieces, each side keeps up to
// CUT_PADDING_MS of the removed span (never more than a quarter of it per side, so a cut always
// removes at least half of what was cut). Padding only shrinks a cut, so it can never trim into a
// word that survives. Each boundary between pieces that do not play straight through gets a
// CROSSFADE_MS audio crossfade. The crossfade uses `tail` ms of source audio after the end of one
// piece and `lead` ms before the start of the next, so the timeline (and every word time on it) is
// exactly what it was without the fade.

/** Kept on each side of a cut where the cut is long enough (ms). */
export const CUT_PADDING_MS = 40;
/** Audio crossfade at a boundary (ms): `tail` of the piece before plus `lead` of the piece after. */
export const CROSSFADE_MS = 15;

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
  const cuts: Array<[number, number]> = holes.map(([rawStart, rawEnd]) => {
    const pad = Math.min(paddingMs, Math.floor((rawEnd - rawStart) / 4));
    return [rawStart > spanStart ? rawStart + pad : rawStart, rawEnd < spanEnd ? rawEnd - pad : rawEnd];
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
  return out;
}

export function createTimeMap(p: Project, options: TimeMapOptions = {}): TimeMap {
  assertValidProject(p);
  const paddingMs = Math.max(0, Math.floor(options.paddingMs ?? CUT_PADDING_MS));
  const crossfadeMs = Math.max(0, Math.floor(options.crossfadeMs ?? CROSSFADE_MS));
  const segments: Segment[] = [];
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();
  let t = 0;
  for (const clip of p.sequence) {
    starts.set(clip.id, t);
    for (const [s, e] of clipSegmentsSource(p, clip, paddingMs)) {
      segments.push({ clipId: clip.id, assetId: clip.assetId, srcStart: s, srcEnd: e, tlStart: t, tlEnd: t + (e - s), lead: 0, tail: 0 });
      t += e - s;
    }
    ends.set(clip.id, t);
  }
  const duration = t;

  // Crossfades. A boundary where the next piece continues the same source needs none (it plays straight through).
  const tailShare = Math.floor(crossfadeMs / 2);
  for (let i = 0; i + 1 < segments.length; i++) {
    const a = segments[i]!;
    const b = segments[i + 1]!;
    if (a.assetId === b.assetId && a.srcEnd === b.srcStart) continue;
    if (crossfadeMs === 0) continue;
    let tail = tailShare;
    let lead = crossfadeMs - tailShare;
    if (a.clipId === b.clipId) {
      // Inside a clip the extra audio comes from the cut itself, and the two pieces must not use the same sound twice.
      const room = b.srcStart - a.srcEnd;
      tail = Math.min(tail, Math.floor(room / 2));
      lead = Math.min(lead, room - tail);
    } else {
      lead = Math.min(lead, b.srcStart);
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
        if (s.clipId === clipId && inside(srcMs, s.srcStart, s.srcEnd, edge)) return s.tlStart + (srcMs - s.srcStart);
      }
      return null;
    },
    toSource(timelineMs, edge = "start") {
      for (const s of segments) {
        if (inside(timelineMs, s.tlStart, s.tlEnd, edge)) {
          return { clipId: s.clipId, assetId: s.assetId, srcMs: s.srcStart + (timelineMs - s.tlStart) };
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
