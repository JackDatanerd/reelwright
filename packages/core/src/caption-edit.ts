import { resolveOptions, type CaptionOptions } from "./chunker";
import { captionStartIds, clipWords } from "./captions";
import { CoreError } from "./errors";
import { createTimeMap } from "./timemap";
import type { Clip, Project, Token } from "./types";

// SPEC 5 edit operations. All pure: they return a new Project (version + 1) or, when there is
// nothing to do, the SAME project object with changed:false and a reason (so history ignores it).
//
// Break flag meaning: `break` on word W is "break BEFORE W". Split and merge act on W, the word
// that starts (or would start) the second caption.

export interface EditResult {
  project: Project;
  changed: boolean;
  /** Why nothing changed, or a note about what happened. */
  reason?: string;
}

const noop = (project: Project, reason: string): EditResult => ({ project, changed: false, reason });

function findClip(p: Project, clipId: string): Clip {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (clip === undefined) throw new CoreError("unknown_clip", `no clip ${clipId}`);
  return clip;
}

function tokenAt(p: Project, tokenId: string): number {
  const i = p.tokens.findIndex((t) => t.id === tokenId);
  if (i < 0) throw new CoreError("unknown_token", `no token ${tokenId}`);
  return i;
}

function replaceTokens(p: Project, changes: Array<[number, Token]>, extra?: Partial<Project>): Project {
  const tokens = p.tokens.slice();
  for (const [i, t] of changes) tokens[i] = t;
  return { ...p, ...extra, tokens, version: p.version + 1 };
}

function withBreak(t: Token, flag: "force" | "forbid" | undefined): Token {
  const { break: _old, ...rest } = t;
  return flag === undefined ? rest : { ...rest, break: flag };
}

interface Target {
  clip: Clip;
  index: number;
  token: Token;
  isFirst: boolean;
  starts: Set<string>;
  asIfNoOwnFlag: () => Set<string>;
}

function target(p: Project, clipId: string, tokenId: string, options?: CaptionOptions): Target {
  const opts = resolveOptions(options);
  const clip = findClip(p, clipId);
  const tm = createTimeMap(p);
  const { tokens } = clipWords(p, tm, clip);
  const idx = tokens.findIndex((t) => t.id === tokenId);
  if (idx < 0) throw new CoreError("not_a_word", `${tokenId} is not a visible, surviving word of clip ${clipId}`);
  return {
    clip,
    index: idx,
    token: tokens[idx]!,
    isFirst: idx === 0,
    starts: captionStartIds(p, tm, clip, opts),
    asIfNoOwnFlag: () => captionStartIds(p, tm, clip, opts, { tokenId, flag: null }),
  };
}

/**
 * Split the caption so that word `tokenId` starts a new one.
 * - own 'forbid': clear it if the chunker would then break there on its own; otherwise (a stale forbid
 *   that no longer changes anything) set 'force' instead, so the split is visible.
 * - otherwise set 'force'.
 * Does nothing if the word already starts a caption or is the first word of its clip.
 */
export function splitCaption(p: Project, clipId: string, tokenId: string, options?: CaptionOptions): EditResult {
  const t = target(p, clipId, tokenId, options);
  if (t.isFirst) return noop(p, "first word of the clip already starts a caption");
  if (t.starts.has(tokenId)) return noop(p, "word already starts a caption");
  const flag = t.token.break === "forbid" && t.asIfNoOwnFlag().has(tokenId) ? undefined : "force";
  const at = tokenAt(p, tokenId);
  return { project: replaceTokens(p, [[at, withBreak(t.token, flag)]]), changed: true };
}

/**
 * Merge the caption that starts at word `tokenId` into the one before it.
 * - own 'force': clear it; if the chunker would still break there, set 'forbid'.
 * - no own flag (an automatic break): set 'forbid'.
 * Does nothing if the word does not start a caption or is the first word of its clip.
 */
export function mergeCaption(p: Project, clipId: string, tokenId: string, options?: CaptionOptions): EditResult {
  const t = target(p, clipId, tokenId, options);
  if (t.isFirst) return noop(p, "captions never merge across a clip boundary");
  if (!t.starts.has(tokenId)) return noop(p, "word does not start a caption");
  const flag = t.token.break === "force" && !t.asIfNoOwnFlag().has(tokenId) ? undefined : "forbid";
  const at = tokenAt(p, tokenId);
  return { project: replaceTokens(p, [[at, withBreak(t.token, flag)]]), changed: true };
}

