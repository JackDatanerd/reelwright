import { restorePause, tightenPauses } from "./cleanup";
import { CoreError } from "./errors";
import { normWord } from "./lexicon";
import { createTimeMap } from "./timemap";
import { reorderClip, splitClip, type TimelineNote } from "./timeline";
import type { Clip, Project, Token } from "./types";

// Session 15: hook suggestions. A hook is the opening line. The suggestion is a RULE over the person's own words, not a model and
// not a prediction: it looks for a sentence that asks a question, holds a number, or uses a strong word, and offers to move that
// sentence to the start. Nothing is scored or ranked by a number shown to the person; the card says it is a rule and says why.
// Accepting is a plain sequence of existing timeline operations (two splits and a reorder), so one undo step takes it back.

export type HookKind = "question" | "number" | "claim";

export interface HookCandidate {
  /** Stable for one clip and one first word, so a rejection can be remembered while the person edits. */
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

const ENDS_SENTENCE = /[.?!…]["'”’)\]]*$/;
const KIND_RANK: Record<HookKind, number> = { question: 0, number: 1, claim: 2 };

export interface Sentence { clip: Clip; words: Token[] }

export function sentencesOf(p: Project): Sentence[] {
  const out: Sentence[] = [];
  for (const clip of p.sequence) {
    const a = p.tokens.findIndex((t) => t.id === clip.firstTokenId);
    const b = p.tokens.findIndex((t) => t.id === clip.lastTokenId);
    const cut = new Set(clip.removed);
    let cur: Token[] = [];
    for (const t of p.tokens.slice(a, b + 1)) {
      if (t.kind !== "word" || cut.has(t.id)) continue;
      cur.push(t);
      if (ENDS_SENTENCE.test(t.text ?? "")) { out.push({ clip, words: cur }); cur = []; }
    }
    if (cur.length) out.push({ clip, words: cur });
  }
  return out;
}

function classify(words: Token[]): { kind: HookKind; why: string } | null {
  const text = words.map((w) => w.text ?? "").join(" ");
  if (/\?["'”’)\]]*$/.test(text)) return { kind: "question", why: "It asks a question." };
  const num = words.find((w) => /\d/.test(w.text ?? ""));
  if (num) return { kind: "number", why: `It has a number (“${(num.text ?? "").replace(/[^\p{L}\p{N}%$.,-]/gu, "")}”).` };
  const strong = words.find((w) => HOOK_WORDS.has(normWord(w.text ?? "")));
  if (strong) return { kind: "claim", why: `It uses a strong word (“${normWord(strong.text ?? "")}”).` };
  return null;
}

function freeId(p: Project, base: string): string {
  const used = new Set(p.sequence.map((c) => c.id));
  for (let n = 1; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

export interface HookResult { project: Project; changed: boolean; note?: TimelineNote | "already_first" | "unknown_line"; hookClipId?: string }

export const HOOK_MESSAGE: Record<NonNullable<HookResult["note"]>, string> = {
  already_first: "That line is already the opening.",
  unknown_line: "That line is no longer in the project.",
  unknown_clip: "That clip is not in the timeline.",
  unknown_token: "That place is not in the transcript.",
  clip_start: "The clip already starts here.",
  other_asset: "A clip can only use one video.",
  crosses_edge: "The start of a clip cannot pass its end.",
  bad_speed: "Speed can be set from 0.5x to 2x.",
  too_many_clips: "This project has as many lines as it can hold.",
  too_many_keys: "This clip has as many framing keys as it can hold. Remove some first.",
  no_change: "Nothing to change.",
  between_cuts: "This line sits next to a cut, so it cannot be moved cleanly. Bring the cut back first.",
  timing_would_change: "Moving this line would change how a cut fades, so it was not done.",
  id_in_use: "That clip id is already used.",
  broll_full: "Using this line would make more pieces of B-roll than a project can hold. Remove one first.",
};

/**
 * Move one sentence to the start of the video. It is cut out of its clip with two splits (none when it already starts or ends the
 * clip) and the piece becomes the first clip. Every word keeps its time; only the order changes. Returns the SAME project and a
 * reason when it cannot be done.
 */
export function acceptHook(p: Project, c: Pick<HookCandidate, "clipId" | "firstTokenId" | "lastTokenId">): HookResult {
  const clip = p.sequence.find((x) => x.id === c.clipId);
  if (clip && p.sequence[0] === clip && c.firstTokenId === clip.firstTokenId) return { project: p, changed: false, note: "already_first" };
  return moveLineToStart(p, c);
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

  // A pause that clean-up shortened cannot be split exactly (its two halves play on either side of the cut). So the pauses at the
  // two edges of the line get their full length back for the split, and are shortened again at the new clip edges afterwards.
  const tight = new Set(clip.tightened ?? []);
  let cur = p;
  for (const edge of [f > a ? p.tokens[f - 1] : undefined, l < b ? p.tokens[l + 1] : undefined]) {
    if (edge && edge.kind === "gap" && tight.has(edge.id)) cur = restorePause(cur, clip.id, edge.id);
  }
  let hookId = clip.id;
  // Built from the line's first name, not its last: "-hook-1-hook-1-…" would outgrow the longest id a document takes.
  const stem = `${clip.id.replace(/(-hook-\d+)+$/, "").slice(0, 80)}-hook`;
  if (f > a) {
    hookId = freeId(cur, stem);
    const r = splitClip(cur, clip.id, c.firstTokenId, hookId);
    if (!r.changed) return { project: p, changed: false, note: r.note ?? "no_change" };
    cur = r.project;
  }
  const after = p.tokens[l + 1];
  if (l < b && after) {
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
  if (cur === p) return { project: p, changed: false, note: "no_change", hookClipId: hookId };
  return { project: cur, changed: true, hookClipId: hookId };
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
  const found: Array<HookCandidate & { order: number }> = [];
  sentences.forEach((s, order) => {
    if (s === first) return; // the opening sentence is already the opening
    const n = s.words.length;
    if (n < HOOK_LIMITS.minWords || n > HOOK_LIMITS.maxWords) return;
    const startMs = s.words[0]!.start;
    const durationMs = s.words[n - 1]!.end - startMs;
    if (durationMs > HOOK_LIMITS.maxMs) return;
    const why = classify(s.words);
    if (!why) return;
    const id = `hook:${s.clip.id}:${s.words[0]!.id}`;
    if (skip.has(id)) return;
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
