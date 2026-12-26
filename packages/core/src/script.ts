import { CoreError } from "./errors";
import { editWordText, type EditResult } from "./caption-edit";
import type { Project } from "./types";

// Session 5: the view model behind the script panel. Pure, so it is tested without a browser.

export interface ScriptItem {
  /** Unique within one list: clip id + token id (a reused line appears once per clip). */
  key: string;
  kind: "word" | "gap";
  tokenId: string;
  clipId: string;
  assetId: string;
  text: string;
  /** Source time of the token, integer ms. Clicking a word seeks the clip's asset here. */
  start: number;
  end: number;
  removed: boolean;
  /** A held pause (Session 10). */
  held: boolean;
  estimated: boolean;
  /** Kept in the video but not shown in captions. */
  hidden: boolean;
  /** Provider confidence below 0.5, worth a look. Undefined when none was given. */
  lowConfidence: boolean;
}

export const LOW_CONFIDENCE = 0.5;

/** Every token of every clip, in sequence order. */
export function scriptItems(p: Project): ScriptItem[] {
  const index = new Map<string, number>();
  p.tokens.forEach((t, i) => index.set(t.id, i));
  const out: ScriptItem[] = [];
  for (const clip of p.sequence) {
    const a = index.get(clip.firstTokenId);
    const b = index.get(clip.lastTokenId);
    if (a === undefined || b === undefined || a > b) continue; // validateProject reports these; the view just skips them
    const cut = new Set(clip.removed);
    for (let i = a; i <= b; i++) {
      const t = p.tokens[i]!;
      out.push({
        key: `${clip.id}:${t.id}`,
        kind: t.kind,
        tokenId: t.id,
        clipId: clip.id,
        assetId: t.assetId,
        text: t.text ?? "",
        start: t.start,
        end: t.end,
        removed: cut.has(t.id),
        held: t.kind === "gap" && t.hold === true,
        estimated: t.estimated === true,
        hidden: t.captionHidden === true,
        lowConfidence: t.conf !== undefined && t.conf < LOW_CONFIDENCE,
      });
    }
  }
  return out;
}

/** Words and gaps of each asset (or of each clip, see `buildSourceIndex`) sorted by source start, for finding the word under the playhead. */
export interface SourceIndex {
  words: Map<string, ScriptItem[]>;
  gaps: Map<string, ScriptItem[]>;
}

/**
 * Group by asset (Session 5, one video) or by clip (Session 6: a reused line is two clips over the same words,
 * and the playhead knows which clip it is in, so the right copy lights up).
 */
export function buildSourceIndex(items: readonly ScriptItem[], by: "assetId" | "clipId" = "assetId"): SourceIndex {
  const words = new Map<string, ScriptItem[]>();
  const gaps = new Map<string, ScriptItem[]>();
  for (const it of items) {
    const m = it.kind === "word" ? words : gaps;
    const k = it[by];
    const list = m.get(k);
    if (list) list.push(it);
    else m.set(k, [it]);
  }
  for (const m of [words, gaps]) for (const list of m.values()) list.sort((x, y) => x.start - y.start || x.end - y.end);
  return { words, gaps };
}

/** Index of the last item whose start is at or before `ms`, or -1. */
function lastStartingAtOrBefore(list: readonly ScriptItem[], ms: number): number {
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.start <= ms) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/**
 * The word to highlight at a source time: the last word that started at or before it. Short silences
 * (under the gap threshold, so not tokens) keep the previous word lit instead of flickering. Inside a
 * gap token, or before the first word, nothing is lit. A reused line has two items for the same
 * word; the first in sequence order wins until the timeline exists (Session 12).
 */
export function wordAtSource(ix: SourceIndex, group: string, ms: number): ScriptItem | null {
  const words = ix.words.get(group);
  if (!words) return null;
  const wi = lastStartingAtOrBefore(words, ms);
  if (wi < 0) return null;
  // Padding around a cut is still heard: keep the last surviving word lit, never a crossed-out one.
  let back = wi;
  while (back >= 0 && words[back]!.removed) back--;
  if (back < 0) return null;
  const w = words[back]!;
  const gaps = ix.gaps.get(group);
  if (gaps) {
    const gi = lastStartingAtOrBefore(gaps, ms);
    if (gi >= 0) {
      const g = gaps[gi]!;
      if (ms < g.end && g.start >= w.end) return null;
    }
  }
  return w;
}

/** Previous or next word in script order (skips gaps). Returns null at the ends. */
export function neighbourWord(items: readonly ScriptItem[], key: string, dir: 1 | -1): ScriptItem | null {
  let i = items.findIndex((it) => it.key === key);
  if (i < 0) return null;
  for (i += dir; i >= 0 && i < items.length; i += dir) if (items[i]!.kind === "word") return items[i]!;
  return null;
}

export type WordEditError = "empty" | "spaces" | "too_long" | "unknown_word" | "not_a_word";

export interface WordEditResult extends EditResult {
  error?: WordEditError;
}

const wordTextError = (text: string): WordEditError =>
  text.trim() === "" ? "empty" : /\s/u.test(text.trim()) ? "spaces" : "too_long";

/** Typo fix for the script panel: never throws, says why when it refuses. */
export function tryEditWord(p: Project, tokenId: string, text: string): WordEditResult {
  try {
    return editWordText(p, tokenId, text);
  } catch (e) {
    if (!(e instanceof CoreError)) throw e;
    const error: WordEditError = e.code === "bad_text" ? wordTextError(text) : e.code === "not_a_word" ? "not_a_word" : "unknown_word";
    return { project: p, changed: false, reason: e.message, error };
  }
}

export const WORD_EDIT_MESSAGE: Record<WordEditError, string> = {
  empty: "A word can't be empty. To remove it, cut it or hide it from captions.",
  spaces: "A word can't contain spaces. Fix one word at a time.",
  too_long: "That word is too long.",
  unknown_word: "That word no longer exists.",
  not_a_word: "Pauses can't be edited.",
};
