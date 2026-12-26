// Strings that go into a saved document. The database (jsonb) refuses a NUL and half of a surrogate pair, so neither
// may ever reach it: one such character would stop every later save.

/** Without NULs and lone surrogates. (With the u flag, \p{Cs} matches only a surrogate that has no partner.) */
export const cleanString = (s: string): string => s.replace(/\u0000|\p{Cs}/gu, "");

/** At most `units` UTF-16 units (what `.length` and an input's maxLength count), never ending in half a character. */
export const cutUnits = (s: string, units: number): string => cleanString(s.slice(0, units));
