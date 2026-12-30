import type { Caption } from "./captions";
import { segmentTimeline, type Segment, type TimeMap } from "./timemap";

// Session 6: the pure part of the preview player. The browser only supplies "what source time is the
// media at now" (its audio is the master clock); everything else, including which caption is up,
// is decided here from the same time map and derived captions that export will use.

/** How far before a segment's start the media may report after a seek (frame rounding) and still count as "at the start". */
export const SEEK_TOLERANCE_MS = 80;

export type Step =
  | { kind: "play"; segIndex: number; timelineMs: number; srcMs: number }
  /** The media must move to `srcMs` of `assetId` (same asset: just seek; other asset: load it first). */
  | { kind: "jump"; segIndex: number; assetId: string; srcMs: number; timelineMs: number }
  | { kind: "end" };

/** Index of the segment that holds a timeline time. Clamped: before 0 is the first, at or after the end is the last. -1 when there are none. */
export function segmentIndexAt(segments: readonly Segment[], timelineMs: number): number {
  if (segments.length === 0) return -1;
  let lo = 0;
  let hi = segments.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid]!.tlStart <= timelineMs) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/**
 * Given the segment being played and the media's current source time, say what the player should do.
 * Contiguous segments of one asset (clip B starts where clip A ends) play straight through; anything
 * else is a jump. Gapless jumps are Session 9; until then a jump may stutter for a moment.
 */
export function stepPlayback(segments: readonly Segment[], segIndex: number, srcMs: number): Step {
  let i = segIndex;
  let seg = segments[i];
  if (!seg) return { kind: "end" };
  if (srcMs < seg.srcStart - SEEK_TOLERANCE_MS) return { kind: "jump", segIndex: i, assetId: seg.assetId, srcMs: seg.srcStart, timelineMs: seg.tlStart };
  while (srcMs >= seg.srcEnd) {
    const next = segments[i + 1];
    if (!next) return { kind: "end" };
    // A change of speed with no gap in the source plays straight through: only the rate changes.
    if (next.assetId !== seg.assetId || next.srcStart !== seg.srcEnd) {
      return { kind: "jump", segIndex: i + 1, assetId: next.assetId, srcMs: next.srcStart, timelineMs: next.tlStart };
    }
    i++;
    seg = next;
  }
  const at = segmentTimeline(seg, Math.min(Math.max(srcMs, seg.srcStart), seg.srcEnd));
  return { kind: "play", segIndex: i, timelineMs: at, srcMs };
}

/** The caption on screen at a timeline time: start <= t < end. Captions are in timeline order and never overlap. */
export function captionAt<C extends Pick<Caption, "start" | "end">>(captions: readonly C[], timelineMs: number): C | null {
  let lo = 0;
  let hi = captions.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (captions[mid]!.start <= timelineMs) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (found < 0) return null;
  const c = captions[found]!;
  return timelineMs < c.end ? c : null;
}

/**
 * Where on the timeline a word of a clip is, for "click a word to jump". A cut word has no place of its own,
 * so it jumps to the next surviving part of its clip; with none after it, to the last moment of the clip.
 */
export function timelineOfSource(tm: TimeMap, clipId: string, srcMs: number): number {
  const exact = tm.toTimeline(clipId, srcMs, "start");
  if (exact !== null) return exact;
  const after = tm.segments.find((s) => s.clipId === clipId && s.srcStart >= srcMs);
  return after ? after.tlStart : Math.max(tm.clipStart(clipId), tm.clipEnd(clipId) - 1);
}

/** A one-segment playlist for a clip that is not in the project yet (not transcribed): plain preview of the whole file. */
export function rawSegments(assetId: string, durationMs: number): Segment[] {
  const d = Math.max(0, Math.round(durationMs));
  return d === 0 ? [] : [{ clipId: "", assetId, srcStart: 0, srcEnd: d, tlStart: 0, tlEnd: d, lead: 0, tail: 0 }];
}
