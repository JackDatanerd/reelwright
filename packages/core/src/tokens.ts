import type { Token } from "./types";

export const DEFAULT_GAP_MIN_MS = 200;

export interface InputWord {
  text: string;
  startMs: number;
  endMs: number;
  conf?: number;
}

export interface BuildTokensOptions {
  assetId: string;
  words: readonly InputWord[];
  /** Silence this long or longer becomes a gap token (SPEC 4, tunable). */
  gapMinMs?: number;
  /** Asset length; when given, trailing silence becomes a gap token too. */
  durationMs?: number;
}

/**
 * Turn transcript words into word and gap tokens for one asset.
 * - Times are rounded to integer ms; words are never allowed to overlap
 *   (a start earlier than the previous end is clamped).
 * - Silence of gapMinMs or more (including before the first word, from 0)
 *   becomes a gap token. Shorter silence stays uncovered; the time map
 *   keeps it unless a neighbouring token is cut.
 * - Ids are deterministic: `<assetId>-w<n>` and `<assetId>-g<n>`.
 */
export function buildTokens(opts: BuildTokensOptions): Token[] {
  const gapMin = opts.gapMinMs ?? DEFAULT_GAP_MIN_MS;
  const out: Token[] = [];
  let prevEnd = 0;
  let w = 0;
  let g = 0;

  const pushGap = (start: number, end: number) => {
    if (end - start >= gapMin) {
      out.push({ id: `${opts.assetId}-g${g++}`, assetId: opts.assetId, kind: "gap", start, end });
    }
  };

  for (const word of opts.words) {
    const text = word.text.trim();
    if (text === "") continue;
    const start = Math.max(Math.round(word.startMs), prevEnd);
    const end = Math.max(Math.round(word.endMs), start);
    pushGap(prevEnd, start);
    const token: Token = { id: `${opts.assetId}-w${w++}`, assetId: opts.assetId, kind: "word", start, end, text };
    if (word.conf !== undefined) token.conf = word.conf;
    out.push(token);
    prevEnd = end;
  }

  if (opts.durationMs !== undefined) pushGap(prevEnd, Math.round(opts.durationMs));
  return out;
}
