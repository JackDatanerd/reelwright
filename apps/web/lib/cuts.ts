// Session 9: cutting and restoring words from the script. Pure helpers over core's removeTokens / restoreTokens,
// so the rules are tested without a browser. A cut is the words you picked and the pauses between them.
import { removeTokens, restorePause, restoreTokens, silenceWordless, type Project, type ScriptItem } from "@reelwright/core";

/** The items from one key to another (either order), inclusive, when both are in the same clip. */
export function rangeOf(items: readonly ScriptItem[], a: string, b: string): ScriptItem[] | null {
  const i = items.findIndex((x) => x.key === a);
  const j = items.findIndex((x) => x.key === b);
  if (i < 0 || j < 0) return null;
  const from = Math.min(i, j);
  const to = Math.max(i, j);
  const run = items.slice(from, to + 1);
  return run.every((x) => x.clipId === run[0]!.clipId) ? run : null;
}

/** Cut a range. null when nothing would change (every word in it is already cut). */
export function cutRange(p: Project, run: readonly ScriptItem[]): Project | null {
  if (run.length === 0 || !run.some((x) => x.kind === "word" && !x.removed)) return null;
  const clipId = run[0]!.clipId;
  return silenceWordless(p, removeTokens(p, clipId, run.map((x) => x.tokenId)), clipId);
}

/** The whole cut that a cut word belongs to: the unbroken run of cut tokens around it, in its clip. */
export function cutRunAround(items: readonly ScriptItem[], key: string): ScriptItem[] {
  const at = items.findIndex((x) => x.key === key);
  if (at < 0 || !items[at]!.removed) return [];
  const clip = items[at]!.clipId;
  let a = at;
  let b = at;
  while (a > 0 && items[a - 1]!.clipId === clip && items[a - 1]!.removed) a--;
  while (b + 1 < items.length && items[b + 1]!.clipId === clip && items[b + 1]!.removed) b++;
  return items.slice(a, b + 1);
}

/** One click brings a whole cut back. null when the key is not a cut word. */
export function restoreCutAt(p: Project, items: readonly ScriptItem[], key: string): { project: Project; words: number } | null {
  const run = cutRunAround(items, key);
  if (run.length === 0) return null;
  return { project: restoreTokens(p, run[0]!.clipId, run.map((x) => x.tokenId)), words: run.filter((x) => x.kind === "word").length };
}

export const hasRemovals = (p: Project): boolean => p.sequence.some((c) => c.removed.length > 0 || (c.tightened?.length ?? 0) > 0);

/** Bring back every cut and every shortened pause in every clip. null when there are none. */
export function restoreAllCuts(p: Project): Project | null {
  if (!hasRemovals(p)) return null;
  return p.sequence.reduce((acc, c) => {
    const restored = c.removed.length ? restoreTokens(acc, c.id, c.removed) : acc;
    return (c.tightened ?? []).reduce((q, id) => restorePause(q, c.id, id), restored);
  }, p);
}

export const cutWordCount = (items: readonly ScriptItem[]): number => items.filter((x) => x.kind === "word" && x.removed).length;
