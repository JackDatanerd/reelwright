// Session 12: timeline helpers that need no React, so they can be tested.
import { TIMELINE_MESSAGE, createTimeMap, trimClip, type Project, type TimelineResult } from "@reelwright/core";

/** The smallest unused id of the form clip-N, so ids stay short and never collide. */
export function newClipId(p: Project): string {
  const used = new Set(p.sequence.map((c) => c.id));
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

/** Keyboard trim: move an edge one token outward (-1 start / +1 end = longer) or inward. */
export function stepTrim(p: Project, clipId: string, edge: "start" | "end", direction: "longer" | "shorter"): TimelineResult {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (!clip) return { project: p, changed: false, note: "unknown_clip" };
  const at = p.tokens.findIndex((t) => t.id === (edge === "start" ? clip.firstTokenId : clip.lastTokenId));
  const to = at + (edge === "start" ? (direction === "longer" ? -1 : 1) : direction === "longer" ? 1 : -1);
  const token = p.tokens[to];
  if (!token || token.assetId !== clip.assetId) return { project: p, changed: false, note: "no_change" };
  return trimClip(p, clipId, edge, token.id);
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

export const timelineMessage = (r: TimelineResult): string => (r.note ? TIMELINE_MESSAGE[r.note] : "");
