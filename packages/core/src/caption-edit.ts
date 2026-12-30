import { MAX_CAPTION_WORDS, resolveOptions, type CaptionOptions } from "./chunker";
import { cleanString } from "./text";
import { captionStartIds, clipWords } from "./captions";
import { MAX_WORD_CHARS } from "./tokens";
import { assertValidProject } from "./validate";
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

function withBreak(t: Token, flag: "force" | "forbid" | undefined, mark: { joined?: boolean; pin?: string } = {}): Token {
  const { break: _old, joined: _joined, pin: _pin, ...rest } = t;
  if (flag === undefined) return rest;
  return { ...rest, break: flag, ...(mark.joined && flag === "forbid" ? { joined: true as const } : {}), ...(mark.pin !== undefined ? { pin: mark.pin } : {}) };
}

interface Target {
  clip: Clip;
  index: number;
  token: Token;
  isFirst: boolean;
  /** Ids of the clip's visible words, in order. */
  ids: string[];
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
    ids: tokens.map((x) => x.id),
    starts: captionStartIds(p, tm, clip, opts),
    asIfNoOwnFlag: () => captionStartIds(p, tm, clip, opts, { tokenId, flag: null }),
  };
}

const startsOf = (p: Project, clipId: string, options?: CaptionOptions): Set<string> =>
  captionStartIds(p, createTimeMap(p), findClip(p, clipId), resolveOptions(options));

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));

const setToken = (p: Project, id: string, change: (t: Token) => Token): Project => {
  const at = tokenAt(p, id);
  return replaceTokens(p, [[at, change(p.tokens[at]!)]]);
};

/** Take away the pins an earlier split or join at `owner` put down. */
const unpin = (p: Project, owner: string): Project => ({ ...p, tokens: p.tokens.map((t) => (t.pin === owner ? withBreak(t, undefined) : t)) });

/**
 * Make the clip's captions start exactly at `want`. Changing one break can make the chunker move others, so those
 * are pinned where they were, one at a time; pins that turn out to do nothing are dropped again.
 */
function keepStarts(p: Project, clipId: string, ids: readonly string[], want: ReadonlySet<string>, changed: string, options?: CaptionOptions): Project {
  let out = p;
  for (let round = 0; round < ids.length; round++) {
    const starts = startsOf(out, clipId, options);
    const wrong = (id: string) => starts.has(id) !== want.has(id);
    // The other words first: pinning them usually settles the changed one as well.
    const off = ids.find((id) => id !== changed && wrong(id) && want.has(id)) ?? ids.find((id) => id !== changed && wrong(id)) ?? (wrong(changed) ? changed : undefined);
    if (off === undefined) break;
    const flag = want.has(off) ? "force" : "forbid";
    out = setToken(out, off, (t) => withBreak(t, flag, { joined: true, ...(off === changed ? {} : { pin: changed }) }));
  }
  const settled = startsOf(out, clipId, options);
  for (const id of ids) {
    if (out.tokens[tokenAt(out, id)]!.pin !== changed) continue;
    const without = setToken(out, id, (t) => withBreak(t, undefined));
    const starts = startsOf(without, clipId, options);
    if (starts.size === settled.size && [...starts].every((x) => settled.has(x))) out = without;
  }
  return out;
}

/**
 * Split the caption so that word `tokenId` starts a new one. Exactly one break is added: the others stay put.
 * - own 'forbid': clear it if the chunker would then break there on its own; otherwise (a stale forbid
 *   that no longer changes anything) set 'force' instead, so the split is visible.
 * - otherwise set 'force'.
 * Does nothing if the word already starts a caption or is the first word of its clip.
 */
export function splitCaption(p: Project, clipId: string, tokenId: string, options?: CaptionOptions): EditResult {
  const t = target(p, clipId, tokenId, options);
  if (t.isFirst) return noop(p, "first word of the clip already starts a caption");
  if (t.starts.has(tokenId)) return noop(p, "word already starts a caption");
  const free = unpin(p, tokenId);
  const bare = setToken(free, tokenId, (w) => withBreak(w, undefined));
  const flag = t.token.break === "forbid" && startsOf(bare, clipId, options).has(tokenId) ? undefined : "force";
  const split = setToken(free, tokenId, (w) => withBreak(w, flag));
  const out = keepStarts(split, clipId, t.ids, new Set([...t.starts, tokenId]), tokenId, options);
  return { project: { ...out, version: p.version + 1 }, changed: true };
}

