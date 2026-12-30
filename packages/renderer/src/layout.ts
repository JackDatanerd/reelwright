import { placementFor, type Template } from "@reelwright/templates";

// Session 7: where the words of a caption go. Pure: all measuring goes through `measure`, so the same
// numbers come out in the browser, in Node (export, Session 8) and in tests with a fixed-width "font".

/** Output frame in pixels. Everything is drawn in these units, then the canvas is scaled for display. */
export const OUTPUT_SIZE = { width: 1080, height: 1920 } as const;
export interface Size { width: number; height: number }

/** What the renderer needs of a caption. core's Caption fits it; the renderer does not import core. */
export interface RenderWord { text: string; start: number; end: number; emphasis?: boolean }
export interface RenderCaption { words: readonly RenderWord[]; start: number; end: number }

/** Measures `text` in pixels at a font size. */
export type Measure = (text: string, fontPx: number) => number;

export interface WordPlacement {
  /** Index into the caption's words, so the active word can be found. */
  index: number;
  text: string;
  /** Left edge. */
  x: number;
  width: number;
}
export interface LinePlacement { /** Vertical centre of the line. */ y: number; width: number; words: WordPlacement[] }
export interface Block { left: number; top: number; right: number; bottom: number }
export interface CaptionLayout {
  fontPx: number;
  /** Distance between line centres. */
  step: number;
  lines: LinePlacement[];
  /** Everything that is painted for the caption: the text with its outline, or the box if there is one. */
  block: Block;
  /** The text could not be made to fit the safe zone even at the smallest size. */
  overflow: boolean;
  /** A word was too long for one line even at the smallest size, so it is cut into pieces. */
  brokenWord: boolean;
}

const EMPTY_BLOCK: Block = { left: 0, top: 0, right: 0, bottom: 0 };

/**
 * Lay out the words (already case- and punctuation-adjusted; "" means not shown).
 * Greedy wrap, centred. A word wider than a line shrinks the whole caption; so does a block taller than the
 * safe zone allows. Never smaller than the template's minPx: a word still too wide then is cut across lines rather than
 * off the picture. The block is then moved inside the safe zone, as close to the wanted place as it can (placementFor).
 */
