import type { CaptionCustom } from "./custom";
import { FONT_FAMILY_IDS, type FontFamilyId } from "./fonts";

// SPEC 7: a template is the whole look of the captions: font, size, colours, stroke, box, position,
// safe zones, case, punctuation, word limits, animation and active word. A template is DATA and styling
// never edits the transcript (SPEC 7): it decides how words are shown, never which words there are.
// All lengths are pixels of the 1080x1920 output frame; ratios are shares of the frame.

export const CASE_MODES = ["as_typed", "upper", "lower", "title"] as const;
export type CaseMode = (typeof CASE_MODES)[number];

/** keep: as transcribed. strip: no punctuation at the edges of any word. trim_end: only . , ; : and … off the end of a caption (? and ! stay). */
export const PUNCTUATION_MODES = ["keep", "strip", "trim_end"] as const;
export type PunctuationMode = (typeof PUNCTUATION_MODES)[number];

/** slide: up into place. zoom: from large. reveal: each word appears as it is spoken. */
export const ANIMATION_KINDS = ["none", "pop", "fade", "slide", "zoom", "reveal"] as const;
export type AnimationKind = (typeof ANIMATION_KINDS)[number];

export const ACTIVE_WORD_MODES = ["none", "color", "box"] as const;
export type ActiveWordMode = (typeof ACTIVE_WORD_MODES)[number];

export const ALIGN_MODES = ["left", "center", "right"] as const;
export type AlignMode = (typeof ALIGN_MODES)[number];

/** "#rrggbb" or "#rrggbbaa". */
export type Color = string;

export interface Template {
  id: string;
  name: string;
  font: { family: FontFamilyId; weight: number; px: number; /** A long word may shrink the text, never below this. */ minPx: number };
  /** Line height as a multiple of the font size. */
  lineHeight: number;
  fill: Color;
  stroke: Color;
  /** Width of the outline (centred on the glyph edge). 0 = none. */
  strokePx: number;
  /** One box behind the whole caption. */
  box: { enabled: boolean; fill: Color; padX: number; padY: number; radius: number };
  /** How the word being spoken stands out. */
  activeWord: { mode: ActiveWordMode; fill: Color; boxFill: Color; boxPadX: number; boxRadius: number };
  position: {
    /** Vertical centre of the caption block, as a share of the frame height. */
    centerYRatio: number;
    /** Widest the block may be, as a share of the frame width. */
    maxWidthRatio: number;
    /** Session 16: horizontal centre of the block as a share of the frame width. Absent = the middle, as before. Set only by the caption box override. */
    centerXRatio?: number;
  };
  /** Shares of the frame kept clear for the app's own buttons and text. The caption block stays inside. */
  safeZone: { top: number; bottom: number; left: number; right: number };
  /**
   * Where a 9:16 caption the user has NOT placed goes: a centre line inside the area no platform covers
   * (CLEAR_OF_PLATFORMS). A placed box, and the 4:5 and 1:1 shapes, use `position` and `safeZone` instead.
   */
  clearCenterYRatio: number;
  text: { case: CaseMode; punctuation: PunctuationMode };
  /** Feed the caption chunker (SPEC 5 "template limits"). */
  limits: { maxWords: number; maxChars: number; maxDurationMs: number; idealChars: number };
  animation: { kind: AnimationKind; durationMs: number };
  /** Session 20: how words the user marked look. Set by resolveTemplate from the user's two switches, never by a built-in. */
  emphasis?: { fill: Color | null; pop: boolean };
  // The rest are the user's own additions; no built-in sets them and absent means off.
  italic?: boolean;
  underline?: boolean;
  /** Extra pixels after each letter. */
  letterSpacing?: number;
  /** Absent = centred. */
  align?: AlignMode;
  /** Degrees, clockwise, about the middle of the block. */
  rotation?: number;
  shadow?: { color: Color; blur: number; x: number; y: number };
}

/**
 * What a project stores in `captionStyle` (small, so the saved document stays small): which template, plus the
 * user's own choices of case and punctuation. Nothing else, and never anything about words or breaks.
 */
export interface CaptionStyleSetting {
  templateId: string;
  case?: CaseMode;
  punctuation?: PunctuationMode;
  /** Session 16: where the user put the caption block (cx, cy: its centre; w: widest it may be), as shares of the frame. Styling only. */
  box?: CaptionBox;
  /** Session 17: the box for 4:5 and 1:1 output. A shape that is absent uses `box`. */
  boxes?: Partial<Record<BoxRatio, CaptionBox>>;
  /** Session 20: highlight marked words. On unless false. */
  highlight?: false;
  /** Session 20: make marked words pop when spoken. Off unless true. */
  popStress?: true;
  /** The most words in one caption; absent = the template's own. */
  maxWords?: number;
  /** "#rrggbb" for the word being spoken; absent = the template's (or the brand's). */
  activeColor?: string;
  /** Everything else the user changed: font, size, colours, outline, shadow, box, animation and so on. */
  custom?: CaptionCustom;
}

/** The shapes that may have their own caption box. The same list as core's OTHER_RATIOS (a test keeps them equal). */
export const BOX_RATIOS = ["4:5", "1:1"] as const;
export type BoxRatio = (typeof BOX_RATIOS)[number];

export interface CaptionBox { cx: number; cy: number; w: number }

// ---- validation -------------------------------------------------------------------------------------------