/**
 * Join the caption that starts at word `tokenId` to the one before it, even past the template's limits.
 * Exactly that one break goes; the others stay put.
 * - own 'force': clear it; if the chunker would still break there, set 'forbid'.
 * - no own flag (an automatic break): set 'forbid'.
 * Does nothing if the word does not start a caption or is the first word of its clip.
 */
export function mergeCaption(p: Project, clipId: string, tokenId: string, options?: CaptionOptions): EditResult {
  const t = target(p, clipId, tokenId, options);
  if (t.isFirst) return noop(p, "captions never merge across a clip boundary");
  if (!t.starts.has(tokenId)) return noop(p, "word does not start a caption");

  // The two captions together must still be something an export accepts.
  let from = t.index - 1;
  while (from > 0 && !t.starts.has(t.ids[from]!)) from--;
  let to = t.index + 1;
  while (to < t.ids.length && !t.starts.has(t.ids[to]!)) to++;
  if (to - from > MAX_CAPTION_WORDS) return noop(p, "too many words for one caption");

  const free = unpin(p, tokenId);
  const bare = setToken(free, tokenId, (w) => withBreak(w, undefined));
  const clear = t.token.break === "force" && !startsOf(bare, clipId, options).has(tokenId);
  const merged = clear ? bare : setToken(free, tokenId, (w) => withBreak(w, "forbid", { joined: true }));
  const want = new Set(t.starts);
  want.delete(tokenId);
  const out = keepStarts(merged, clipId, t.ids, want, tokenId, options);
  return { project: { ...out, version: p.version + 1 }, changed: true };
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
  const t = cleanString(text).trim();
  if (t === "") throw new CoreError("bad_text", "word text is empty");
  if (/\s/u.test(t)) throw new CoreError("bad_text", "a word cannot contain spaces; edit one word at a time");
  if (/\p{Cc}/u.test(t)) throw new CoreError("bad_text", "a word cannot contain control characters");
  if ([...t].length > MAX_WORD_CHARS) throw new CoreError("bad_text", "that word is too long");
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

/** Hide words from the captions (they stay in the video), or show them again. */
export function setCaptionHidden(p: Project, tokenIds: readonly string[], hidden: boolean): EditResult {
  const changes: Array<[number, Token]> = [];
  for (const id of new Set(tokenIds)) {
    const at = tokenAt(p, id);
    const t = p.tokens[at]!;
    if (t.kind !== "word") throw new CoreError("not_a_word", `${id} is a gap`);
    if ((t.captionHidden === true) === hidden) continue;
    const { captionHidden: _old, ...rest } = t;
    changes.push([at, hidden ? { ...rest, captionHidden: true } : rest]);
  }
  return changes.length ? { project: replaceTokens(p, changes), changed: true } : noop(p, "nothing to change");
}

/**
 * A clip may keep some of the silence beside it (spanStart/spanEnd). After a word is put into that silence the
 * kept stretch must still end at or after its last word and before the next one, and start likewise.
 */
function fitSpans(tokens: readonly Token[], sequence: readonly Clip[]): Clip[] {
  const at = new Map(tokens.map((t, i) => [t.id, i]));
  return sequence.map((clip) => {
    if (clip.spanStart === undefined && clip.spanEnd === undefined) return clip;
    const a = at.get(clip.firstTokenId)!;
    const b = at.get(clip.lastTokenId)!;
    const first = tokens[a]!;
    const last = tokens[b]!;
    const prev = tokens[a - 1]?.assetId === clip.assetId ? tokens[a - 1]!.end : 0;
    const next = tokens[b + 1]?.assetId === clip.assetId ? tokens[b + 1]!.start : Infinity;
    const out = { ...clip };
    if (out.spanStart !== undefined) {
      if (out.spanStart > first.start) delete out.spanStart;
      else if (out.spanStart < prev) out.spanStart = prev;
    }
    if (out.spanEnd !== undefined) {
      if (out.spanEnd < last.end) delete out.spanEnd;
      else if (out.spanEnd > next) out.spanEnd = next;
    }
    return out;
  });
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
  const next = { ...p, tokens, sequence: fitSpans(tokens, sequence), version: p.version + 1 };
  assertValidProject(next);
  return { project: next, changed: true };
}

/** A free id for a word added by hand to this asset. */
export function newWordId(p: Project, assetId: string): string {
  const used = new Set(p.tokens.map((t) => t.id));
  let n = 0;
  while (used.has(`${assetId}-h${n}`)) n++;
  return `${assetId}-h${n}`;
}