export function layoutCaption(measure: Measure, texts: readonly string[], size: Size, t: Template): CaptionLayout {
  const items = texts.map((text, index) => ({ text, index })).filter((w) => w.text !== "");
  if (items.length === 0) return { fontPx: t.font.px, step: t.font.px * t.lineHeight, lines: [], block: EMPTY_BLOCK, overflow: false, brokenWord: false };

  const { cx, cy, w: maxW, zone } = placementFor(t, size);
  const maxBlockW = Math.min(size.width * maxW, size.width * (1 - zone.left - zone.right));
  // The box behind the word being spoken sticks out sideways by its padding; that room is part of the block,
  // so a boxed word at the start or end of a line still stays inside the safe zone.
  const wordBoxPadX = t.activeWord.mode === "box" ? t.activeWord.boxPadX : 0;
  const padX = Math.max(t.box.enabled ? t.box.padX : t.strokePx / 2, wordBoxPadX);
  const padY = t.box.enabled ? t.box.padY : t.strokePx / 2;
  const maxTextW = Math.max(1, maxBlockW - 2 * padX);
  const availH = size.height * (1 - zone.top - zone.bottom);

  let fontPx = t.font.px;
  const widest = Math.max(...items.map((w) => measure(w.text, fontPx)));
  if (widest > maxTextW) fontPx = Math.max(t.font.minPx, Math.floor((fontPx * maxTextW) / widest));

  const wrap = (px: number) => {
    const space = measure(" ", px);
    const rows: Array<{ words: Array<{ index: number; text: string; width: number }>; width: number }> = [];
    let row: { words: Array<{ index: number; text: string; width: number }>; width: number } | null = null;
    let broke = false;
    const pieces = items.flatMap((w) => {
      if (px > t.font.minPx || measure(w.text, px) <= maxTextW) return [w];
      broke = true;
      return cutToFit(measure, w.text, px, maxTextW).map((text) => ({ text, index: w.index }));
    });
    for (const w of pieces) {
      const width = measure(w.text, px);
      if (row !== null && row.width + space + width <= maxTextW) { row.words.push({ ...w, width }); row.width += space + width; }
      else { row = { words: [{ ...w, width }], width }; rows.push(row); }
    }
    return { rows, space, step: px * t.lineHeight, broke };
  };

  let w = wrap(fontPx);
  while (w.rows.length * w.step + 2 * padY > availH && fontPx > t.font.minPx) {
    fontPx = Math.max(t.font.minPx, Math.floor(fontPx * 0.92));
    w = wrap(fontPx);
  }

  const textW = Math.max(...w.rows.map((r) => r.width));
  const blockW = textW + 2 * padX;
  const blockH = w.rows.length * w.step + 2 * padY;
  const minTop = size.height * zone.top;
  const maxTop = size.height * (1 - zone.bottom) - blockH;
  const wanted = size.height * cy - blockH / 2;
  const top = maxTop >= minTop ? Math.min(maxTop, Math.max(minTop, wanted)) : minTop;
  // Held inside the left and right margins. With even margins and no placed box this is exactly centred.
  const minLeft = size.width * zone.left;
  const maxLeft = size.width * (1 - zone.right) - blockW;
  const left = maxLeft >= minLeft ? Math.min(maxLeft, Math.max(minLeft, size.width * cx - blockW / 2)) : minLeft;
  const centreX = left + blockW / 2;

  const lines: LinePlacement[] = w.rows.map((r, i) => {
    let x = centreX - r.width / 2;
    const words = r.words.map((it) => {
      const p = { index: it.index, text: it.text, x, width: it.width };
      x += it.width + w.space;
      return p;
    });
    return { y: top + padY + (i + 0.5) * w.step, width: r.width, words };
  });
  const overflow = blockW > maxBlockW + 0.5 || blockH > availH + 0.5;
  return { fontPx, step: w.step, lines, block: { left, top, right: left + blockW, bottom: top + blockH }, overflow, brokenWord: w.broke };
}

/** Cut a word into the longest leading pieces that fit `max`, never splitting a letter from its accents or an emoji. */
function cutToFit(measure: Measure, text: string, px: number, max: number): string[] {
  const out: string[] = [];
  let piece = "";
  for (const g of graphemes(text)) {
    if (piece !== "" && measure(piece + g, px) > max) { out.push(piece); piece = g; }
    else piece += g;
  }
  if (piece !== "") out.push(piece);
  return out;
}
/** A string as the characters a reader sees. */
export function graphemes(text: string): string[] {
  return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (s) => s.segment);
}

/** The word being spoken: the last word that has started by `timeMs`. -1 before the first word. */
export function activeWordIndex(words: readonly { start: number }[], timeMs: number): number {
  let found = -1;
  for (let i = 0; i < words.length; i++) if (words[i]!.start <= timeMs) found = i; else break;
  return found;
}

export interface Paint { alpha: number; scale: number }

/** Session 20: "Pop on stress". */
export const STRESS_POP = { durationMs: 220, grow: 0.2 } as const;

/** How big a marked word is `elapsedMs` after it starts being spoken: 1, up, and back to 1. */
export function stressScale(elapsedMs: number): number {
  return elapsedMs <= 0 || elapsedMs >= STRESS_POP.durationMs ? 1 : 1 + STRESS_POP.grow * Math.sin((Math.PI * elapsedMs) / STRESS_POP.durationMs);
}

const easeOutBack = (p: number): number => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * (p - 1) ** 3 + c1 * (p - 1) ** 2;
};

/** How the caption looks `elapsedMs` after it appeared. Settles at alpha 1, scale 1 when the animation is over. */
export function animationAt(a: Template["animation"], elapsedMs: number): Paint {
  if (a.kind === "none" || a.durationMs <= 0) return { alpha: 1, scale: 1 };
  const p = Math.min(1, Math.max(0, elapsedMs / a.durationMs));
  if (a.kind === "fade") return { alpha: p, scale: 1 };
  return { alpha: Math.min(1, p * 4), scale: 0.7 + 0.3 * easeOutBack(p) };
}
