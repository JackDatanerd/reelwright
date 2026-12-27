import type { Template } from "./schema";

// The three templates of Session 7 (SPEC 7: "First Pop Highlight, Boxed Word, Subtitle; later eight") and the five
// of Session 13 that make up the eight (their names and looks are mine too: the SPEC names only the first three).
// The names come from the SPEC; the looks below are my reading of them, not a copy of any product.
// Frame is 1080x1920. `safeZone` is the outer limit for a box the user places (and for 4:5 and 1:1). A 9:16 caption
// the user has not placed is held inside the stricter area of the zone table instead (`clearCenterYRatio`, zones.ts).

const SAFE = { top: 0.12, bottom: 0.2, left: 0.06, right: 0.06 } as const;

function deepFreeze<T>(o: T): T {
  if (typeof o === "object" && o !== null) for (const v of Object.values(o)) deepFreeze(v);
  return Object.freeze(o);
}

/** Heavy upper-case words with a thick outline; the word being spoken turns yellow; the caption pops in. */
const firstPop: Template = {
  id: "first-pop",
  name: "First Pop Highlight",
  font: { family: "montserrat", weight: 800, px: 84, minPx: 40 },
  lineHeight: 1.15,
  fill: "#ffffff",
  stroke: "#000000",
  strokePx: 16,
  box: { enabled: false, fill: "#000000b3", padX: 0, padY: 0, radius: 0 },
  activeWord: { mode: "color", fill: "#ffd60a", boxFill: "#000000", boxPadX: 0, boxRadius: 0 },
  position: { centerYRatio: 0.62, maxWidthRatio: 0.86 },
  safeZone: { ...SAFE },
  clearCenterYRatio: 0.58,
  text: { case: "upper", punctuation: "strip" },
  limits: { maxWords: 4, maxChars: 24, maxDurationMs: 2400, idealChars: 16 },
  animation: { kind: "pop", durationMs: 140 },
};

/** Words as typed in white; the word being spoken sits in a coloured rounded box. */
const boxedWord: Template = {
  id: "boxed-word",
  name: "Boxed Word",
  font: { family: "poppins", weight: 700, px: 80, minPx: 40 },
  lineHeight: 1.25,
  fill: "#ffffff",
  stroke: "#000000",
  strokePx: 10,
  box: { enabled: false, fill: "#000000b3", padX: 0, padY: 0, radius: 0 },
  activeWord: { mode: "box", fill: "#ffffff", boxFill: "#7c3aed", boxPadX: 10, boxRadius: 16 },
  position: { centerYRatio: 0.64, maxWidthRatio: 0.86 },
  safeZone: { ...SAFE },
  clearCenterYRatio: 0.58,
  text: { case: "as_typed", punctuation: "strip" },
  limits: { maxWords: 5, maxChars: 28, maxDurationMs: 2800, idealChars: 18 },
  animation: { kind: "none", durationMs: 0 },
};

/**
 * Plain subtitles on a dark box, punctuation kept. Its limits are the ones the chunker used before templates
 * existed (7 words, 32 characters, 3 s), so projects that never chose a template keep their captions.
 */
const subtitle: Template = {
  id: "subtitle",
  name: "Subtitle",
  font: { family: "inter", weight: 600, px: 54, minPx: 32 },
  lineHeight: 1.25,
  fill: "#ffffff",
  stroke: "#000000",
  strokePx: 0,
  box: { enabled: true, fill: "#000000b3", padX: 28, padY: 16, radius: 18 },
  activeWord: { mode: "none", fill: "#ffffff", boxFill: "#000000", boxPadX: 0, boxRadius: 0 },
  position: { centerYRatio: 0.72, maxWidthRatio: 0.88 },
  safeZone: { ...SAFE },
  clearCenterYRatio: 0.6,
  text: { case: "as_typed", punctuation: "keep" },
  limits: { maxWords: 7, maxChars: 32, maxDurationMs: 3000, idealChars: 20 },
  animation: { kind: "none", durationMs: 0 },
};

/** Tall condensed capitals, a thick black outline, three words at most; the spoken word turns orange. */
const impactStack: Template = {
  id: "impact-stack",
  name: "Impact Stack",
  font: { family: "anton", weight: 400, px: 100, minPx: 48 },
  lineHeight: 1.14,
  fill: "#ffffff",
  stroke: "#000000",
  strokePx: 14,
  box: { enabled: false, fill: "#000000b3", padX: 0, padY: 0, radius: 0 },
  activeWord: { mode: "color", fill: "#ff5a1f", boxFill: "#000000", boxPadX: 0, boxRadius: 0 },
  position: { centerYRatio: 0.6, maxWidthRatio: 0.86 },
  safeZone: { ...SAFE },
  clearCenterYRatio: 0.56,
  text: { case: "upper", punctuation: "strip" },
  limits: { maxWords: 3, maxChars: 18, maxDurationMs: 2000, idealChars: 12 },
  animation: { kind: "pop", durationMs: 120 },
};

