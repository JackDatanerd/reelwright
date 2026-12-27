// The caption fonts that ship with Reelwright (all SIL OFL 1.1, see fonts/). A template names a family
// by id; the weight it asks for is snapped to one of these, so a template can never name a file that is missing.

export type FontFamilyId = "montserrat" | "poppins" | "inter" | "anton" | "dm-serif-display" | "space-grotesk" | "space-mono" | "caveat-brush";

export interface FontFile {
  id: FontFamilyId;
  /** The CSS family name used on the canvas and registered with FontFace / registerFromPath. */
  family: string;
  weight: number;
  /** File name inside packages/templates/fonts. */
  file: string;
  /** Used while the font loads or if it fails, and for characters the font does not have. */
  fallback: string;
}

export const FONT_FILES: readonly FontFile[] = [
  { id: "montserrat", family: "Montserrat", weight: 800, file: "montserrat-latin-800-normal.woff2", fallback: "system-ui, 'Segoe UI', Arial, sans-serif" },
  { id: "poppins", family: "Poppins", weight: 700, file: "poppins-latin-700-normal.woff2", fallback: "system-ui, 'Segoe UI', Arial, sans-serif" },
  { id: "inter", family: "Inter", weight: 600, file: "inter-latin-600-normal.woff2", fallback: "system-ui, 'Segoe UI', Arial, sans-serif" },
  // Session 13
  { id: "anton", family: "Anton", weight: 400, file: "anton-latin-400-normal.woff2", fallback: "Impact, 'Arial Narrow', Arial, sans-serif" },
  { id: "dm-serif-display", family: "DM Serif Display", weight: 400, file: "dm-serif-display-latin-400-normal.woff2", fallback: "Georgia, 'Times New Roman', serif" },
  { id: "space-grotesk", family: "Space Grotesk", weight: 700, file: "space-grotesk-latin-700-normal.woff2", fallback: "system-ui, 'Segoe UI', Arial, sans-serif" },
  { id: "space-mono", family: "Space Mono", weight: 700, file: "space-mono-latin-700-normal.woff2", fallback: "ui-monospace, Menlo, Consolas, monospace" },
  { id: "caveat-brush", family: "Caveat Brush", weight: 400, file: "caveat-brush-latin-400-normal.woff2", fallback: "'Comic Sans MS', 'Marker Felt', cursive" },
];

export const FONT_FAMILY_IDS: readonly FontFamilyId[] = FONT_FILES.map((f) => f.id);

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
] as const;
/** The bundled families behind `family`, in the order they are tried, as a CSS font list. */
export const fontList = (family: string): string =>
  [family, `${family} Ext`, ...FALLBACK_FONTS.map((f) => f.family), EMOJI_FONT.family].filter((f, i, all) => all.indexOf(f) === i).map((f) => `"${f}"`).join(", ");
/** Does `text` need the emoji face? The browser loads that (large) file only then. */
export const hasEmoji = (text: string): boolean => /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(text.replace(/[©®™]/gu, ""));

/** The file to use for a family and wanted weight: the closest weight we have (each family has one today). */
export function fontFileFor(id: FontFamilyId, weight: number): FontFile {
  const mine = FONT_FILES.filter((f) => f.id === id);
  let best = mine[0]!;
  for (const f of mine) if (Math.abs(f.weight - weight) < Math.abs(best.weight - weight)) best = f;
  return best;
}

/** CSS font value for the canvas, e.g. `800 84px "Montserrat", system-ui, ...`. */
export function cssFont(id: FontFamilyId, weight: number, px: number): string {
  const f = fontFileFor(id, weight);
  return `${f.weight} ${px}px ${fontList(f.family)}, ${f.fallback}`;
}
