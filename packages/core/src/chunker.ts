import { CoreError } from "./errors";
import {
  ATTACHES_BACKWARD,
  CLAUSE_STARTERS,
  NEEDS_COMPLEMENT,
  PHRASE_STARTERS,
  SUBJECT_PRONOUNS,
  clauseEndStrength,
  isPunctuationOnly,
  isSentenceEnd,
  joinsName,
  joinsNumber,
  normWord,
} from "./lexicon";

// SPEC 5, auto breaks by priority:
//   1 user flags  2 sentence punctuation  3 pause over 350 ms  4 template limits  5 readability.
//
// Priorities 1-3 are HARD breaks (or, for 'forbid', hard "no break"). They cut a clip's words into
// stretches. Inside a stretch, priorities 4-5 are decided together by a small search (dynamic
// programming) that picks the cheapest set of break points. Cheap breaks are the natural ones:
// at a pause, after a comma, before "and/but/because". Costly breaks are the ugly ones: after
// "the" or "to", inside "twenty five" or "John Smith". Limits are enforced far more strongly than
// readability, so readability never makes a caption longer than the template allows. The only way
// a caption goes over a limit is a user 'forbid' flag that leaves no other choice.

export interface CaptionOptions {
  /** Template limits (Session 7 will supply real ones). */
  maxWords?: number;
  maxChars?: number;
  maxDurationMs?: number;
  /** Preferred caption length in characters; lines near it score best. */
  idealChars?: number;
  /** A pause longer than this always starts a new caption (SPEC 5: 350). */
  pauseBreakMs?: number;
  /** Extra time a caption stays up after its last word, never overlapping the next (SPEC 5: up to 250). */
  holdMs?: number;
  /** The "Exact" switch: no hold, captions end exactly at the last word. */
  exact?: boolean;
}

export interface ResolvedCaptionOptions {
  maxWords: number;
  maxChars: number;
  maxDurationMs: number;
  idealChars: number;
  pauseBreakMs: number;
  holdMs: number;
  exact: boolean;
}

export const DEFAULT_CAPTION_OPTIONS: ResolvedCaptionOptions = {
  maxWords: 7,
  maxChars: 32,
  maxDurationMs: 3000,
  idealChars: 20,
  pauseBreakMs: 350,
  holdMs: 250,
  exact: false,
};

export function resolveOptions(o: CaptionOptions = {}): ResolvedCaptionOptions {
  const r = { ...DEFAULT_CAPTION_OPTIONS, ...o };
  const posInt = (v: number, name: string) => {
    if (!Number.isInteger(v) || v < 1) throw new CoreError("bad_option", `${name} must be a positive integer`);
  };
  posInt(r.maxWords, "maxWords");
  posInt(r.maxChars, "maxChars");
  posInt(r.maxDurationMs, "maxDurationMs");
  posInt(r.idealChars, "idealChars");
  if (!Number.isInteger(r.pauseBreakMs) || r.pauseBreakMs < 0) throw new CoreError("bad_option", "pauseBreakMs must be a non-negative integer");
  if (!Number.isInteger(r.holdMs) || r.holdMs < 0 || r.holdMs > 250) throw new CoreError("bad_option", "holdMs must be 0..250");
  return r;
}

/** One visible word of one clip, in timeline time, with its effective break flag. */
export interface ChunkWord {
  text: string;
  /** Timeline ms. */
  start: number;
  end: number;
  flag?: "force" | "forbid";
  /** The silence before this word, when hidden words make it shorter than the space since the word before. */
  pauseBefore?: number;
  /** A word cut or hidden just before this one ended a sentence. */
  sentenceBefore?: true;
}

/** No caption ever holds more words than an export accepts, whatever the flags say. */
export const MAX_CAPTION_WORDS = 100;

export type StartReason = "clip_start" | "user_break" | "sentence_end" | "pause" | "auto";

export interface ChunkStart {
  /** Index into the words array: the first word of a caption. */
  index: number;
  reason: StartReason;
}

// Cost model. Only the relative sizes matter.
const OVER = 100_000; // per unit over a limit: limits beat every readability cost
const C_LINE = 12; // each extra caption costs something, so we do not over-split
const BREAK_BASE = 22;
const PROTECT = 300; // splitting a number or a name
const LONE_SHORT = 40; // a one-word caption of 3 characters or fewer

