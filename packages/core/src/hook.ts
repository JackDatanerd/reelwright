import { takenClipIds } from "./clips";
import { playedMs, restorePause, tightenPauses } from "./cleanup";
import { CoreError } from "./errors";
import { hasNumber, isSentenceEnd, normWord, sentenceEndsWithin } from "./lexicon";
import { TIGHT_PAUSE_MS, giveRoom } from "./quiet";
import { CUT_PADDING_MS, createTimeMap, type TimeMap } from "./timemap";
import { TIMELINE_MESSAGE, reorderClip, splitClip, type TimelineNote } from "./timeline";
import type { Clip, Project, Token } from "./types";

// Session 15: hook suggestions. A hook is the opening line. The suggestion is a RULE over the person's own words, not a model and
// not a prediction: it looks for a sentence that asks a question, holds a number, or uses a strong word, and offers to move that
// sentence to the start. Nothing is scored or ranked by a number shown to the person; the card says it is a rule and says why.
// Accepting is a plain sequence of existing timeline operations (two splits and a reorder), so one undo step takes it back.

export type HookKind = "question" | "number" | "claim";

export interface HookCandidate {
  /** Stable for one first word, however the clips around it are split, so a rejection is remembered while the person edits. */
  id: string;
  clipId: string;
  firstTokenId: string;
  lastTokenId: string;
  /** The words as spoken, cuts left out. */
  text: string;
  kind: HookKind;
  /** The reason, in words. */
  why: string;
  /** Source time of the first word, and how long the sentence plays. */
  srcMs: number;
  durationMs: number;
}

/** Strong words that often open a hook in English. Swahili is empty on purpose: SPEC 6 says real recordings only. */
export const HOOK_WORDS: ReadonlySet<string> = new Set([
  "never", "stop", "nobody", "everyone", "always", "mistake", "mistakes", "secret", "truth", "wrong", "worst", "biggest", "best", "only",
  "why", "how", "nothing", "everything", "dont", "doesnt", "wont", "cant",
]);
export const HOOK_LIMITS = { minWords: 3, maxWords: 18, maxMs: 7000 } as const;

/** The same words of the transcript, whichever copy of the line they are in. */
export const sameWords = (a: Sentence, b: Sentence): boolean => a.words[0]!.id === b.words[0]!.id && a.words[a.words.length - 1]!.id === b.words[b.words.length - 1]!.id;

const KIND_RANK: Record<HookKind, number> = { question: 0, number: 1, claim: 2 };

export interface Sentence {
  clip: Clip;
  words: Token[];
  /** False when it is only part of a sentence: a split cuts through it, or the rest was moved away, trimmed off or deleted. */
  whole: boolean;
  /** Its words carry on in the next sentence of the list, which is in the next clip. */
  runsOn?: true;
}