/** A magazine serif as typed, softly outlined; the spoken word sits on a warm highlight and the caption fades in. */
const editorialSerif: Template = {
  id: "editorial-serif",
  name: "Editorial Serif",
  font: { family: "dm-serif-display", weight: 400, px: 78, minPx: 40 },
  lineHeight: 1.2,
  fill: "#ffffff",
  stroke: "#000000",
  strokePx: 8,
  box: { enabled: false, fill: "#000000b3", padX: 0, padY: 0, radius: 0 },
  activeWord: { mode: "box", fill: "#1a1208", boxFill: "#f5c76b", boxPadX: 8, boxRadius: 6 },
  position: { centerYRatio: 0.66, maxWidthRatio: 0.84 },
  safeZone: { ...SAFE },
  clearCenterYRatio: 0.59,
  text: { case: "as_typed", punctuation: "trim_end" },
  limits: { maxWords: 6, maxChars: 30, maxDurationMs: 2800, idealChars: 20 },
  animation: { kind: "fade", durationMs: 200 },
};

/** The Reelwright accent: a lime bar behind the spoken word, dark text on it, clean sans around it. */
const limeBar: Template = {
  id: "lime-bar",
  name: "Lime Bar",
  font: { family: "space-grotesk", weight: 700, px: 78, minPx: 40 },
  lineHeight: 1.25,
  fill: "#ffffff",
  stroke: "#000000",
  strokePx: 12,
  box: { enabled: false, fill: "#000000b3", padX: 0, padY: 0, radius: 0 },
  activeWord: { mode: "box", fill: "#0b0b0b", boxFill: "#c8f53c", boxPadX: 10, boxRadius: 8 },
  position: { centerYRatio: 0.63, maxWidthRatio: 0.86 },
  safeZone: { ...SAFE },
  clearCenterYRatio: 0.58,
  text: { case: "as_typed", punctuation: "strip" },
  limits: { maxWords: 5, maxChars: 26, maxDurationMs: 2600, idealChars: 18 },
  animation: { kind: "none", durationMs: 0 },
};

/** Lower-case monospace on a dark panel, like a terminal; the spoken word is green. */
const typewriter: Template = {
  id: "typewriter",
  name: "Typewriter",
  font: { family: "space-mono", weight: 700, px: 56, minPx: 32 },
  lineHeight: 1.3,
  fill: "#f2f2f2",
  stroke: "#000000",
  strokePx: 0,
  box: { enabled: true, fill: "#0d0d0de6", padX: 30, padY: 18, radius: 6 },
  activeWord: { mode: "color", fill: "#7dff8a", boxFill: "#000000", boxPadX: 0, boxRadius: 0 },
  position: { centerYRatio: 0.7, maxWidthRatio: 0.88 },
  safeZone: { ...SAFE },
  clearCenterYRatio: 0.59,
  text: { case: "lower", punctuation: "trim_end" },
  limits: { maxWords: 6, maxChars: 30, maxDurationMs: 3000, idealChars: 20 },
  animation: { kind: "none", durationMs: 0 },
};

/** Big brush lettering in yellow with a black outline; the spoken word flashes white. */
const handMarker: Template = {
  id: "hand-marker",
  name: "Hand Marker",
  font: { family: "caveat-brush", weight: 400, px: 108, minPx: 52 },
  lineHeight: 1.05,
  fill: "#ffe14d",
  stroke: "#000000",
  strokePx: 14,
  box: { enabled: false, fill: "#000000b3", padX: 0, padY: 0, radius: 0 },
  activeWord: { mode: "color", fill: "#ffffff", boxFill: "#000000", boxPadX: 0, boxRadius: 0 },
  position: { centerYRatio: 0.6, maxWidthRatio: 0.86 },
  safeZone: { ...SAFE },
  clearCenterYRatio: 0.57,
  text: { case: "as_typed", punctuation: "strip" },
  limits: { maxWords: 4, maxChars: 22, maxDurationMs: 2400, idealChars: 14 },
  animation: { kind: "pop", durationMs: 160 },
};

export const TEMPLATES: readonly Template[] = deepFreeze([firstPop, boxedWord, subtitle, impactStack, editorialSerif, limeBar, typewriter, handMarker]);

/** Used when a project has not chosen a template, or names one that does not exist. */
export const DEFAULT_TEMPLATE_ID = "subtitle";

export const templateById = (id: unknown): Template | undefined => TEMPLATES.find((t) => t.id === id);
