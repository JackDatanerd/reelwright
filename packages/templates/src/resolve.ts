import { TEMPLATES, DEFAULT_TEMPLATE_ID, templateById } from "./builtin";
import { applyCustom, CUSTOM_RULES, normalizeCustom, type CaptionCustom, type CustomKey } from "./custom";
import { isFontFamilyId } from "./fonts";
import { BOUNDS, isColor, BOX_RATIOS, CASE_MODES, PUNCTUATION_MODES, type BoxRatio, type CaptionBox, type CaptionStyleSetting, type CaseMode, type PunctuationMode, type Template } from "./schema";

// project.captionStyle is saved JSON, so it is read as UNTRUSTED: anything odd falls back to the default
// instead of throwing, and nothing in it can reach the words or breaks of the transcript.

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const has = (v: unknown, list: readonly string[]): boolean => typeof v === "string" && list.includes(v);

const r4 = (n: number): number => Math.round(n * 10000) / 10000;
const inRange = (v: unknown, [lo, hi]: readonly [number, number]): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;

/** A saved box is kept only if all three numbers are in range; anything odd means "the template's own place". Rounded to 4 decimals. */
export function normalizeBox(raw: unknown): CaptionBox | undefined {
  if (!isObj(raw)) return undefined;
  if (!inRange(raw.cx, BOUNDS.ratio) || !inRange(raw.cy, BOUNDS.ratio) || !inRange(raw.w, BOUNDS.widthRatio)) return undefined;
  return { cx: r4(raw.cx), cy: r4(raw.cy), w: r4(raw.w) };
}

/** The setting a saved `captionStyle` stands for. An unknown or missing template means the default one. */
export function normalizeCaptionStyle(raw: unknown): CaptionStyleSetting {
  const o = isObj(raw) ? raw : {};
  const out: CaptionStyleSetting = { templateId: templateById(o.templateId) ? (o.templateId as string) : DEFAULT_TEMPLATE_ID };
  if (has(o.case, CASE_MODES)) out.case = o.case as CaseMode;
  if (has(o.punctuation, PUNCTUATION_MODES)) out.punctuation = o.punctuation as PunctuationMode;
  const box = normalizeBox(o.box);
  if (box) out.box = box;
  const boxes = isObj(o.boxes) ? o.boxes : {};
  for (const r of BOX_RATIOS) {
    const b = normalizeBox(boxes[r]);
    if (b) out.boxes = { ...out.boxes, [r]: b };
  }
  if (o.highlight === false) out.highlight = false;
  if (o.popStress === true) out.popStress = true;
  if (typeof o.maxWords === "number" && MAX_WORDS_CHOICES.includes(o.maxWords)) out.maxWords = o.maxWords;
  if (isColor(o.activeColor) && o.activeColor.length === 7) out.activeColor = o.activeColor.toLowerCase();
  const custom = normalizeCustom(o.custom);
  if (custom) out.custom = custom;
  return out;
}

export const MAX_WORDS_CHOICES: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
/** No template's line is meant to hold more. */
const MAX_CHARS = 42;
export const ACCENT_SWATCHES: ReadonlyArray<{ name: string; hex: string }> = [
  { name: "Lime", hex: "#c8f53c" }, { name: "Yellow", hex: "#ffd60a" }, { name: "Coral", hex: "#ff6b5a" }, { name: "Blue", hex: "#5ab0ff" }, { name: "White", hex: "#ffffff" },
];

const isBoxRatio = (r: string): r is BoxRatio => (BOX_RATIOS as readonly string[]).includes(r);

/**
 * The style as it applies to one output shape ("9:16", "4:5", "1:1"): the same template and choices, with that shape's
 * caption box (or else the 9:16 one) as the only box. Preview and export both draw from this.
 */
export function styleForRatio(raw: unknown, ratio: string): CaptionStyleSetting {
  const { boxes, ...rest } = normalizeCaptionStyle(raw);
  const own = isBoxRatio(ratio) ? boxes?.[ratio] : undefined;
  return own ? { ...rest, box: own } : rest;
}

