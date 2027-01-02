import { CAPTION_SHIFT_MAX_MS, deriveCaptions, type Caption } from "./captions";
import type { CaptionOptions } from "./chunker";
import { CoreError } from "./errors";
import { createTimeMap } from "./timemap";
import type { Project, Token } from "./types";

// The person's own caption timing. It is stored on the word a caption starts or ends with, so it follows that word
// through cuts and moves, and has no effect while the word is in the middle of a caption.

const clampShift = (ms: number): number => Math.max(-CAPTION_SHIFT_MAX_MS, Math.min(CAPTION_SHIFT_MAX_MS, Math.round(ms)));

const withShift = (t: Token, key: "inShift" | "outShift", ms: number): Token => {
  const { [key]: _old, ...rest } = t;
  return ms === 0 ? rest : { ...rest, [key]: ms };
};

/**
 * Move the start or the end of the caption that begins with `firstTokenId` to `toMs` on the timeline, as far as its
 * neighbours and the clip allow. The same project comes back when nothing would change.
 */
export function setCaptionEdge(p: Project, firstTokenId: string, edge: "start" | "end", toMs: number, options?: CaptionOptions): Project {
  const captions = deriveCaptions(p, options);
  const at = captions.findIndex((c) => c.firstTokenId === firstTokenId);
  const c: Caption | undefined = captions[at];
  if (!c) throw new CoreError("unknown_token", "no caption starts with that word");
  const id = edge === "start" ? c.firstTokenId : c.lastTokenId;
  const key = edge === "start" ? "inShift" : "outShift";
  // Never past a neighbour or out of the clip: what is stored is what is seen.
  const prev = captions[at - 1]?.clipId === c.clipId ? captions[at - 1] : undefined;
  const next = captions[at + 1]?.clipId === c.clipId ? captions[at + 1] : undefined;
  const tm = createTimeMap(p);
  let to = Math.max(tm.clipStart(c.clipId), Math.min(tm.clipEnd(c.clipId), toMs));
  if (edge === "start") to = Math.max(prev ? prev.start + 100 : -Infinity, Math.min(c.end - 100, to));
  else to = Math.min(next ? next.start : Infinity, Math.max(c.start + 100, to));
  const natural = (c.auto ?? c)[edge];
  const shift = clampShift(to - natural);
  const tokens = p.tokens.map((t) => (t.id === id && (t[key] ?? 0) !== shift ? withShift(t, key, shift) : t));
  return tokens.every((t, i) => t === p.tokens[i]) ? p : { ...p, tokens, version: p.version + 1 };
}

export const movedCaptionWords = (p: Project): number => p.tokens.filter((t) => t.inShift !== undefined || t.outShift !== undefined).length;

/** Give every caption its own timing back. */
export function resetCaptionTiming(p: Project): Project {
  if (movedCaptionWords(p) === 0) return p;
  return { ...p, tokens: p.tokens.map((t) => (t.inShift === undefined && t.outShift === undefined ? t : withShift(withShift(t, "inShift", 0), "outShift", 0))), version: p.version + 1 };
}
