// Session 20 (SPEC 13.7): words marked for emphasis. A mark is styling only: it never changes a word, a time or a
// break. Suggestions come from a RULE (numbers, names, repeated words), each with its reason, and are only suggestions.
import { isFiller } from "./cleanup";
import { endsSentence } from "./hook";
import { hasNumber, normWord } from "./lexicon";
import type { Project } from "./types";

/** Mark or unmark words. Same project back when nothing changes. */
export function setEmphasis(p: Project, tokenIds: readonly string[], on: boolean): Project {
  const ids = new Set(tokenIds);
  let changed = false;
  const tokens = p.tokens.map((t) => {
    if (!ids.has(t.id) || t.kind !== "word" || (t.emphasis === true) === on) return t;
    changed = true;
    const { emphasis: _old, ...rest } = t;
    return on ? { ...rest, emphasis: true } : rest;
  });
  return changed ? { ...p, tokens, version: p.version + 1 } : p;
}

export interface EmphasisSuggestion { tokenId: string; text: string; reason: "number" | "name" | "repeated" }

/** Words too common to be worth highlighting because they come back. English and Swahili. */
const COMMON = new Set("that this with have your just they them then than what when where which there here about from will would could should because really going know like want need make made more some very also into over only even much many been being were does doing done their theirs these those here your yours were such other another every each while after before should something anything everything nothing thing things because actually basically literally okay yeah right gonna wanna gotta hapa sana kwamba lakini hiyo hizo yangu yako sasa kama kwa".split(" "));
/** "that's", "don't", "you're": grammar, not a keyword. A name's "'s" is not matched. */
const CONTRACTION = /(n't|'(re|ve|ll|d|m)|^(it|that|there|here|what|he|she|let|who|where|how)'s)$/;
/** Capitalised for their grammar, not because they are names. */
const TITLES = new Set("mr mrs ms dr prof sr jr st".split(" "));
/** The first word of quoted speech ("Stop, or "Stop!") has its capital for that reason. A quoted name closes its quote. */
const startsQuote = (text: string): boolean =>
  /^["'\u201c\u2018\u00ab\u201e\u300c\u300e]/u.test(text) && (!/.["'\u201d\u2019\u201c\u00bb\u300d\u300f][.,;:!?]*$/u.test(text) || /[.!?]["'\u201d\u2019\u00bb]+[,;:]?$/u.test(text));
/** A word this often said (and not a common one) counts as repeated. */
export const REPEAT_AT = 3;

export function suggestEmphasis(p: Project): EmphasisSuggestion[] {
  const used = new Set<string>();
  const cut = p.sequence.map((c) => new Set(c.removed));
  p.sequence.forEach((c, i) => {
    const a = p.tokens.findIndex((t) => t.id === c.firstTokenId);
    const b = p.tokens.findIndex((t) => t.id === c.lastTokenId);
    for (const t of p.tokens.slice(a, b + 1)) if (t.kind === "word" && !cut[i]!.has(t.id)) used.add(t.id);
  });
  // A word hidden from the captions is never drawn, and a filler is not a keyword however often it is said.
  const words = p.tokens.filter((t) => used.has(t.id) && !t.captionHidden && !isFiller(t.text ?? ""));
  const count = new Map<string, number>();
  for (const t of words) { const w = normWord(t.text ?? ""); count.set(w, (count.get(w) ?? 0) + 1); }
  // Where a sentence starts is read from everything that was SAID: cutting its last word does not join two sentences.
  const starts = new Set<string>();
  let open = true;
  let asset = "";
  const said = p.tokens.filter((t) => t.kind === "word");
  said.forEach((t, i) => {
    if (open || t.assetId !== asset) starts.add(t.id);
    asset = t.assetId;
    // After "..." a capital says nothing about a name, so it counts as a start here.
    open = endsSentence(t.text ?? "", said[i + 1]?.text) || /(\.\.\.|\u2026)["'\u201d\u2019)\]]*$/u.test(t.text ?? "");
    // A cut word at a start hands it to the next word that is heard.
    if (starts.has(t.id) && !used.has(t.id) && !open && said[i + 1]) starts.add(said[i + 1]!.id);
  });
  const out: EmphasisSuggestion[] = [];
  for (const t of words) {
    if (t.emphasis) continue;
    const text = t.text ?? "";
    const w = normWord(text);
    const reason = hasNumber(text) ? "number"
      : !starts.has(t.id) && !startsQuote(text) && /^[^\p{L}]*\p{Lu}\p{Ll}/u.test(text) && !/^I(['’]|$)/.test(text) && !TITLES.has(w) ? "name"
        : w.length >= 4 && !COMMON.has(w) && !CONTRACTION.test(w) && count.get(w)! >= REPEAT_AT ? "repeated" : null;
    if (reason) out.push({ tokenId: t.id, text, reason });
  }
  return out;
}
