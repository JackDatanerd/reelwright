// The rules about the caption fonts; the list itself is font-list.ts. A template names a family by id; the weight it
// asks for is snapped to one that exists, so a template can never name a file that is missing.
import { FONT_FILES, type FontFamilyId, type FontFile } from "./font-list";

export { FONT_CATEGORY, FONT_FILES, type FontCategory, type FontFamilyId, type FontFile } from "./font-list";

export const FONT_FAMILY_IDS: readonly FontFamilyId[] = [...new Set(FONT_FILES.map((f) => f.id))];

/** One entry per family, with the weights it has, lightest first. For pickers. */
export const FONT_FAMILIES: ReadonlyArray<{ id: FontFamilyId; name: string; weights: readonly number[] }> = FONT_FAMILY_IDS.map((id) => {
  const mine = FONT_FILES.filter((f) => f.id === id);
  return { id, name: mine[0]!.name, weights: mine.map((f) => f.weight).sort((a, b) => a - b) };
});

/** A font the person uploaded: `u:` and the id of its record. */
export type UserFontId = `u:${string}`;
export type AnyFontId = FontFamilyId | UserFontId;
export const isUserFontId = (v: unknown): v is UserFontId => typeof v === "string" && /^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(v);
/** The name the canvas knows an uploaded font by. */
export const userFontFamily = (id: UserFontId): string => `RW User ${id.slice(2)}`;
/** The bundled face behind an uploaded font, for letters it does not have. */
export const USER_FONT_BACKING = { family: "RW Inter 600", weight: 600, file: "inter-latin-600-normal.woff2" } as const;

export const isFontFamilyId = (v: unknown): v is FontFamilyId => typeof v === "string" && (FONT_FAMILY_IDS as readonly string[]).includes(v);

/**
 * Two more bundled faces behind every caption font, so the preview and the export draw the same glyph for letters the
 * main (basic Latin) file does not have. Each has its own family name: the canvas falls through the list per glyph.
 */
export const extFamily = (f: FontFile): string => `${f.family} Ext`;
/** Accented Latin beyond Western Europe (ĩ ũ š ł ŋ ɛ ₦ ...). */
export const extFile = (f: FontFile): string => f.file.replace("-latin-", "-latin-ext-");
/** Emoji. Its own name, so an emoji font installed on the viewer's machine is never picked instead. */
export const EMOJI_FONT = { family: "Reelwright Emoji", weight: 400, file: "noto-color-emoji-emoji-400-normal.woff2" } as const;
/**
 * For letters a template's own family does not have at all (Poppins has no ŋ or ₦, DM Serif no ũ, most have no ẹ or ọ):
 * the same bundled faces on every machine, so the preview and the export pick the same ones and neither draws a box.
 */
export const FALLBACK_FONTS = [
  { family: "Inter Ext", weight: 600, file: "inter-latin-ext-600-normal.woff2" },
  { family: "Inter Viet", weight: 600, file: "inter-vietnamese-600-normal.woff2" },
  // Right-to-left scripts, so Arabic and Hebrew captions are drawn and not left blank in the export.
  { family: "Noto Sans Arabic", weight: 700, file: "noto-sans-arabic-arabic-700-normal.woff2" },
  { family: "Noto Sans Hebrew", weight: 700, file: "noto-sans-hebrew-hebrew-700-normal.woff2" },
] as const;
/** The bundled families behind `family`, in the order they are tried, as a CSS font list. */
export const fontList = (family: string): string =>
  [family, `${family} Ext`, ...(family.startsWith("RW User ") ? [USER_FONT_BACKING.family] : []), ...FALLBACK_FONTS.map((f) => f.family), EMOJI_FONT.family].filter((f, i, all) => all.indexOf(f) === i).map((f) => `"${f}"`).join(", ");
/** Does `text` need the emoji face? The browser loads that (large) file only then. */
export const hasEmoji = (text: string): boolean => /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(text.replace(/[©®™]/gu, ""));

/** The file to use for a family and wanted weight: the closest weight we have. */
export function fontFileFor(id: AnyFontId, weight: number): FontFile {
  // An uploaded font is one file: asked for at 400 whatever was chosen, so neither canvas fakes a bold of its own.
  if (isUserFontId(id)) return { id: id as string as FontFamilyId, name: "Your font", family: userFontFamily(id), weight: 400, file: "", fallback: "sans-serif" };
  const mine = FONT_FILES.filter((f) => f.id === id);
  let best = mine[0]!;
  for (const f of mine) if (Math.abs(f.weight - weight) < Math.abs(best.weight - weight)) best = f;
  return best;
}

/** CSS font value for the canvas, e.g. `800 84px "Montserrat", system-ui, ...`. */
export function cssFont(id: AnyFontId, weight: number, px: number): string {
  const f = fontFileFor(id, weight);
  return `${f.weight} ${px}px ${fontList(f.family)}, ${f.fallback}`;
}
