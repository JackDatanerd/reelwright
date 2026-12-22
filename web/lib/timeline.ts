// Session 12: timeline helpers that need no React, so they can be tested.
import { TIMELINE_MESSAGE, trimClip, type Project, type TimelineResult } from "@reelwright/core";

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

export const timelineMessage = (r: TimelineResult): string => (r.note ? TIMELINE_MESSAGE[r.note] : "");
