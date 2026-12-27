import type { CaseMode, PunctuationMode } from "./schema";

// How words are SHOWN. These never touch the transcript: the project keeps the words as transcribed (SPEC 7).
// A word that ends up empty (it was only punctuation) is simply not shown.

/** Upper, lower, or "title": the first letter of the word in capitals, everything else as typed ("iPhone" -> "IPhone"; "3rd" stays). */
export function applyCase(word: string, mode: CaseMode): string {
  switch (mode) {
    case "as_typed": return word;
    case "upper": return word.toUpperCase();
    case "lower": return word.toLowerCase();
    case "title": return word.replace(/^([^\p{L}\p{N}]*)(\p{L})/u, (_m, lead: string, first: string) => lead + first.toUpperCase());
  }
}

// Marks removed at the edges of a word. Not removed: a leading or trailing "-" (a minus sign), "%", "$", "#", "@",
// "&", and anything inside a word ("don't", "ng'ombe", "3.5", "5,000", "well-known").
const EDGE_MARKS = ".,;:!?…¿¡\"“”„«»()[]{}'‘’‚—–";
const isMark = (ch: string): boolean => EDGE_MARKS.includes(ch);

const APOSTROPHE = new Set(["'", "\u2019", "\u2018"]);
/** Words that start with an apostrophe standing for missing letters. */
const CLIPPED = new Set(["cause", "cuz", "til", "till", "em", "bout", "round", "n", "tis", "twas"]);
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** A mark at the start that belongs to the word: ".5", ".NET", "'90s", "'til". */
function keptAtStart(chars: readonly string[], a: number, b: number): boolean {
  const ch = chars[a]!;
  const next = chars[a + 1];
  if (next === undefined) return false;
  if (ch === ".") return chars[a - 1] !== "." && LETTER_OR_DIGIT.test(next);
  if (!APOSTROPHE.has(ch)) return false;
  const rest = chars.slice(a + 1, b).join("");
  if (/^\p{N}/u.test(rest)) return true;
  const core = /^\p{L}+/u.exec(rest)?.[0].toLowerCase() ?? "";
  // 'n' is the one clipped word with an apostrophe on both sides; 'round' in quotes is just a quoted word.
  return CLIPPED.has(core) && (core === "n" || !APOSTROPHE.has(rest[core.length] ?? ""));
}

/** An apostrophe at the end that belongs to the word: "students'", "goin'", "'n'". Not the end of a 'quoted word'. */
function keptAtEnd(chars: readonly string[], a: number, b: number): boolean {
  if (!APOSTROPHE.has(chars[b - 1]!)) return false;
  const body = chars.slice(a, b - 1).join("").toLowerCase();
  if (APOSTROPHE.has(chars[a] ?? "")) return body.slice(1) === "n";
  if (chars.slice(0, a).some((c) => APOSTROPHE.has(c))) return false;
  return /(s|in)$/u.test(body);
}

function stripEdges(word: string): string {
  const chars = [...word];
  let a = 0;
  let b = chars.length;
  while (a < b && isMark(chars[a]!) && !keptAtStart(chars, a, b)) a++;
  while (b > a && isMark(chars[b - 1]!) && !keptAtEnd(chars, a, b)) b--;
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