/**
 * A text cursor at `charOffset` (0..text length) in word `tokenId` snaps to the nearest word boundary:
 * the first half snaps before the word, the second half after it. Returns the word that would start the
 * new caption, or null when the cursor is after the clip's last visible word.
 */
export function snapCursor(p: Project, clipId: string, tokenId: string, charOffset: number): string | null {
  const clip = findClip(p, clipId);
  const { tokens } = clipWords(p, createTimeMap(p), clip);
  const idx = tokens.findIndex((t) => t.id === tokenId);
  if (idx < 0) throw new CoreError("not_a_word", `${tokenId} is not a visible, surviving word of clip ${clipId}`);
  const len = [...(tokens[idx]!.text ?? "")].length;
  if (!Number.isFinite(charOffset) || charOffset < 0 || charOffset > len) throw new CoreError("bad_range", `cursor ${charOffset} is outside the word`);
  if (charOffset * 2 <= len) return tokenId;
  return tokens[idx + 1]?.id ?? null;
}

/** Split at a text cursor (snaps first). */
export function splitAtCursor(p: Project, clipId: string, tokenId: string, charOffset: number, options?: CaptionOptions): EditResult {
  const to = snapCursor(p, clipId, tokenId, charOffset);
  if (to === null) return noop(p, "cursor is after the last word of the clip");
  return splitCaption(p, clipId, to, options);
}

/** Merge at a text cursor (snaps first). */
export function mergeAtCursor(p: Project, clipId: string, tokenId: string, charOffset: number, options?: CaptionOptions): EditResult {
  const to = snapCursor(p, clipId, tokenId, charOffset);
  if (to === null) return noop(p, "cursor is after the last word of the clip");
  return mergeCaption(p, clipId, to, options);
}

function cleanText(text: string): string {
  const t = text.trim();
  if (t === "") throw new CoreError("bad_text", "word text is empty");
  if (/\s/u.test(t)) throw new CoreError("bad_text", "a word cannot contain spaces; edit one word at a time");
  return t;
}

/** Typo fix: changes text only. Timing, confidence, flags and cuts are untouched. */
export function editWordText(p: Project, tokenId: string, text: string): EditResult {
  const at = tokenAt(p, tokenId);
  const t = p.tokens[at]!;
  if (t.kind !== "word") throw new CoreError("not_a_word", `${tokenId} is a gap`);
  const next = cleanText(text);
  if (next === t.text) return noop(p, "text is unchanged");
  return { project: replaceTokens(p, [[at, { ...t, text: next }]]), changed: true };
}

export type Realignment = { ok: true; start: number; end: number } | { ok: false; reason?: string };

/**
 * Apply the result of re-aligning one word after its speech was replaced (SPEC 5).
 * The aligner itself is external (Session 5); this applies its answer.
 * On success the word gets the new times and loses 'estimated' and 'timingFlag'; an adjacent gap token
 * follows the word's new edge. If the aligner failed, or its times overlap a neighbouring word, the OLD
 * timing is kept and the word is flagged `timingFlag: "realign_failed"`.
 */
export function applyRealignment(p: Project, tokenId: string, result: Realignment): EditResult {
  const at = tokenAt(p, tokenId);
  const t = p.tokens[at]!;
  if (t.kind !== "word") throw new CoreError("not_a_word", `${tokenId} is a gap`);

  const fail = (reason: string): EditResult => {
    if (t.timingFlag === "realign_failed") return noop(p, reason);
    return { project: replaceTokens(p, [[at, { ...t, timingFlag: "realign_failed" }]]), changed: true, reason };
  };
  if (!result.ok) return fail(result.reason ?? "alignment failed");

  const s = Math.round(result.start);
  const e = Math.round(result.end);
  if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e < s) return fail("aligner returned an invalid span");

  const prev = p.tokens[at - 1];
  const next = p.tokens[at + 1];
  const sameAsset = (o: Token | undefined): o is Token => o !== undefined && o.assetId === t.assetId;
  const lo = sameAsset(prev) ? (prev.kind === "word" ? prev.end : prev.start) : 0;
  const hi = sameAsset(next) ? (next.kind === "word" ? next.start : next.end) : Infinity;
  if (s < lo || e > hi) return fail("new timing overlaps a neighbouring word");

  const { estimated: _e, timingFlag: _f, ...rest } = t;
  const changes: Array<[number, Token]> = [[at, { ...rest, start: s, end: e }]];
  if (sameAsset(prev) && prev.kind === "gap") changes.push([at - 1, { ...prev, end: s }]);
  if (sameAsset(next) && next.kind === "gap") changes.push([at + 1, { ...next, start: e }]);
  return { project: replaceTokens(p, changes), changed: true };
}

