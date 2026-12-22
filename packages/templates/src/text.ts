import type { CaseMode, PunctuationMode } from "./schema";

// How words are SHOWN. These never touch the transcript: the project keeps the words as transcribed (SPEC 7).
// A word that ends up empty (it was only punctuation) is simply not shown.

/** Upper, lower, or "title": the first letter of the word in capitals, everything else as typed ("iPhone" -> "IPhone"). */
export function applyCase(word: string, mode: CaseMode): string {
  switch (mode) {
    case "as_typed": return word;
    case "upper": return word.toUpperCase();
    case "lower": return word.toLowerCase();
    case "title": return word.replace(/^(\P{L}*)(\p{L})/u, (_m, lead: string, first: string) => lead + first.toUpperCase());
  }
}

// Marks removed at the edges of a word. Not removed: a leading or trailing "-" (a minus sign), "%", "$", "#", "@",
// "&", and anything inside a word ("don't", "ng'ombe", "3.5", "5,000", "well-known").
const EDGE_MARKS = ".,;:!?…¿¡\"“”„«»()[]{}'‘’‚—–";
const isMark = (ch: string): boolean => EDGE_MARKS.includes(ch);

function stripEdges(word: string): string {
  const chars = [...word];
  let a = 0;
  let b = chars.length;
  while (a < b && isMark(chars[a]!)) a++;
  while (b > a && isMark(chars[b - 1]!)) b--;
  return chars.slice(a, b).join("");
}

/** Take . , ; : and … off the end of a word, keeping a closing quote or bracket that follows them. */
function trimEnd(word: string): string {
  // Repeat until nothing changes, so `.'…` ends as `'` in one go (and showing already-shown text changes nothing more).
  let w = word;
  for (;;) {
    const next = w.replace(/[.,;:…]+(["”’')\]]*)$/u, "$1");
    if (next === w) return w;
    w = next;
  }
}

/**
 * Apply punctuation then case to the words of ONE caption, in order. The result has the same length as the
 * input; a word with nothing left is "". `trim_end` works on the last word that still has text, so a stray
 * "…" at the end does not protect the comma before it.
 */
export function displayWords(words: readonly string[], opts: { case: CaseMode; punctuation: PunctuationMode }): string[] {
  let out = words.map((w) => w.replace(/\s+/gu, ""));
  if (opts.punctuation === "strip") out = out.map(stripEdges);
  else if (opts.punctuation === "trim_end") {
    for (let i = out.length - 1; i >= 0; i--) {
      const t = trimEnd(out[i]!);
      out[i] = t;
      if (t !== "") break;
    }
  }
  return out.map((w) => applyCase(w, opts.case));
}
