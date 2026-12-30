// Session 12: timeline helpers that need no React, so they can be tested.
import { SNAP_TOLERANCE_MS, TIMELINE_MESSAGE, createTimeMap, snapTime, takenClipIds, trimClip, type Project, type SnapPoint, type TimeMap, type TimelineResult } from "@reelwright/core";

/** The smallest unused id of the form clip-N, so ids stay short and never collide. */
export function newClipId(p: Project): string {
  const used = takenClipIds(p);
  for (let n = p.sequence.length + 1; ; n++) if (!used.has(`clip-${n}`)) return `clip-${n}`;
}

/** The first few visible words of a clip, for its label on the strip. */
export function clipLabel(p: Project, clipId: string, max = 4): string {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (!clip) return "";
  const a = p.tokens.findIndex((t) => t.id === clip.firstTokenId);
  const b = p.tokens.findIndex((t) => t.id === clip.lastTokenId);
  const cut = new Set(clip.removed);
  const words = p.tokens.slice(a, b + 1).filter((t) => t.kind === "word" && !cut.has(t.id)).map((t) => t.text ?? "");
  return words.length === 0 ? "(no words)" : words.slice(0, max).join(" ") + (words.length > max ? "…" : "");
}

const clipLength = (p: Project, clipId: string): number => { const tm = createTimeMap(p); return tm.clipEnd(clipId) - tm.clipStart(clipId); };

/**
 * Keyboard and button trim: move an edge outward (longer) or inward by one token THAT IS HEARD. A clip can begin or end
 * with cut words, which are inside its range but not on the timeline, so a press steps over every token that would not
 * make the clip longer (or shorter), as asked. Without this a press could say "Trimmed" and change nothing, or go the
 * other way: a line cut down to a pause alone plays the whole of it.
 */
export function stepTrim(p: Project, clipId: string, edge: "start" | "end", direction: "longer" | "shorter"): TimelineResult {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (!clip) return { project: p, changed: false, note: "unknown_clip" };
  const a = p.tokens.findIndex((t) => t.id === clip.firstTokenId);
  const b = p.tokens.findIndex((t) => t.id === clip.lastTokenId);
  const cut = new Set(clip.removed);
  // The edge as heard: the first (or last) token of the range that is not cut.
  let heard = edge === "start" ? a : b;
  const inward = edge === "start" ? 1 : -1;
  while (heard > a - 1 && heard < b + 1 && cut.has(p.tokens[heard]!.id)) heard += inward;
  const step = direction === "shorter" ? inward : -inward;
  const before = clipLength(p, clipId);
  for (let i = heard + step; p.tokens[i]?.assetId === clip.assetId; i += step) {
    const r = trimClip(p, clipId, edge, p.tokens[i]!.id);
    if (r.note === "crosses_edge" || r.note === "nothing_left") return r;
    if (r.changed && (direction === "longer" ? clipLength(r.project, clipId) > before : clipLength(r.project, clipId) < before)) return r;
  }
  return { project: p, changed: false, note: "no_change" };
}

/** What letting go of a trim handle would do, in a few words: the word the clip would start or end on, and its new length. */
export function trimPreview(p: Project, clipId: string, edge: "start" | "end", tokenId: string): string {
  const r = trimClip(p, clipId, edge, tokenId);
  if (!r.changed) return r.note ? TIMELINE_MESSAGE[r.note] : "";
  const clip = r.project.sequence.find((c) => c.id === clipId)!;
  const a = r.project.tokens.findIndex((t) => t.id === clip.firstTokenId);
  const b = r.project.tokens.findIndex((t) => t.id === clip.lastTokenId);
  const cut = new Set(clip.removed);
  const words = r.project.tokens.slice(a, b + 1).filter((t) => t.kind === "word" && !cut.has(t.id));
  const word = (edge === "start" ? words[0] : words[words.length - 1])?.text;
  const tm = createTimeMap(r.project);
  const length = `${((tm.clipEnd(clipId) - tm.clipStart(clipId)) / 1000).toFixed(1)}s`;
  return word ? `${edge === "start" ? "Starts at" : "Ends on"} “${word}” · ${length}` : length;
}

