import { deriveCaptions } from "./captions";
import type { CaptionOptions } from "./chunker";
import type { Caption } from "./captions";
import { createTimeMap, type TimeMap } from "./timemap";
import type { Project } from "./types";

// Session 12: snapping for the timeline. Pure: give it the project, get the points a drag can snap to.

/** A drag within this many ms of a snap point lands exactly on it. */
export const SNAP_TOLERANCE_MS = 80;

export type SnapKind = "zero" | "clip_start" | "clip_end" | "caption_start" | "caption_end" | "playhead" | "beat";

export interface SnapPoint {
  ms: number;
  kind: SnapKind;
  clipId?: string;
}

export interface SnapOptions {
  playheadMs?: number;
  /** Points that belong to this clip are left out (so a clip being dragged does not snap to itself). */
  excludeClipId?: string;
  captions?: CaptionOptions;
  /** The time map and captions already worked out for this project: what is on screen, and no second calculation. */
  derived?: { timeMap: TimeMap; captions: readonly Caption[] };
  /** Session 19: beat times, when snap to beats is on. */
  beats?: readonly number[];
}

export function snapPoints(p: Project, options: SnapOptions = {}): SnapPoint[] {
  const tm = options.derived?.timeMap ?? createTimeMap(p);
  const out: SnapPoint[] = [{ ms: 0, kind: "zero" }];
  for (const c of p.sequence) {
    if (c.id === options.excludeClipId) continue;
    out.push({ ms: tm.clipStart(c.id), kind: "clip_start", clipId: c.id }, { ms: tm.clipEnd(c.id), kind: "clip_end", clipId: c.id });
  }
  for (const c of options.derived?.captions ?? deriveCaptions(p, options.captions)) {
    if (c.clipId === options.excludeClipId) continue;
    out.push({ ms: c.start, kind: "caption_start", clipId: c.clipId }, { ms: c.wordEnd, kind: "caption_end", clipId: c.clipId });
  }
  for (const ms of options.beats ?? []) if (ms <= tm.duration) out.push({ ms, kind: "beat" });
  if (options.playheadMs !== undefined) out.push({ ms: options.playheadMs, kind: "playhead" });
  return out;
}

/** The nearest point within tolerance (the earlier one on a tie), or the time unchanged. */
export function snapTime(ms: number, points: readonly SnapPoint[], toleranceMs: number = SNAP_TOLERANCE_MS): { ms: number; point: SnapPoint | null } {
  let best: SnapPoint | null = null;
  for (const pt of points) {
    const d = Math.abs(pt.ms - ms);
    if (d > toleranceMs) continue;
    if (best === null || d < Math.abs(best.ms - ms) || (d === Math.abs(best.ms - ms) && pt.ms < best.ms)) best = pt;
  }
  return best === null ? { ms, point: null } : { ms: best.ms, point: best };
}
