import type { Clip, Token } from "./types";

// Session 10: the silence between two things that are kept (surviving words, or held pauses).
// Cut fillers and several pause tokens inside it make ONE silence, so it is shortened as one.

/** A shortened silence plays this long: half after the word before, half before the word after. */
export const TIGHT_PAUSE_MS = 250;

export interface QuietStretch {
  /** Source ms: end of the kept thing before (or the clip's start). */
  from: number;
  /** Source ms: start of the kept thing after (or the clip's end). */
  to: number;
  hasPrev: boolean;
  hasNext: boolean;
  /** Nothing in the clip is kept because its words were cut: the silence left is nobody's. */
  emptied?: true;
  /** Pause tokens inside that are neither cut nor held. */
  gapIds: string[];
}

export function quietStretches(range: readonly Token[], removed: ReadonlySet<string>, spanStart?: number, spanEnd?: number): QuietStretch[] {
  const out: QuietStretch[] = [];
  let from = spanStart ?? range[0]?.start ?? 0;
  let hasPrev = false;
  let gapIds: string[] = [];
  for (const t of range) {
    const cut = removed.has(t.id);
    if (!cut && (t.kind === "word" || t.hold === true)) {
      out.push({ from, to: t.start, hasPrev, hasNext: true, gapIds });
      from = t.end;
      hasPrev = true;
      gapIds = [];
    } else if (!cut) gapIds.push(t.id);
  }
  const emptied = !hasPrev && range.some((t) => t.kind === "word" && removed.has(t.id));
  out.push({ from, to: spanEnd ?? range[range.length - 1]?.end ?? from, hasPrev, hasNext: false, gapIds, ...(emptied ? { emptied: true as const } : {}) });
  return out;
}

/** The part of a stretch to take out, or null when it is already short enough. */
export function tightHole(s: QuietStretch): [number, number] | null {
  const silent = !s.hasPrev && !s.hasNext;
  if (silent && !s.emptied) return null; // footage that never had words is left alone
  const keep = TIGHT_PAUSE_MS / 2;
  // A line whose words were all cut keeps one short pause, like any other silence.
  const start = s.hasPrev || silent ? s.from + keep : s.from;
  const end = s.hasNext || silent ? s.to - keep : s.to;
  return end > start ? [Math.floor(start), Math.ceil(end)] : null;
}

/**
 * A line that begins or ends right on a word, and is moved or taken out to stand alone, would start or stop flush
 * against it: the silence beside it belongs to another line. It reaches `room` ms into that silence, and never into
 * another word. Where the line beside it plays that stretch itself, the time map lets the reach give way.
 */
export function giveRoom(tokens: readonly Token[], clip: Clip, side: "start" | "end", room: number): Clip {
  const id = side === "start" ? clip.firstTokenId : clip.lastTokenId;
  const at = tokens.findIndex((t) => t.id === id);
  const edge = tokens[at];
  // A pause at the edge is the line's own silence; a cut word there is handled by the padding of a cut.
  if (!edge || edge.kind !== "word" || clip.removed.includes(edge.id)) return clip;
  const step = side === "start" ? -1 : 1;
  let word: Token | undefined;
  let last = edge;
  for (let i = at + step; i >= 0 && i < tokens.length && tokens[i]!.assetId === clip.assetId; i += step) {
    last = tokens[i]!;
    if (last.kind === "word") { word = last; break; }
  }
  if (side === "start") {
    if (clip.spanStart !== undefined) return clip;
    const from = Math.max(edge.start - room, word?.end ?? 0, 0);
    return from < edge.start ? { ...clip, spanStart: from } : clip;
  }
  if (clip.spanEnd !== undefined || clip.cutAt?.[edge.id] !== undefined) return clip; // already reaches, or nudged by hand
  const to = Math.min(edge.end + room, word ? word.start : last.end);
  return to > edge.end ? { ...clip, spanEnd: to } : clip;
}
