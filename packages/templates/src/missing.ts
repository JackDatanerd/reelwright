import { OWN_RANGES, SHARED_RANGES } from "./coverage";
import { isUserFontId, type AnyFontId, type FontFamilyId } from "./fonts";

// Which letters the bundled fonts cannot draw. The preview borrows the device's own fonts for those, so it can look
// fine while the exported video, drawn on a server without them, shows blanks or boxes.

const decode = (s: string): Array<[number, number]> => s.split(" ").filter(Boolean).map((r) => {
  const [a, z] = r.split("-").map((n) => parseInt(n, 36)) as [number, number | undefined];
  return [a, z ?? a];
});
const cache = new Map<string, Array<[number, number]>>();
function ranges(key: string, encoded: string): Array<[number, number]> {
  let r = cache.get(key);
  if (!r) cache.set(key, (r = decode(encoded)));
  return r;
}
function inRanges(r: Array<[number, number]>, c: number): boolean {
  let lo = 0;
  let hi = r.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [a, z] = r[mid]!;
    if (c < a) hi = mid - 1;
    else if (c > z) lo = mid + 1;
    else return true;
  }
  return false;
}

/** Nothing is painted for these, so no font needs them. */
const INVISIBLE = /[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u;

/** The characters of `texts` (each once, in order of appearance) that no bundled face behind `family` can draw. */
export function missingLetters(texts: readonly string[], family: AnyFontId): string[] {
  // What an uploaded font can draw is not known here, so nothing is claimed about it.
  if (isUserFontId(family)) return [];
  const shared = ranges("", SHARED_RANGES);
  const own = ranges(family, OWN_RANGES[family as FontFamilyId] ?? "");
  const out = new Set<string>();
  for (const text of texts) {
    // Composed first, as text shaping does: a plain "e" followed by an accent is drawn as the accented letter.
    for (const ch of text.normalize("NFC")) {
      const c = ch.codePointAt(0)!;
      if (!INVISIBLE.test(ch) && !inRanges(shared, c) && !inRanges(own, c)) out.add(ch);
    }
  }
  return [...out];
}
