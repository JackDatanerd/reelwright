// Session 27 (SPEC 13.13): a brand is a logo, four colours, one of the bundled fonts and an end card.
// It overrides whichever template is chosen. Nothing here edits the transcript or the saved caption style.
import type { Brand, BrandColors, BrandEndCard, Project } from "./types";

export const BRAND_LIMITS = {
  /** The whole data URL. The logo travels inside the document, so every autosave sends it: keep it small. */
  logoChars: 140_000,
  logoPx: 512,
  lines: 2,
  lineChars: 40,
  minMs: 1000,
  maxMs: 5000,
  defaultMs: 2000,
} as const;

export const BRAND_COLOR_KEYS = ["text", "accent", "outline", "panel"] as const;

/** What the renderer needs to draw the end card: every value decided. */
export interface EndCardSpec {
  ms: number;
  lines: string[];
  panel: string;
  text: string;
  accent: string;
  /** A bundled font id. */
  font: string;
  logo?: string;
}

const HEX = /^#[0-9a-fA-F]{6}$/u;
const FONT_ID = /^[a-z0-9-]{1,40}$/u;
const PREFIX = "data:image/png;base64,";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Width and height of a PNG data URL, read from its header. null = not a PNG data URL. */
export function pngSize(url: string): { width: number; height: number } | null {
  if (!url.startsWith(PREFIX)) return null;
  const body = url.slice(PREFIX.length);
  if (body.length < 32 || body.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(body)) return null;
  const head = atob(body.slice(0, 32)); // 24 bytes: signature, IHDR length and name, width, height
  if (head.slice(0, 8) !== "\x89PNG\r\n\x1a\n" || head.slice(12, 16) !== "IHDR") return null;
  const u32 = (at: number) => [0, 1, 2, 3].reduce((n, i) => n * 256 + head.charCodeAt(at + i), 0);
  return { width: u32(16), height: u32(20) };
}

