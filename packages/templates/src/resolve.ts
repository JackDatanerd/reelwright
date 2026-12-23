import { TEMPLATES, DEFAULT_TEMPLATE_ID, templateById } from "./builtin";
import { BOUNDS, BOX_RATIOS, CASE_MODES, PUNCTUATION_MODES, type BoxRatio, type CaptionBox, type CaptionStyleSetting, type CaseMode, type PunctuationMode, type Template } from "./schema";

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
  return out;
}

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
  return {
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

/** What the chunker needs from a template (matches core's CaptionOptions). */
export function captionOptionsOf(t: Template): { maxWords: number; maxChars: number; maxDurationMs: number; idealChars: number } {
  return { maxWords: t.limits.maxWords, maxChars: t.limits.maxChars, maxDurationMs: t.limits.maxDurationMs, idealChars: t.limits.idealChars };
}

/** True when two saved styles would look the same: `{}` and `{ templateId: "subtitle" }` are the same setting. */
export function sameStyle(a: unknown, b: unknown): boolean {
  const x = normalizeCaptionStyle(a);
  const y = normalizeCaptionStyle(b);
  return x.templateId === y.templateId && x.highlight === y.highlight && x.popStress === y.popStress && x.case === y.case && x.punctuation === y.punctuation && JSON.stringify(x.box ?? null) === JSON.stringify(y.box ?? null)
    && BOX_RATIOS.every((r) => JSON.stringify(x.boxes?.[r] ?? null) === JSON.stringify(y.boxes?.[r] ?? null));
}