/** The same rule captions use, so "Dr." and "..." do not end one. "I." does: here it is far more often "So am I." than an initial. */
export const endsSentence = (text: string, next?: string): boolean => isSentenceEnd(text, next) || /^I\.["'”’)\]]*$/.test(text);

/** A word as the word lists spell it: no apostrophes, so "don't" and "here's" are found. */
export const wordKey = (text: string): string => normWord(text).replace(/'/g, "");

export function sentencesOf(p: Project): Sentence[] {
  const index = new Map(p.tokens.map((t, i) => [t.id, i]));
  const out: Array<Sentence & { closed: boolean }> = [];
  const said = p.tokens.filter((t) => t.kind === "word");
  const saidAt = new Map(said.map((t, i) => [t.id, i]));
  for (const clip of p.sequence) {
    const cut = new Set(clip.removed);
    const words = p.tokens.slice(index.get(clip.firstTokenId), index.get(clip.lastTokenId)! + 1).filter((t) => t.kind === "word" && !cut.has(t.id));
    let cur: Token[] = [];
    words.forEach((t, i) => {
      cur.push(t);
      // The cut words after this one, up to the next that is heard (or the end of the line).
      const gone: string[] = [];
      let j = saidAt.get(t.id)! + 1;
      while (said[j] && cut.has(said[j]!.id)) gone.push(said[j++]!.text ?? "");
      const next = words[i + 1] ?? (said[j]?.assetId === t.assetId ? said[j] : undefined);
      const closed = endsSentence(t.text ?? "", words[i + 1]?.text) || sentenceEndsWithin(gone, next?.text);
      if (closed || i === words.length - 1) { out.push({ clip, words: cur, whole: true, closed }); cur = []; }
    });
  }
  // A sentence that runs on into the next clip, with no word of the video between, is two halves of one.
  for (let i = 0; i + 1 < out.length; i++) {
    const x = out[i]!, y = out[i + 1]!;
    if (x.closed || x.clip === y.clip || x.clip.assetId !== y.clip.assetId) continue;
    const from = index.get(x.words[x.words.length - 1]!.id)!;
    const to = index.get(y.words[0]!.id)!;
    const cut = new Set([...x.clip.removed, ...y.clip.removed]);
    const between = p.tokens.slice(from + 1, Math.max(from + 1, to)).filter((t) => t.kind === "word");
    if (to > from && between.every((t) => cut.has(t.id)) && !sentenceEndsWithin(between.map((t) => t.text ?? ""), y.words[0]!.text)) { x.whole = y.whole = false; x.runsOn = true; }
  }
  // The other half need not be next to it, or anywhere. So read the transcript on both sides: only words that were CUT may be
  // missing before the sentence's end or after its start.
  const cutSomewhere = new Set(p.sequence.flatMap((c) => c.removed));
  const played = new Set(p.sequence.flatMap((c) => {
    const cut = new Set(c.removed);
    return p.tokens.slice(index.get(c.firstTokenId), index.get(c.lastTokenId)! + 1).filter((t) => !cut.has(t.id)).map((t) => t.id);
  }));
  const ends = (i: number) => endsSentence(said[i]!.text ?? "", said[i + 1]?.text);
  for (const s of out) {
    const cut = new Set(s.clip.removed);
    const gone = (t: Token) => cut.has(t.id) || (cutSomewhere.has(t.id) && !played.has(t.id));
    const inVideo = (i: number) => said[i]?.assetId === s.clip.assetId;
    for (let i = saidAt.get(s.words[0]!.id)! - 1; inVideo(i) && !ends(i); i--) {
      if (!gone(said[i]!)) { s.whole = false; break; }
    }
    if (s.closed) continue;
    for (let i = saidAt.get(s.words[s.words.length - 1]!.id)! + 1; inVideo(i); i++) {
      if (!gone(said[i]!)) { s.whole = false; break; }
      if (ends(i)) break;
    }
  }
  return out.map(({ closed: _c, ...s }) => s);
}

/** How long a sentence plays: cuts, shortened pauses and speed counted. */
export const sentenceMs = (tm: TimeMap, s: Sentence): number => playedMs(tm, s.clip.id, s.words[0]!.start, s.words[s.words.length - 1]!.end);

function classify(words: Token[]): { kind: HookKind; why: string } | null {
  const text = words.map((w) => w.text ?? "").join(" ");
  if (/\?["'”’)\]]*$/.test(text)) return { kind: "question", why: "It asks a question." };
  const num = words.find((w) => hasNumber(w.text ?? ""));
  if (num) return { kind: "number", why: `It has a number (“${(num.text ?? "").replace(/^[^\p{L}\p{N}$€£-]+|[^\p{L}\p{N}%]+$/gu, "")}”).` };
  const strong = words.find((w) => HOOK_WORDS.has(wordKey(w.text ?? "")));
  if (strong) return { kind: "claim", why: `It uses a strong word (“${normWord(strong.text ?? "")}”).` };
  return null;
}

function freeId(p: Project, base: string): string {
  const used = takenClipIds(p);
  for (let n = 1; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

export interface HookResult {
  project: Project; changed: boolean; note?: TimelineNote | "already_first" | "unknown_line"; hookClipId?: string;
  /** A silence with no word left beside it moved with the line, and was shortened. */
  shortened?: boolean;
}

export const HOOK_MESSAGE: Record<NonNullable<HookResult["note"]>, string> = {
  ...TIMELINE_MESSAGE,
  already_first: "That line is already the opening.",
  unknown_line: "That line is no longer in the project.",
  between_cuts: "This line sits next to a cut, so it cannot be moved cleanly. Bring the cut back first.",
  timing_would_change: "Moving this line would change how a cut fades, so it was not done.",
  too_many_keys: "This clip has as many framing keys as it can hold. Remove some first.",
  broll_full: "Using this line would make more pieces of B-roll than a project can hold. Remove one first.",
};

/**
 * Move one sentence to the start of the video. It is cut out of its clip with two splits (none when it already starts or ends the
 * clip) and the piece becomes the first clip. Every word keeps its time; only the order changes. Returns the SAME project and a
 * reason when it cannot be done.
 */
export function acceptHook(p: Project, c: Pick<HookCandidate, "clipId" | "firstTokenId" | "lastTokenId">): HookResult {
  const clip = p.sequence.find((x) => x.id === c.clipId);
  if (clip && p.sequence[0] === clip && !heardBefore(p, clip, c.firstTokenId)) return { project: p, changed: false, note: "already_first" };
  return moveLineToStart(p, c);
}

/** A word that stays, or a held silent shot: something a piece of a clip can be made of. */
const stays = (cut: ReadonlySet<string>) => (t: Token): boolean => !cut.has(t.id) && (t.kind === "word" || t.hold === true);

/** Whether anything of this clip is heard before the token. */
export function heardBefore(p: Project, clip: Clip, tokenId: string): boolean {
  const a = p.tokens.findIndex((t) => t.id === clip.firstTokenId);
  const f = p.tokens.findIndex((t) => t.id === tokenId);
  return f > a && p.tokens.slice(a, f).some(stays(new Set(clip.removed)));
}

/**
 * The same move, for a line that may already start the video: it is then only split off, so that effects can be put on
 * it alone. `hookClipId` is the clip that holds exactly this line.
 */
export function moveLineToStart(p: Project, c: Pick<HookCandidate, "clipId" | "firstTokenId" | "lastTokenId">): HookResult {
  const clip = p.sequence.find((x) => x.id === c.clipId);
  if (!clip) return { project: p, changed: false, note: "unknown_line" };
  const a = p.tokens.findIndex((t) => t.id === clip.firstTokenId);
  const b = p.tokens.findIndex((t) => t.id === clip.lastTokenId);
  const f = p.tokens.findIndex((t) => t.id === c.firstTokenId);
  const l = p.tokens.findIndex((t) => t.id === c.lastTokenId);
  if (f < a || l > b || f < 0 || l < f) return { project: p, changed: false, note: "unknown_line" };

  // A side of the clip with nothing to hear (silence, cut words) is not split off: on its own it could never be shortened,
  // and it would play in full. It stays part of the line.
  const clipCut = new Set(clip.removed);
  const heard = stays(clipCut);
  const splitStart = p.tokens.slice(a, f).some(heard);
  const splitEnd = p.tokens.slice(l + 1, b + 1).some(heard);

  // A pause that clean-up shortened cannot be split exactly (its two halves play on either side of the cut). So the pauses at the
  // two edges of the line get their full length back for the split, and are shortened again at the new clip edges afterwards.
  const tight = new Set(clip.tightened ?? []);
  let cur = p;
  // Only where there will be a split: restoring a pause and shortening it again is not an edit.
  for (const edge of [splitStart ? p.tokens[f - 1] : undefined, splitEnd ? p.tokens[l + 1] : undefined]) {
    if (edge && edge.kind === "gap" && tight.has(edge.id)) cur = restorePause(cur, clip.id, edge.id);
  }
  let hookId = clip.id;
  // Built from the line's first name, not its last: "-hook-1-hook-1-…" would outgrow the longest id a document takes.
  const stem = `${clip.id.replace(/(-hook-\d+)+$/, "").slice(0, 80)}-hook`;
  if (splitStart) {
    hookId = freeId(cur, stem);
    const r = splitClip(cur, clip.id, c.firstTokenId, hookId);
    if (!r.changed) return { project: p, changed: false, note: r.note ?? "no_change" };
    cur = r.project;
  }
  const after = p.tokens[l + 1];
  if (splitEnd && after) {
    const r = splitClip(cur, hookId, after.id, freeId(cur, stem));
    if (!r.changed) return { project: p, changed: false, note: r.note ?? "no_change" };
    cur = r.project;
  }
  const at = cur.sequence.findIndex((x) => x.id === hookId);
  if (at > 0) {
    const r = reorderClip(cur, hookId, 0);
    if (!r.changed) return { project: p, changed: false, note: r.note ?? "no_change" };
    cur = r.project;
  }
  if (tight.size) {
    const before = new Set(p.sequence.map((x) => x.id));
    const pieces = new Set([clip.id, hookId, ...cur.sequence.map((x) => x.id).filter((id) => !before.has(id))]);
    for (const piece of cur.sequence.filter((x) => pieces.has(x.id))) {
      const a2 = cur.tokens.findIndex((t) => t.id === piece.firstTokenId);
      const b2 = cur.tokens.findIndex((t) => t.id === piece.lastTokenId);
      const have = new Set(piece.tightened ?? []);
      const missing = cur.tokens.slice(a2, b2 + 1).filter((t) => t.kind === "gap" && tight.has(t.id) && !have.has(t.id)).map((t) => t.id);
      if (missing.length) cur = tightenPauses(cur, piece.id, missing);
    }
  }
  // Silence that stayed with the line now sits in the middle of the video, or in front of it: shorten it like any pause.
  let shortened = false;
  if (p.sequence[0] !== clip || splitStart) {
    const silent = [...(splitStart ? [] : p.tokens.slice(a, f)), ...(splitEnd ? [] : p.tokens.slice(l + 1, b + 1))]
      .filter((t) => t.kind === "gap" && !clipCut.has(t.id) && t.hold !== true && !tight.has(t.id) && t.end - t.start > TIGHT_PAUSE_MS)
      .map((t) => t.id);
    if (silent.length) { cur = tightenPauses(cur, hookId, silent); shortened = true; }
  }
  // The line's own edges: the silence beside it went to the pieces it was split from.
  if (cur !== p) {
    // Where a shortened pause was divided, its half comes back; elsewhere, the usual padding of a cut.
    const room = (i: number) => (tight.has(p.tokens[i]?.id ?? "") ? TIGHT_PAUSE_MS / 2 : CUT_PADDING_MS);
    const sequence = cur.sequence.map((x) => (x.id !== hookId ? x : giveRoom(cur.tokens, giveRoom(cur.tokens, x, "start", room(f - 1)), "end", room(l + 1))));
    if (sequence.some((x, i) => x !== cur.sequence[i])) cur = { ...cur, sequence };
  }
  if (cur === p) return { project: p, changed: false, note: "no_change", hookClipId: hookId };
  return { project: cur, changed: true, hookClipId: hookId, ...(shortened ? { shortened: true } : {}) };
}

/**
 * Up to `limit` opening lines to offer, best kind first (a question, then a number, then a strong word), then in script order.
 * `skip` holds the ids the person already rejected. A line is offered only if accepting it would work.
 */
export function suggestHooks(p: Project, skip: ReadonlySet<string> = new Set(), limit = 3): HookCandidate[] {
  if (p.sequence.length === 0) return [];
  const timeMap = (() => { try { return createTimeMap(p); } catch { return null; } })();
  if (!timeMap) return [];
  const sentences = sentencesOf(p);
  const first = sentences[0];
  const seen = new Set<string>(); // a reused line is the same words: offer it once
  const found: Array<HookCandidate & { order: number }> = [];
  sentences.forEach((s, order) => {
    if (!s.whole || sameWords(s, first!)) return; // the opening is already the opening, and half a sentence is not a line
    const n = s.words.length;
    if (n < HOOK_LIMITS.minWords || n > HOOK_LIMITS.maxWords) return;
    const startMs = s.words[0]!.start;
    const durationMs = sentenceMs(timeMap, s);
    if (durationMs > HOOK_LIMITS.maxMs) return;
    const why = classify(s.words);
    if (!why) return;
    const id = `hook:${s.words[0]!.id}`;
    if (skip.has(id) || seen.has(id)) return;
    seen.add(id);
    found.push({
      id, clipId: s.clip.id, firstTokenId: s.words[0]!.id, lastTokenId: s.words[n - 1]!.id, text: s.words.map((w) => w.text ?? "").join(" "),
      kind: why.kind, why: why.why, srcMs: startMs, durationMs, order,
    });
  });
  found.sort((x, y) => KIND_RANK[x.kind] - KIND_RANK[y.kind] || x.order - y.order);
  const out: HookCandidate[] = [];
  for (const { order: _o, ...cand } of found) {
    if (out.length >= limit) break;
    let ok = false;
    try { ok = acceptHook(p, cand).changed; } catch (e) { if (!(e instanceof CoreError)) throw e; }
    if (ok) out.push(cand);
  }
  return out;
}