export interface InsertWordInput {
  id: string;
  /** The new word goes right after this token, which must be inside the clip. */
  afterTokenId: string;
  text: string;
}

const MIN_SPAN = 60;
const KEEP_IN_GAP = 40;

/**
 * Add a word by hand. There is no audio for it, so its timing is an estimate and it is marked
 * `estimated`; audio is untouched. The time comes from, in order:
 *  1. silence between the two neighbours that no token covers;
 *  2. an adjacent gap token (it shrinks, keeping at least 40 ms);
 *  3. a share of an adjacent word's span, split by character count. Then BOTH words are marked estimated.
 * If the new word goes after the clip's last token, only this clip is extended to include it.
 * Tokens are shared, so a clip that reuses the same range also shows the new word.
 */
export function insertWord(p: Project, clipId: string, input: InsertWordInput): EditResult {
  const clip = findClip(p, clipId);
  if (p.tokens.some((t) => t.id === input.id)) throw new CoreError("duplicate_id", `token id ${input.id} already exists`);
  const text = cleanText(input.text);
  const ix = tokenAt(p, input.afterTokenId);
  const a = p.tokens.findIndex((t) => t.id === clip.firstTokenId);
  const b = p.tokens.findIndex((t) => t.id === clip.lastTokenId);
  if (ix < a || ix > b) throw new CoreError("bad_range", `token ${input.afterTokenId} is not in clip ${clipId}`);

  const X = p.tokens[ix]!;
  const maybeN = p.tokens[ix + 1];
  const N = maybeN !== undefined && maybeN.assetId === X.assetId ? maybeN : undefined;
  const want = Math.min(700, Math.max(150, [...text].length * 55));
  const changes: Array<[number, Token]> = [];
  let start = 0;
  let end = 0;
  let neighbourEstimated = false;

  const free = N !== undefined ? N.start - X.end : 0;
  if (N !== undefined && free >= MIN_SPAN) {
    const dur = Math.min(want, free);
    start = X.end + Math.floor((free - dur) / 2);
    end = start + dur;
  } else if (X.kind === "gap" && X.end - X.start - KEEP_IN_GAP >= MIN_SPAN) {
    const dur = Math.min(want, X.end - X.start - KEEP_IN_GAP);
    end = X.end;
    start = end - dur;
    changes.push([ix, { ...X, end: start }]);
  } else if (N !== undefined && N.kind === "gap" && N.end - N.start - KEEP_IN_GAP >= MIN_SPAN) {
    const dur = Math.min(want, N.end - N.start - KEEP_IN_GAP);
    start = N.start;
    end = start + dur;
    changes.push([ix + 1, { ...N, start: end }]);
  } else {
    const share = (w: Token, headFirst: boolean): boolean => {
      const width = w.end - w.start;
      if (width < 2) return false;
      const own = [...(w.text ?? "")].length || 1;
      const mine = [...text].length;
      const cut = Math.max(1, Math.min(width - 1, Math.round((width * mine) / (own + mine))));
      if (headFirst) {
        start = w.start;
        end = w.start + cut;
        changes.push([p.tokens.indexOf(w), { ...w, start: end, estimated: true }]);
      } else {
        end = w.end;
        start = w.end - cut;
        changes.push([p.tokens.indexOf(w), { ...w, end: start, estimated: true }]);
      }
      return true;
    };
    neighbourEstimated = (X.kind === "word" && share(X, false)) || (N !== undefined && N.kind === "word" && share(N, true));
    if (!neighbourEstimated) throw new CoreError("no_room", "no free time next to that token to place a new word");
  }

  const word: Token = { id: input.id, assetId: X.assetId, kind: "word", start, end, text, estimated: true };
  const tokens = p.tokens.slice();
  for (const [i, t] of changes) tokens[i] = t;
  tokens.splice(ix + 1, 0, word);
  const sequence =
    input.afterTokenId === clip.lastTokenId ? p.sequence.map((c) => (c.id === clip.id ? { ...c, lastTokenId: input.id } : c)) : p.sequence;
  return { project: { ...p, tokens, sequence, version: p.version + 1 }, changed: true };
}