const COLOR = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/u;
export const isColor = (v: unknown): v is Color => typeof v === "string" && COLOR.test(v);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Limits that keep every template readable. A template outside them is a mistake in the template. */
export const BOUNDS = {
  fontPx: [24, 160],
  minPx: [16, 160],
  lineHeight: [0.9, 2],
  strokePx: [0, 40],
  boxPad: [0, 80],
  radius: [0, 80],
  ratio: [0, 1],
  widthRatio: [0.3, 1],
  zone: [0, 0.45],
  maxWords: [1, 12],
  maxChars: [8, 80],
  maxDurationMs: [500, 8000],
  idealChars: [4, 80],
  animMs: [0, 1000],
} as const satisfies Record<string, readonly [number, number]>;

/** Every problem with a template, as readable text. An empty list means it is valid. */
export function validateTemplate(raw: unknown): string[] {
  const errs: string[] = [];
  if (!isObj(raw)) return ["template is not an object"];
  const t = raw;
  const num = (path: string, v: unknown, [lo, hi]: readonly [number, number]) => {
    if (typeof v !== "number" || !Number.isFinite(v)) errs.push(`${path} must be a number`);
    else if (v < lo || v > hi) errs.push(`${path} must be between ${lo} and ${hi}`);
  };
  const int = (path: string, v: unknown, b: readonly [number, number]) => {
    num(path, v, b);
    if (typeof v === "number" && !Number.isInteger(v)) errs.push(`${path} must be a whole number`);
  };
  const color = (path: string, v: unknown) => { if (!isColor(v)) errs.push(`${path} must be a colour like #ffffff`); };
  const oneOf = (path: string, v: unknown, list: readonly string[]) => { if (typeof v !== "string" || !list.includes(v)) errs.push(`${path} must be one of ${list.join(", ")}`); };
  const group = (key: string): Record<string, unknown> => {
    const g = t[key];
    if (!isObj(g)) { errs.push(`${key} is missing`); return {}; }
    return g;
  };

  if (typeof t.id !== "string" || !/^[a-z0-9-]{1,40}$/u.test(t.id)) errs.push("id must be 1-40 characters: a-z, 0-9, -");
  if (typeof t.name !== "string" || t.name.trim() === "" || t.name.length > 40) errs.push("name must be 1-40 characters");

  const font = group("font");
  oneOf("font.family", font.family, FONT_FAMILY_IDS);
  int("font.weight", font.weight, [100, 900]);
  int("font.px", font.px, BOUNDS.fontPx);
  int("font.minPx", font.minPx, BOUNDS.minPx);
  if (typeof font.px === "number" && typeof font.minPx === "number" && font.minPx > font.px) errs.push("font.minPx must not be larger than font.px");
  num("lineHeight", t.lineHeight, BOUNDS.lineHeight);
  color("fill", t.fill);
  color("stroke", t.stroke);
  num("strokePx", t.strokePx, BOUNDS.strokePx);

  const box = group("box");
  if (typeof box.enabled !== "boolean") errs.push("box.enabled must be true or false");
  color("box.fill", box.fill);
  num("box.padX", box.padX, BOUNDS.boxPad);
  num("box.padY", box.padY, BOUNDS.boxPad);
  num("box.radius", box.radius, BOUNDS.radius);

  const aw = group("activeWord");
  oneOf("activeWord.mode", aw.mode, ACTIVE_WORD_MODES);
  color("activeWord.fill", aw.fill);
  color("activeWord.boxFill", aw.boxFill);
  num("activeWord.boxPadX", aw.boxPadX, BOUNDS.boxPad);
  num("activeWord.boxRadius", aw.boxRadius, BOUNDS.radius);

  const pos = group("position");
  num("position.centerYRatio", pos.centerYRatio, BOUNDS.ratio);
  num("position.maxWidthRatio", pos.maxWidthRatio, BOUNDS.widthRatio);
  if (pos.centerXRatio !== undefined) num("position.centerXRatio", pos.centerXRatio, BOUNDS.ratio);

  num("clearCenterYRatio", t.clearCenterYRatio, BOUNDS.ratio);

  const z = group("safeZone");
  for (const k of ["top", "bottom", "left", "right"]) num(`safeZone.${k}`, z[k], BOUNDS.zone);
  if (typeof z.top === "number" && typeof z.bottom === "number" && z.top + z.bottom > 0.8) errs.push("safeZone.top + safeZone.bottom leave too little room");
  if (typeof z.left === "number" && typeof z.right === "number" && z.left + z.right > 0.6) errs.push("safeZone.left + safeZone.right leave too little room");

  const text = group("text");
  oneOf("text.case", text.case, CASE_MODES);
  oneOf("text.punctuation", text.punctuation, PUNCTUATION_MODES);

  const lim = group("limits");
  int("limits.maxWords", lim.maxWords, BOUNDS.maxWords);
  int("limits.maxChars", lim.maxChars, BOUNDS.maxChars);
  int("limits.maxDurationMs", lim.maxDurationMs, BOUNDS.maxDurationMs);
  int("limits.idealChars", lim.idealChars, BOUNDS.idealChars);
  if (typeof lim.idealChars === "number" && typeof lim.maxChars === "number" && lim.idealChars > lim.maxChars) errs.push("limits.idealChars must not be larger than limits.maxChars");

  const an = group("animation");
  oneOf("animation.kind", an.kind, ANIMATION_KINDS);
  int("animation.durationMs", an.durationMs, BOUNDS.animMs);
  return errs;
}