/** The template to draw with: the chosen one, with the user's own case and punctuation on top. A fresh object each call. */
export function resolveTemplate(raw: unknown): Template {
  const s = normalizeCaptionStyle(raw);
  const base = templateById(s.templateId) ?? TEMPLATES[0]!;
  const t: Template = {
    ...base,
    font: { ...base.font },
    box: { ...base.box },
    activeWord: { ...base.activeWord },
    position: s.box ? { ...base.position, centerYRatio: s.box.cy, maxWidthRatio: s.box.w, centerXRatio: s.box.cx } : { ...base.position },
    safeZone: { ...base.safeZone },
    limits: { ...base.limits },
    animation: { ...base.animation },
    text: { case: s.case ?? base.text.case, punctuation: s.punctuation ?? base.text.punctuation },
    emphasis: { fill: s.highlight === false ? null : highlightColor(base), pop: s.popStress === true },
  };
  applyBrand(t, isObj(raw) ? raw.brand : undefined);
  if (s.maxWords !== undefined) {
    // More words need more room as well, or the character limit would still split them where it did before.
    const room = (n: number) => Math.max(n, Math.round((n * s.maxWords!) / base.limits.maxWords));
    t.limits = { ...t.limits, maxWords: s.maxWords, maxChars: Math.min(MAX_CHARS, room(t.limits.maxChars)), idealChars: Math.min(MAX_CHARS, room(t.limits.idealChars)) };
  }
  const custom = s.custom ?? {};
  applyCustom(t, custom);
  settleColours(t, s, isObj(raw) && !!raw.brand);
  return t;
}

/**
 * The colours of the word being spoken and of marked words, once everything else is in place. The person's own
 * choice wins, but the spoken word must never turn out the same as the words around it unless they chose both.
 */
function settleColours(t: Template, s: CaptionStyleSetting, branded: boolean): void {
  const c = s.custom ?? {};
  const own = s.activeColor;
  // A swatch that equals the text the person did not choose (white on a white-text template), or that the brand's
  // outline or panel would swallow, is not used.
  const hidden = own !== undefined && ((t.activeWord.mode === "color" && !c.textColor && looksSame(own, t.fill)) || (branded && vanishes(t, own)));
  if (own !== undefined && !hidden) paintActive(t, own);
  else if (t.activeWord.mode === "box") {
    // A template that had no box for the spoken word gets one that can be seen.
    // Nor one the colour of the box behind the whole caption, or of the text they chose.
    const behind = t.box.enabled ? t.box.fill.slice(0, 7) : null;
    const lost = (x: string): boolean => looksSame(x, t.fill) || (behind !== null && looksSame(x, behind));
    if ((c.wordStyle || c.boxColor || c.textColor) && lost(t.activeWord.boxFill)) t.activeWord.boxFill = ["#ffd60a", "#00e5ff", "#ff5a1f", "#7c3aed"].find((x) => !lost(x))!;
    if (c.wordStyle || c.textColor || c.boxColor) t.activeWord.fill = textOn(t.activeWord.boxFill);
  } else if (t.activeWord.mode === "color" && looksSame(t.activeWord.fill, t.fill) && (own !== undefined || c.textColor || c.wordStyle)) {
    t.activeWord.fill = ["#ffd60a", "#00e5ff", "#ff5a1f", "#7c3aed"].find((x) => !looksSame(x, t.fill))!;
  }
  if (t.emphasis?.fill) {
    if (c.markColor) t.emphasis.fill = c.markColor;
    else if (looksSame(t.emphasis.fill, t.fill)) t.emphasis.fill = ["#ffd60a", "#00e5ff", "#ff5a1f"].find((x) => !looksSame(x, t.fill))!;
  }
}

/** Black or white, whichever reads better on `hex`. The same rule as core's readableOn (a test keeps them equal). */
function textOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#ffffff";
}

/**
 * Session 27: the brand's colours and font on top of the template (see core's brandedStyle). Read as untrusted; a part
 * that is absent or odd leaves the template's own. `t` is the fresh copy made by resolveTemplate.
 */
function applyBrand(t: Template, brand: unknown): void {
  if (!isObj(brand)) return;
  if (isFontFamilyId(brand.font)) t.font.family = brand.font;
  const c = isObj(brand.colors) ? brand.colors : {};
  const hex = (v: unknown): string | null => (isColor(v) && v.length === 7 ? v : null);
  const text = hex(c.text);
  const accent = hex(c.accent);
  const outline = hex(c.outline);
  const panel = hex(c.panel);
  if (text) t.fill = text;
  if (outline) t.stroke = outline;
  // The box keeps the template's own transparency.
  if (panel) t.box.fill = panel + t.box.fill.slice(7);
  if (accent) {
    paintActive(t, accent);
    if (t.emphasis?.fill) t.emphasis.fill = accent;
  }
  if (text || accent || outline || panel) keepReadable(t, { text: text !== null, panel: panel !== null, outline: outline !== null });
}

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}
function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast ratio, 1 (same) to 21. */
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
/** Would a viewer take these for the same colour? (Weighted RGB distance; white and yellow are NOT the same.) */
export function looksSame(a: string, b: string): boolean {
  const [r1, g1, b1] = channels(a);
  const [r2, g2, b2] = channels(b);
  const mean = (r1 + r2) / 2;
  return Math.sqrt((2 + mean / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - mean) / 256) * (b1 - b2) ** 2) < 90;
}

