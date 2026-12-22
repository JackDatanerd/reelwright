import type { Token } from "./types";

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
  out.push({ from, to: spanEnd ?? range[range.length - 1]?.end ?? from, hasPrev, hasNext: false, gapIds });
  return out;
}

/** The part of a stretch to take out, or null when it is already short enough. */
export function tightHole(s: QuietStretch): [number, number] | null {
  if (!s.hasPrev && !s.hasNext) return null; // a clip with nothing kept in it is left alone
  const keep = TIGHT_PAUSE_MS / 2;
  const start = s.hasPrev ? s.from + keep : s.from;
  const end = s.hasNext ? s.to - keep : s.to;
  return end > start ? [Math.floor(start), Math.ceil(end)] : null;
}
