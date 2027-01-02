// Heuristics that decide WHERE a caption may break (SPEC 5, "readability").
// They only influence the choice between possible breaks; they never edit text.
//
// The English and Swahili lists are written from general knowledge. They have NOT been
// checked against real recordings (SPEC 6 says the same about Swahili fillers). Tune them
// after looking at real captions: see `pnpm --filter @reelwright/core captions`.

const set = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/).filter(Boolean));

/** A good place to start a new caption: conjunctions, relative words, discourse markers. */
export const CLAUSE_STARTERS = set(`
  and but or so because since although though while whereas when whenever if unless until which who whom whose
  then however also yet once after before where
  na lakini ila ingawa kwamba ili kama ikiwa au wala ambapo ambao ambayo ambaye ambacho ambavyo ambalo ambazo
  basi halafu kisha pia tena hivyo wakati kabla baada hata kwani maana bali yaani labda sasa
`);

/** Prepositions that open a phrase: a mildly good place to start a caption. */
export const PHRASE_STARTERS = set(`
  in on at for with from by about into onto over under through during without within between
  kwa katika kwenye hadi mpaka tangu bila
`);

/** Words that need what follows them: never end a caption on one of these. */
export const NEEDS_COMPLEMENT = set(`
  a an the this that these those my your his her its our their some any no every each
  in on at of for with from by about into onto over under through during without within between as like than to
  is are was were be been am will would can could should shall may might must have has had do does did
  not and but or if because
  kwa katika kwenye ya wa la za cha vya pa hii huu hiyo hizi huyu hawa ile yule ni si na kama ili kwamba au
`);

/** Subject pronouns: weakly discouraged as a caption's last word ("I | want"). */
export const SUBJECT_PRONOUNS = set(`
  i you we they he she it nobody everybody everyone someone anyone somebody anybody nothing everything
`);

/** Words that attach to the word before them: a poor place to start a caption. */
export const ATTACHES_BACKWARD = set(`of to not wa ya la za cha vya`);

const SPELLED = set(`
  zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen
  eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion
`);
/** A number written out, "ten" or "twenty-five". "one" and "zero" alone are mostly not counting anything. */
export function isNumberWord(text: string): boolean {
  const parts = normWord(text).split(/[-\u2010\u2011]/u);
  if (parts.length === 1) return SPELLED.has(parts[0]!) && parts[0] !== "one" && parts[0] !== "zero";
  return parts.every((w) => SPELLED.has(w));
}

/** Holds a number, in digits or in words. */
export const hasNumber = (text: string): boolean => /\p{N}/u.test(text) || isNumberWord(text);

const UNITS = set(`
  percent % k m bn dollars dollar shillings shilling bob kes usd pounds euros hours minutes seconds years months weeks days
`);
const CURRENCY = set(`$ € £`);
const ABBREVIATIONS = set(`mr mrs ms dr prof sr jr st vs e.g i.e inc ltd`);

/** Lowercase, drop surrounding punctuation, normalise curly apostrophes. Empty for punctuation-only text. */
export function normWord(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2019\u2018]/g, "'")
    // \p{M}: the vowel marks that end words in Hindi and other scripts are part of the word; a closing quote is not.
    .replace(/^[^\p{L}\p{N}$\u20ac\u00a3%]+|[^\p{L}\p{M}\p{N}%$\u20ac\u00a3]+$/gu, "");
}

export function isPunctuationOnly(text: string): boolean {
  return !/[\p{L}\p{N}]/u.test(text);
}

const stripClosers = (text: string): string => text.replace(/["'\u201d\u2019)\]\u300d\u300f\uff09\u3011\u00bb]+$/u, "");

/** Ends a sentence: . ! ?, the Arabic, Urdu, Devanagari and CJK marks (not "...", not common abbreviations, not an initial such as "J."). */
export function isSentenceEnd(text: string, next?: string): boolean {
  const t = stripClosers(text);
  if (/(\.\.\.|\u2026)$/u.test(t)) return false;
  if (/[!?\u061f\u06d4\u0964\u0965\u3002\uff01\uff1f]$/u.test(t)) return true;
  if (!t.endsWith(".")) return false;
  const base = t.slice(0, -1);
  if (/^\p{Lu}$/u.test(base)) return false;
  // "U.S." and "p.m." may or may not end the sentence: they do when the next word starts with a capital.
  if (next !== undefined && /^(\p{L}\.)+\p{L}$/u.test(base) && !/^[^\p{L}\p{N}]*[\p{Lu}\p{N}]/u.test(next)) return false;
  return !ABBREVIATIONS.has(normWord(t)) && !ABBREVIATIONS.has(normWord(base));
}

/**
 * Whether words that are not there (cut, or hidden) took the end of a sentence with them. It did when the last of them
 * ends one ("channel um. | Why"). An end further in counts only before a capital, so that a cut which splices the
 * middle of one sentence onto the middle of another still reads as one. `next` is the word that follows them.
 */
export function sentenceEndsWithin(gone: readonly string[], next?: string): boolean {
  const ends = (text: string, i: number) => isSentenceEnd(text, gone[i + 1] ?? next) || /^I\.["'\u201d\u2019)\]]*$/.test(text);
  if (gone.length === 0) return false;
  if (ends(gone[gone.length - 1]!, gone.length - 1)) return true;
  return next !== undefined && capitalised(next) && gone.some(ends);
}

/** How natural a break after this text is by punctuation alone (0 = none). */
export function clauseEndStrength(text: string): number {
  const t = stripClosers(text);
  if (/(\.\.\.|\u2026)$/u.test(t)) return 16;
  if (/[;:\u061b\uff1b\uff1a]$/u.test(t)) return 18;
  if (/(\u2014|\u2013|--)$/u.test(t)) return 16;
  if (/[,\u060c\u3001\uff0c]$/u.test(t)) return 16;
  return 0;
}

/** Two tokens that belong together as one number or amount ("twenty five", "$ 5,000", "10 percent"). */
export function joinsNumber(prev: string, next: string): boolean {
  const a = normWord(prev);
  const b = normWord(next);
  if (a === "" || b === "") return false;
  const aDigit = /\d/.test(a);
  const bDigit = /\d/.test(b);
  if (aDigit && bDigit) return true;
  if (CURRENCY.has(a) && bDigit) return true;
  const aNum = aDigit || SPELLED.has(a);
  const bNum = bDigit || SPELLED.has(b);
  if (aNum && bNum) return true;
  return aNum && UNITS.has(b);
}

const capitalised = (t: string): boolean => /^[^\p{L}\p{N}]*\p{Lu}/u.test(t);

/** Two capitalised words in the middle of a phrase: likely a name ("John Smith", "Nairobi County"). */
export function joinsName(prev: string, next: string): boolean {
  if (!capitalised(prev) || !capitalised(next)) return false;
  const a = normWord(prev);
  const b = normWord(next);
  if (a === "" || b === "") return false;
  if (a === "i" || b === "i" || a.startsWith("i'") || b.startsWith("i'")) return false;
  if (/\d/.test(a) || /\d/.test(b)) return false;
  if (clauseEndStrength(prev) > 0 || isSentenceEnd(prev)) return false;
  if (NEEDS_COMPLEMENT.has(a) || CLAUSE_STARTERS.has(a) || PHRASE_STARTERS.has(a)) return false;
  return true;
}