/** One clip as drawn on the strip: its stretch of the timeline and where it sits, in px from the strip's left edge. */
export interface ClipBox { start: number; end: number; left: number; width: number }

/**
 * Where a timeline time falls across the strip, in px. A short clip is drawn wider than its share (it must stay big
 * enough to hold), so the lanes under the strip cannot go by time alone.
 */
export function stripX(boxes: readonly ClipBox[], ms: number): number {
  const b = boxes.find((x) => ms < x.end) ?? boxes[boxes.length - 1];
  if (!b) return 0;
  return b.left + Math.min(1, Math.max(0, (ms - b.start) / Math.max(1, b.end - b.start))) * b.width;
}

/** The moment under a pixel of the strip: the way back from stripX. */
export function stripMs(boxes: readonly ClipBox[], x: number): number {
  const b = boxes.find((c) => x < c.left + c.width) ?? boxes[boxes.length - 1];
  if (!b) return 0;
  const share = b.width > 0 ? (x - b.left) / b.width : 0;
  return b.start + Math.min(1, Math.max(0, share)) * (b.end - b.start);
}

/** How near a click must land to a snap point, on screen: the same reach for the hand at every zoom. */
export const SNAP_PX = 6;

/**
 * A click at `ms`, where one pixel is `msPerPx` of video. The playhead keeps the small fixed reach at most: with a
 * wide one, a short hop from where it stands could not be made at all.
 */
export function snapClick(ms: number, msPerPx: number, points: readonly SnapPoint[], playheadMs: number): number {
  const reach = msPerPx > 0 && Number.isFinite(msPerPx) ? SNAP_PX * msPerPx : SNAP_TOLERANCE_MS;
  const snapped = snapTime(ms, points, reach);
  if (snapped.point) return snapped.ms;
  return snapTime(ms, [{ ms: playheadMs, kind: "playhead" }], Math.min(reach, SNAP_TOLERANCE_MS)).ms;
}

/** How much video one pixel of the strip stands for, under `x`: a short clip is drawn wider than its share. */
export function stripScale(boxes: readonly ClipBox[], x: number): number {
  const b = boxes.find((c) => x < c.left + c.width) ?? boxes[boxes.length - 1];
  return b && b.width > 0 ? (b.end - b.start) / b.width : 0;
}

const TICK_STEPS = [500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000];
/** Ruler times: the smallest round step that leaves at least `minPx` between two labels. */
export function rulerTicks(total: number, widthPx: number, minPx = 56): number[] {
  if (!(total > 0)) return [];
  const step = TICK_STEPS.find((s) => (s / total) * widthPx >= minPx) ?? TICK_STEPS[TICK_STEPS.length - 1]!;
  const out: number[] = [];
  for (let t = 0; t <= total; t += step) out.push(t);
  return out;
}
export const rulerText = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}${ms % 1000 ? ".5" : ""}`;

/** Neighbouring clips with the same section label, as one stretch each. Clips without a label make no stretch. */
export function sectionRuns(p: Project, timeMap: TimeMap): Array<{ key: string; label: string; start: number; end: number }> {
  const out: Array<{ key: string; label: string; start: number; end: number }> = [];
  p.sequence.forEach((c, i) => {
    if (!c.label) return;
    const last = out[out.length - 1];
    if (last && p.sequence[i - 1]?.label === c.label) last.end = timeMap.clipEnd(c.id);
    else out.push({ key: c.id, label: c.label, start: timeMap.clipStart(c.id), end: timeMap.clipEnd(c.id) });
  });
  return out;
}

export const timelineMessage = (r: TimelineResult): string => (r.note ? TIMELINE_MESSAGE[r.note] : "");
