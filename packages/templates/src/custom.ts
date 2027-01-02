import { FONT_FAMILY_IDS, isUserFontId, type AnyFontId } from "./fonts";
import { ACTIVE_WORD_MODES, ALIGN_MODES, ANIMATION_KINDS, isColor, type ActiveWordMode, type AlignMode, type AnimationKind, type Template } from "./schema";

// The user's own look, on top of the template and the brand. Saved inside project.captionStyle, so it is read as
// UNTRUSTED: every value is checked on its own and an odd one is dropped, never the whole setting.

export interface CaptionCustom {
  font?: AnyFontId;
  weight?: number;
  size?: number;
  lineHeight?: number;
  letterSpacing?: number;
  align?: AlignMode;
  rotation?: number;
  italic?: boolean;
  underline?: boolean;
  textColor?: string;
  markColor?: string;
  strokeColor?: string;
  strokeWidth?: number;
  shadow?: boolean;
  shadowColor?: string;
  shadowBlur?: number;
  shadowX?: number;
  shadowY?: number;
  box?: boolean;
  boxColor?: string;
  /** Percent, 0 (see-through) to 100. */
  boxOpacity?: number;
  boxPadX?: number;
  boxPadY?: number;
  boxRadius?: number;
  wordStyle?: ActiveWordMode;
  animation?: AnimationKind;
  animationMs?: number;
}

type Rule = { kind: "number"; range: readonly [number, number] } | { kind: "boolean" } | { kind: "color" } | { kind: "font" } | { kind: "choice"; of: readonly string[] };
const num = (lo: number, hi: number): Rule => ({ kind: "number", range: [lo, hi] });
const bool: Rule = { kind: "boolean" };
const color: Rule = { kind: "color" };
const choice = (of: readonly string[]): Rule => ({ kind: "choice", of });

/** What each setting may be. The editor takes its sliders' ends from here too. */
export const CUSTOM_RULES = {
  font: { kind: "font" },
  weight: num(100, 900),
  size: num(24, 200),
  lineHeight: num(0.8, 2),
  letterSpacing: num(-6, 40),
  align: choice(ALIGN_MODES),
  rotation: num(-180, 180),
  italic: bool,
  underline: bool,
  textColor: color,
  markColor: color,
  strokeColor: color,
  strokeWidth: num(0, 40),
  shadow: bool,
  shadowColor: color,
  shadowBlur: num(0, 60),
  shadowX: num(-40, 40),
  shadowY: num(-40, 40),
  box: bool,
  boxColor: color,
  boxOpacity: num(0, 100),
  boxPadX: num(0, 80),
  boxPadY: num(0, 80),
  boxRadius: num(0, 80),
  wordStyle: choice(ACTIVE_WORD_MODES),
  animation: choice(ANIMATION_KINDS),
  animationMs: num(0, 1000),
} as const satisfies Record<keyof CaptionCustom, Rule>;

export type CustomKey = keyof typeof CUSTOM_RULES;

function clean(rule: Rule, v: unknown): number | boolean | string | undefined {
  if (rule.kind === "font") return isUserFontId(v) || (FONT_FAMILY_IDS as readonly unknown[]).includes(v) ? (v as string) : undefined;
  if (rule.kind === "boolean") return typeof v === "boolean" ? v : undefined;
  if (rule.kind === "color") return isColor(v) && v.length === 7 ? v.toLowerCase() : undefined;
  if (rule.kind === "choice") return typeof v === "string" && rule.of.includes(v) ? v : undefined;
  return typeof v === "number" && Number.isFinite(v) && v >= rule.range[0] && v <= rule.range[1] ? Math.round(v * 100) / 100 : undefined;
}

/** The valid settings in `raw`, in one fixed order; undefined when there are none. */
export function normalizeCustom(raw: unknown): CaptionCustom | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(CUSTOM_RULES) as CustomKey[]) {
    const v = clean(CUSTOM_RULES[key], o[key]);
    if (v !== undefined) out[key] = v;
  }
  return Object.keys(out).length ? (out as CaptionCustom) : undefined;
}

const DEFAULT_SHADOW = { color: "#000000", blur: 12, x: 0, y: 6 };
const alphaHex = (percent: number): string => Math.round((percent / 100) * 255).toString(16).padStart(2, "0");

/** Put the user's settings on `t`, a fresh copy. Colours of the word being spoken are settled by the resolver. */
export function applyCustom(t: Template, c: CaptionCustom): void {
  if (c.font) t.font.family = c.font;
  if (c.weight !== undefined) t.font.weight = c.weight;
  if (c.size !== undefined) { t.font.px = c.size; t.font.minPx = Math.min(t.font.minPx, c.size); }
  if (c.lineHeight !== undefined) t.lineHeight = c.lineHeight;
  if (c.letterSpacing) t.letterSpacing = c.letterSpacing;
  if (c.align && c.align !== "center") t.align = c.align;
  if (c.rotation) t.rotation = c.rotation;
  if (c.italic) t.italic = true;
  if (c.underline) t.underline = true;
  if (c.textColor) t.fill = c.textColor;
  if (c.strokeColor) t.stroke = c.strokeColor;
  if (c.strokeWidth !== undefined) t.strokePx = c.strokeWidth;
  // Changing any shadow figure means a shadow is wanted, unless it is switched off.
  const touched = c.shadowColor !== undefined || c.shadowBlur !== undefined || c.shadowX !== undefined || c.shadowY !== undefined;
  if (c.shadow ?? touched) {
    t.shadow = { color: c.shadowColor ?? DEFAULT_SHADOW.color, blur: c.shadowBlur ?? DEFAULT_SHADOW.blur, x: c.shadowX ?? DEFAULT_SHADOW.x, y: c.shadowY ?? DEFAULT_SHADOW.y };
  }
  const boxTouched = c.boxColor !== undefined || c.boxOpacity !== undefined || c.boxPadX !== undefined || c.boxPadY !== undefined || c.boxRadius !== undefined;
  t.box.enabled = c.box ?? (boxTouched || t.box.enabled);
  if (c.boxColor !== undefined || c.boxOpacity !== undefined) {
    const rgb = c.boxColor ?? t.box.fill.slice(0, 7);
    t.box.fill = rgb + (c.boxOpacity !== undefined ? alphaHex(c.boxOpacity) : t.box.fill.slice(7));
  }
  if (c.boxPadX !== undefined) t.box.padX = c.boxPadX;
  if (c.boxPadY !== undefined) t.box.padY = c.boxPadY;
  if (c.boxRadius !== undefined) t.box.radius = c.boxRadius;
  if (c.wordStyle) t.activeWord.mode = c.wordStyle;
  if (c.animation) t.animation.kind = c.animation;
  if (c.animationMs !== undefined) t.animation.durationMs = c.animationMs;
  // A template with no entrance has no length for one either.
  else if (c.animation && c.animation !== "none" && t.animation.durationMs === 0) t.animation.durationMs = 180;
}

/** The ids of the uploaded fonts these stored styles ask for. */
export function userFontsIn(styles: readonly unknown[]): string[] {
  const out = new Set<string>();
  for (const style of styles) {
    const custom = typeof style === "object" && style !== null ? (style as { custom?: { font?: unknown } }).custom : undefined;
    if (isUserFontId(custom?.font)) out.add(custom!.font.slice(2));
  }
  return [...out];
}