/** How bad it is to start a new caption at word g (between words g-1 and g). Lower is better. */
function breakCost(words: readonly ChunkWord[], g: number): number {
  const prev = words[g - 1]!;
  const next = words[g]!;
  const a = normWord(prev.text);
  const b = normWord(next.text);
  let cost = BREAK_BASE;

  const pause = Math.max(0, next.pauseBefore ?? next.start - prev.end);
  if (pause >= 120) cost -= Math.min(16, (pause - 80) / 15);
  cost -= clauseEndStrength(prev.text);
  if (CLAUSE_STARTERS.has(b)) cost -= 10;
  else if (PHRASE_STARTERS.has(b)) cost -= 4;

  if (NEEDS_COMPLEMENT.has(a)) cost += 24;
  else if (SUBJECT_PRONOUNS.has(a)) cost += 8;
  if (ATTACHES_BACKWARD.has(b)) cost += 12;
  if (/^['\u2019]/u.test(next.text) || isPunctuationOnly(next.text)) cost += 60;
  if (joinsNumber(prev.text, next.text) || joinsName(prev.text, next.text)) cost += PROTECT;

  return Math.max(0, cost);
}

/**
 * Where do captions start? `words` are one clip's visible, surviving words in order.
 * The first word always starts a caption. Deterministic: same input, same output.
 */
export function chunkWords(words: readonly ChunkWord[], opts: ResolvedCaptionOptions): ChunkStart[] {
  const n = words.length;
  if (n === 0) return [];

  // 1. Hard decisions: user flags, sentence end, long pause. 'forbid' beats all of them.
  const hard: Array<StartReason | null> = new Array<StartReason | null>(n).fill(null);
  const forbidden: boolean[] = new Array<boolean>(n).fill(false);
  hard[0] = "clip_start";
  let run = 1;
  for (let i = 1; i < n; i++) {
    const w = words[i]!;
    const prev = words[i - 1]!;
    const full = run >= MAX_CAPTION_WORDS;
    run = w.flag === "forbid" && !full ? run + 1 : 1;
    if (w.flag === "forbid" && !full) forbidden[i] = true;
    else if (w.flag === "force") hard[i] = "user_break";
    else if (w.sentenceBefore || isSentenceEnd(prev.text, w.text)) hard[i] = "sentence_end";
    else if ((w.pauseBefore ?? w.start - prev.end) > opts.pauseBreakMs) hard[i] = "pause";
  }

  // 2. Per-word measures for the search.
  const len = words.map((w) => [...w.text].length);
  const prefix: number[] = [0];
  for (const l of len) prefix.push(prefix[prefix.length - 1]! + l);
  const bc: number[] = words.map((_, g) => (g === 0 ? 0 : breakCost(words, g)));

  const lineCost = (i: number, j: number): number => {
    const count = j - i;
    const chars = prefix[j]! - prefix[i]! + (count - 1);
    const dur = words[j - 1]!.end - words[i]!.start;
    let c = C_LINE;
    const over =
      Math.max(0, chars - opts.maxChars) + Math.max(0, count - opts.maxWords) + Math.max(0, (dur - opts.maxDurationMs) / 100);
    c += over * OVER;
    if (chars <= opts.maxChars) c += ((chars - opts.idealChars) / opts.idealChars) ** 2 * 10;
    if (count === 1 && normWord(words[i]!.text).length <= 3) c += LONE_SHORT;
    return c;
  };

  // 3. Split into stretches at hard breaks and search each one.
  const starts: ChunkStart[] = [];
  const cap = Math.max(opts.maxWords * 2, 8);
  let a = 0;
  while (a < n) {
    let b = a + 1;
    while (b < n && hard[b] === null) b++;
    starts.push({ index: a, reason: hard[a]! });

    const m = b - a;
    const best = new Array<number>(m + 1).fill(Infinity);
    const from = new Array<number>(m + 1).fill(-1);
    best[0] = 0;
    for (let i = 0; i < m; i++) {
      if (best[i] === Infinity) continue;
      let found = false;
      for (let j = i + 1; j <= m; j++) {
        if (j < m && forbidden[a + j]) continue; // no caption may start at a forbidden word
        if (j - i > cap && found) break;
        found = true;
        const total = best[i]! + lineCost(a + i, a + j) + (j < m ? bc[a + j]! : 0);
        if (total < best[j]!) {
          best[j] = total;
          from[j] = i;
        }
      }
    }
    const cuts: number[] = [];
    for (let k = m; k > 0; k = from[k]!) {
      if (from[k]! > 0) cuts.push(a + from[k]!);
    }
    cuts.reverse();
    for (const c of cuts) starts.push({ index: c, reason: "auto" });
    a = b;
  }
  return starts;
}