function crc32(bytes: string, from: number, to: number): number {
  let c = 0xffffffff;
  for (let i = from; i < to; i++) {
    c ^= bytes.charCodeAt(i);
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Is every chunk of the PNG whole (length and checksum), with picture data and an end? A header alone passes `pngSize`
 * but cannot be drawn, and would fail every export of the project.
 */
function pngIntact(url: string): boolean {
  let bytes: string;
  try { bytes = atob(url.slice(PREFIX.length)); } catch { return false; }
  const u32 = (at: number) => [0, 1, 2, 3].reduce((n, i) => n * 256 + bytes.charCodeAt(at + i), 0);
  let data = false;
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = u32(at);
    const end = at + 8 + length;
    if (end + 4 > bytes.length || crc32(bytes, at + 4, end) !== u32(end)) return false;
    const type = bytes.slice(at + 4, at + 8);
    if (type === "IDAT") data = true;
    if (type === "IEND") return data;
    at = end + 4;
  }
  return false;
}

export function isBrandLogo(v: unknown): v is string {
  if (typeof v !== "string" || v.length > BRAND_LIMITS.logoChars) return false;
  const s = pngSize(v);
  return s !== null && s.width >= 1 && s.height >= 1 && s.width <= BRAND_LIMITS.logoPx && s.height <= BRAND_LIMITS.logoPx && pngIntact(v);
}

/** A logo that was accepted before images were checked all the way through: the right kind and size, but cut short or spoiled. */
export function isDamagedLogo(v: unknown): boolean {
  if (typeof v !== "string" || v.length > BRAND_LIMITS.logoChars || isBrandLogo(v)) return false;
  const s = pngSize(v);
  return s !== null && s.width >= 1 && s.height >= 1 && s.width <= BRAND_LIMITS.logoPx && s.height <= BRAND_LIMITS.logoPx;
}

/** Check and rebuild a brand from untrusted JSON. A string is the reason it was refused. */
export function parseBrand(raw: unknown): Brand | string {
  if (!isRecord(raw)) return "brand is invalid";
  const out: Brand = {};
  if (raw.colors !== undefined) {
    if (!isRecord(raw.colors)) return "brand.colors is invalid";
    const colors: BrandColors = {};
    for (const k of BRAND_COLOR_KEYS) {
      const v = raw.colors[k];
      if (v === undefined) continue;
      if (typeof v !== "string" || !HEX.test(v)) return `brand.colors.${k} is invalid`;
      colors[k] = v.toLowerCase();
    }
    if (Object.keys(colors).length) out.colors = colors;
  }
  if (raw.font !== undefined) {
    if (typeof raw.font !== "string" || !FONT_ID.test(raw.font)) return "brand.font is invalid";
    out.font = raw.font;
  }
  if (raw.logo !== undefined) {
    if (!isBrandLogo(raw.logo)) return "brand.logo is invalid";
    out.logo = raw.logo;
  }
  if (raw.endCard !== undefined) {
    const c = raw.endCard;
    if (!isRecord(c)) return "brand.endCard is invalid";
    const { lines, ms } = c;
    if (!Array.isArray(lines) || lines.length > BRAND_LIMITS.lines || !lines.every((l) => typeof l === "string" && l.length <= BRAND_LIMITS.lineChars)) return "brand.endCard.lines is invalid";
    if (typeof ms !== "number" || !Number.isInteger(ms) || ms < BRAND_LIMITS.minMs || ms > BRAND_LIMITS.maxMs) return "brand.endCard.ms is invalid";
    out.endCard = { lines: [...(lines as string[])], ms };
  }
  return out;
}

/** What one edit may change; `undefined` takes that part away. */
export interface BrandChange {
  colors?: BrandColors | undefined;
  font?: string | undefined;
  logo?: string | undefined;
  endCard?: BrandEndCard | undefined;
}

/** One undoable edit. The same object when nothing changes or the result is not a valid brand; an empty brand is removed. */
export function setBrand(project: Project, change: BrandChange): Project {
  const merged: Record<string, unknown> = { ...project.brand, ...change };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  const next = parseBrand(merged);
  if (typeof next === "string") return project;
  if (JSON.stringify(next) === JSON.stringify(parseBrand(project.brand ?? {}))) return project;
  const out: Project = { ...project, version: project.version + 1 };
  if (Object.keys(next).length === 0) delete out.brand;
  else out.brand = next;
  return out;
}

/**
 * The caption style to DRAW with: the saved one plus the brand's colours and font. Preview and export both pass this to
 * `resolveTemplate`. It is never saved: edits to the style start from `project.captionStyle`.
 */
export function brandedStyle(project: Project, saved: object = project.captionStyle): Record<string, unknown> {
  const { brand: _stale, ...style } = saved as Record<string, unknown>;
  const { colors, font } = project.brand ?? {};
  if (!colors && !font) return style;
  return { ...style, brand: { ...(colors ? { colors: { ...colors } } : {}), ...(font ? { font } : {}) } };
}

/** Black or white, whichever reads better on `hex` (by relative luminance). */
export function readableOn(hex: string): "#000000" | "#ffffff" {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#ffffff";
}

/** WCAG contrast ratio, 1 (same) to 21. The same sum as templates' contrastRatio (a test keeps them equal). */
function contrast(a: string, b: string): number {
  const lum = (hex: string): number => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** The least contrast the end card's words may have with its panel (WCAG's figure for large text, as for captions). */
const CARD_CONTRAST = 3;

/**
 * The end card's colours, never unreadable. A colour the user did not choose gives way: an unchosen panel moves away from
 * the chosen text (or accent); otherwise the text takes whatever reads on the panel, and the accent follows the text.
 */
function cardColors(chosen: BrandColors): { panel: string; text: string; accent: string } {
  const lost = (c: string | undefined, on: string): boolean => c !== undefined && contrast(c, on) < CARD_CONTRAST;
  let panel = chosen.panel ?? "#0b0b0b";
  if (chosen.panel === undefined) {
    const clash = lost(chosen.text, panel) ? chosen.text : lost(chosen.accent, panel) ? chosen.accent : undefined;
    if (clash !== undefined) panel = readableOn(clash);
  }
  const text = chosen.text !== undefined && !lost(chosen.text, panel) ? chosen.text : readableOn(panel);
  const accent = chosen.accent !== undefined && !lost(chosen.accent, panel) ? chosen.accent : text;
  return { panel, text, accent };
}

/** The end card of a brand, or null when it has none. */
export function endCardSpec(brand: Brand | undefined): EndCardSpec | null {
  if (!brand?.endCard) return null;
  const { panel, text, accent } = cardColors(brand.colors ?? {});
  const trimmed = brand.endCard.lines.map((l) => l.trim());
  return {
    ms: brand.endCard.ms,
    // By position: an empty headline must not promote the second line into its place. Empty lines at the end are dropped.
    lines: trimmed.slice(0, trimmed.reduce((n, l, k) => (l === "" ? n : k + 1), 0)),
    panel,
    text,
    accent,
    font: brand.font ?? "inter",
    ...(brand.logo ? { logo: brand.logo } : {}),
  };
}

/** How long an end card with nothing on it (no words, no logo) would add; 0 = no card, or a card with something on it. */
export const blankEndCardMs = (brand: Brand | undefined): number => {
  const card = endCardSpec(brand);
  return card && !card.lines.length && !card.logo ? card.ms : 0;
};

/** How long the end card adds to the finished video. */
export const endCardMs = (project: Project): number => project.brand?.endCard?.ms ?? 0;

/** Check an end card read back from an export plan. */
export function parseEndCard(raw: unknown): EndCardSpec | null {
  if (!isRecord(raw)) return null;
  const { ms, lines, panel, text, accent, font, logo } = raw;
  const brand = parseBrand({ colors: { panel, text, accent }, font, endCard: { ms, lines }, ...(logo === undefined ? {} : { logo }) });
  if (typeof brand === "string" || [panel, text, accent, font].some((v) => v === undefined)) return null;
  return endCardSpec(brand);
}