/** The lowest contrast a brand's text may have with what is behind it (WCAG's figure for large text). */
export const MIN_TEXT_CONTRAST = 3;

/**
 * A brand may not make captions, or the word that is meant to stand out, invisible. The colour the user did not choose
 * gives way: their text colour changes the box or outline behind it; their box or outline colour changes the text.
 */
function keepReadable(t: Template, chose: { text: boolean; panel: boolean; outline: boolean }): void {
  const boxed = t.box.enabled;
  const behind = boxed ? t.box.fill.slice(0, 7) : t.strokePx > 0 ? t.stroke : null;
  if (behind !== null && contrastRatio(t.fill, behind) < MIN_TEXT_CONTRAST) {
    if (chose.text && !(boxed ? chose.panel : chose.outline)) {
      const next = textOn(t.fill);
      if (boxed) t.box.fill = next + t.box.fill.slice(7);
      else t.stroke = next;
    } else t.fill = textOn(behind);
  }
  const backdrop = boxed ? t.box.fill.slice(0, 7) : t.strokePx > 0 ? t.stroke : null;
  const standsOut = (c: string): boolean => !looksSame(c, t.fill) && (backdrop === null || contrastRatio(c, backdrop) >= 2);
  const pick = (wanted: string): string => [wanted, "#ffd60a", "#00e5ff", "#ff5a1f", "#7c3aed", "#0057b8"].find(standsOut) ?? wanted;
  if (t.activeWord.mode === "color") t.activeWord.fill = pick(t.activeWord.fill);
  if (t.emphasis?.fill) t.emphasis.fill = pick(t.emphasis.fill);
}

/** Would letters in `color` be lost against what is behind them? A boxed word brings its own background. */
function vanishes(t: Template, color: string): boolean {
  const backdrop = t.box.enabled ? t.box.fill.slice(0, 7) : t.strokePx > 0 ? t.stroke : null;
  return t.activeWord.mode === "color" && backdrop !== null && contrastRatio(color, backdrop) < 2;
}

/** The word being spoken in `color`: the letters themselves, or the box behind them with readable letters on it. */
function paintActive(t: Template, color: string): void {
  if (t.activeWord.mode === "color") t.activeWord.fill = color;
  if (t.activeWord.mode === "box") {
    t.activeWord.boxFill = color;
    t.activeWord.fill = textOn(color);
  }
}

/** The template's own accent where it has one that differs from the text, else yellow. */
export function highlightColor(t: Template): string {
  const accent = t.activeWord.mode === "box" ? t.activeWord.boxFill : t.activeWord.fill;
  return t.activeWord.mode !== "none" && accent.toLowerCase() !== t.fill.toLowerCase() ? accent : "#ffd60a";
}

/** Session 20: the two switches for marked words. */
export function withEmphasis(raw: unknown, change: { highlight?: boolean; popStress?: boolean }): CaptionStyleSetting {
  const { highlight, popStress, ...rest } = normalizeCaptionStyle(raw);
  const on = { highlight: change.highlight ?? highlight !== false, popStress: change.popStress ?? popStress === true };
  return { ...rest, ...(on.highlight ? {} : { highlight: false as const }), ...(on.popStress ? { popStress: true as const } : {}) };
}

/** Choose another template. The user's case and punctuation choices stay; breaks and words are not involved at all. */
export function withTemplate(raw: unknown, templateId: string): CaptionStyleSetting {
  return { ...normalizeCaptionStyle(raw), templateId: templateById(templateId) ? templateId : DEFAULT_TEMPLATE_ID };
}

/** Set the user's case choice; `null` goes back to what the template says. */
export function withCase(raw: unknown, mode: CaseMode | null): CaptionStyleSetting {
  const { case: _drop, ...rest } = normalizeCaptionStyle(raw);
  return mode === null ? rest : { ...rest, case: mode };
}

/** Set the user's punctuation choice; `null` goes back to what the template says. */
export function withPunctuation(raw: unknown, mode: PunctuationMode | null): CaptionStyleSetting {
  const { punctuation: _drop, ...rest } = normalizeCaptionStyle(raw);
  return mode === null ? rest : { ...rest, punctuation: mode };
}

/**
 * Put the caption block where the user wants it, for one output shape. `null` removes that placement: 9:16 goes back to
 * the template's own place, 4:5 and 1:1 go back to using the 9:16 one. Words and breaks are not involved.
 */
export function withBox(raw: unknown, box: CaptionBox | null, ratio: string = "9:16"): CaptionStyleSetting {
  const setting = normalizeCaptionStyle(raw);
  const next = box === null ? undefined : normalizeBox(box);
  if (!isBoxRatio(ratio)) {
    const { box: _drop, ...rest } = setting;
    return next ? { ...rest, box: next } : rest;
  }
  const { boxes, ...rest } = setting;
  const others = { ...boxes };
  if (next) others[ratio] = next;
  else delete others[ratio];
  return Object.keys(others).length ? { ...rest, boxes: others } : rest;
}

/** Set the most words one caption may hold; `null` goes back to the template's own. */
export function withMaxWords(raw: unknown, maxWords: number | null): CaptionStyleSetting {
  const { maxWords: _drop, ...rest } = normalizeCaptionStyle(raw);
  return maxWords === null || !MAX_WORDS_CHOICES.includes(maxWords) ? rest : { ...rest, maxWords };
}

/** Set the colour of the word being spoken; `null` goes back to the template's (or the brand's). */
export function withActiveColor(raw: unknown, color: string | null): CaptionStyleSetting {
  const { activeColor: _drop, ...rest } = normalizeCaptionStyle(raw);
  return color === null || !isColor(color) || color.length !== 7 ? rest : { ...rest, activeColor: color.toLowerCase() };
}

/** What the chunker needs from a template (matches core's CaptionOptions). */
export function captionOptionsOf(t: Template): { maxWords: number; maxChars: number; maxDurationMs: number; idealChars: number } {
  return { maxWords: t.limits.maxWords, maxChars: t.limits.maxChars, maxDurationMs: t.limits.maxDurationMs, idealChars: t.limits.idealChars };
}

/** Change some of the user's own settings; `null` puts one back to what the template says. A refused value changes nothing. */
export function withCustom(raw: unknown, change: { [K in CustomKey]?: CaptionCustom[K] | null }): CaptionStyleSetting {
  const { custom, ...rest } = normalizeCaptionStyle(raw);
  const next: Record<string, unknown> = { ...custom };
  for (const [key, value] of Object.entries(change)) {
    if (!(key in CUSTOM_RULES)) continue;
    if (value === null) delete next[key];
    else if (normalizeCustom({ [key]: value })) next[key] = value;
  }
  const cleaned = normalizeCustom(next);
  return cleaned ? { ...rest, custom: cleaned } : rest;
}

/** Back to the template (and brand): every setting of the user's own look, with the word colour. */
export function withoutCustom(raw: unknown): CaptionStyleSetting {
  const { custom: _a, activeColor: _b, ...rest } = normalizeCaptionStyle(raw);
  return rest;
}

/** True when two saved styles would look the same: `{}` and `{ templateId: "subtitle" }` are the same setting. */
export function sameStyle(a: unknown, b: unknown): boolean {
  // normalizeCaptionStyle builds the setting in one fixed order, so equal settings are equal strings.
  return JSON.stringify(normalizeCaptionStyle(a)) === JSON.stringify(normalizeCaptionStyle(b));
}

/**
 * A title on screen is drawn like a caption with a style of its own. It has no word being spoken and no marked words,
 * and its words show as the person typed them unless they chose otherwise.
 */
export function resolveTitle(raw: unknown): Template {
  const s = normalizeCaptionStyle(raw);
  const t = resolveTemplate(raw);
  t.activeWord.mode = "none";
  t.emphasis = { fill: null, pop: false };
  t.text = { case: s.case ?? "as_typed", punctuation: "keep" };
  // "Word by word" follows speech, which a title has none of.
  if (t.animation.kind === "reveal") t.animation.kind = "none";
  return t;
}

/** What a new title starts as: large, white on a dark box, in the upper part of the picture. */
export const DEFAULT_TITLE_STYLE: CaptionStyleSetting = {
  templateId: DEFAULT_TEMPLATE_ID,
  box: { cx: 0.5, cy: 0.18, w: 0.84 },
  custom: { font: "montserrat", weight: 800, size: 76, textColor: "#ffffff", strokeWidth: 0, box: true, boxColor: "#000000", boxOpacity: 75, boxPadX: 32, boxPadY: 20, boxRadius: 24, animation: "pop", animationMs: 220 },
};
