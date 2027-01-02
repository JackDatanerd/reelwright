import { placementFor, type Template } from "@reelwright/templates";

// Session 7: where the words of a caption go. Pure: all measuring goes through `measure`, so the same
// numbers come out in the browser, in Node (export, Session 8) and in tests with a fixed-width "font".

/** Output frame in pixels. Everything is drawn in these units, then the canvas is scaled for display. */
export const OUTPUT_SIZE = { width: 1080, height: 1920 } as const;
export interface Size { width: number; height: number }

/** What the renderer needs of a caption. core's Caption fits it; the renderer does not import core. */
/** A word's own look, on top of the template's. */
export interface RenderLook { color?: string; bg?: string; scale?: number; bold?: boolean; italic?: boolean; underline?: boolean }
export interface RenderWord { text: string; start: number; end: number; emphasis?: boolean; look?: RenderLook | undefined; /** This word begins a new line (titles). */ newLine?: boolean }
/** The weight of a bold word. A family without it gives its heaviest. */
export const BOLD_WEIGHT = 900;
export interface RenderCaption { words: readonly RenderWord[]; start: number; end: number }

/** Measures `text` in pixels at a font size, in the template's weight unless another is given. */
export type Measure = (text: string, fontPx: number, weight?: number) => number;

export interface WordPlacement {
  /** Index into the caption's words, so the active word can be found. */
  index: number;
  text: string;
  /** Left edge. */
  x: number;
  width: number;
}
export interface LinePlacement { /** Vertical centre of the line. */ y: number; width: number; /** Taller than `step` when a word in it is larger. */ height: number; words: WordPlacement[] }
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
  /** The block before it is turned; the same as `block` when there is no rotation. The words are placed in it. */
  frame: Block;
}

const EMPTY_BLOCK: Block = { left: 0, top: 0, right: 0, bottom: 0 };

/**
 * Lay out the words (already case- and punctuation-adjusted; "" means not shown).
 * Greedy wrap, centred. A word wider than a line shrinks the whole caption; so does a block taller than the
 * safe zone allows. Never smaller than the template's minPx: a word still too wide then is cut across lines rather than
 * off the picture. The block is then moved inside the safe zone, as close to the wanted place as it can (placementFor).
 * A turned block is held in the zone by the upright rectangle around it. Letter spacing and the lean of italics are
 * added here, so `measure` only ever measures plain text.
 */
export function layoutCaption(plain: Measure, texts: readonly string[], size: Size, t: Template, said: readonly RenderWord[] = []): CaptionLayout {
  const spacing = t.letterSpacing ?? 0;
  const measure: Measure = spacing === 0 ? plain : (text, px, weight) => plain(text, px, weight) + spacing * graphemes(text).length;
  const turn = ((t.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(turn));
  const sin = Math.abs(Math.sin(turn));
  // A word shown as nothing (only punctuation) still passes on its line break.
  let broke_ = false;
  const items = texts.flatMap((text, index) => {
    broke_ ||= said[index]?.newLine === true;
    if (text === "") return [];
    const newLine = broke_;
    broke_ = false;
    const look = said[index]?.look;
    return [{ text, index, newLine, scale: look?.scale ?? 1, weight: look?.bold ? BOLD_WEIGHT : undefined }];
  });
  if (items.length === 0) return { fontPx: t.font.px, step: t.font.px * t.lineHeight, lines: [], block: EMPTY_BLOCK, frame: EMPTY_BLOCK, overflow: false, brokenWord: false };

  const { cx, cy, w: maxW, zone } = placementFor(t, size);
  const maxBlockW = Math.min(size.width * maxW, size.width * (1 - zone.left - zone.right));
  // The box behind the word being spoken sticks out sideways by its padding; that room is part of the block,
  // so a boxed word at the start or end of a line still stays inside the safe zone.
  const wordBoxPadX = t.activeWord.mode === "box" ? t.activeWord.boxPadX : 0;
  const leans = items.filter((w) => t.italic || said[w.index]?.look?.italic);
  const lean = leans.length ? (ITALIC_SKEW * t.font.px * Math.max(...leans.map((w) => w.scale))) / 2 : 0;
  const padX = Math.max(t.box.enabled ? t.box.padX : t.strokePx / 2, wordBoxPadX) + lean;
  const padY = t.box.enabled ? t.box.padY : t.strokePx / 2;
  const maxTextW = Math.max(1, maxBlockW - 2 * padX);
  const availH = size.height * (1 - zone.top - zone.bottom);

  type Item = (typeof items)[number];
  const wide = (w: Item, text: string, px: number) => measure(text, px * w.scale, w.weight);
  let fontPx = t.font.px;
  const widest = Math.max(...items.map((w) => wide(w, w.text, fontPx)));
  if (widest > maxTextW) fontPx = Math.max(t.font.minPx, Math.floor((fontPx * maxTextW) / widest));

  const wrap = (px: number) => {
    const space = measure(" ", px);
    const rows: Array<{ words: Array<{ index: number; text: string; width: number; scale: number }>; width: number }> = [];
    let row: (typeof rows)[number] | null = null;
    let broke = false;
    const pieces = items.flatMap((w) => {
      if (px > t.font.minPx || wide(w, w.text, px) <= maxTextW) return [w];
      broke = true;
      return cutToFit((text, at) => wide(w, text, at), w.text, px, maxTextW).map((text, i) => ({ ...w, text, newLine: i === 0 && w.newLine }));
    });
    for (const w of pieces) {
      const word = { index: w.index, text: w.text, width: wide(w, w.text, px), scale: w.scale };
      if (row !== null && !w.newLine && row.width + space + word.width <= maxTextW) { row.words.push(word); row.width += space + word.width; }
      else { row = { words: [word], width: word.width }; rows.push(row); }
    }
    const step = px * t.lineHeight;
    // A line holding a larger word is as much taller.
    const heights = rows.map((r) => step * Math.max(1, ...r.words.map((x) => x.scale)));
    return { rows, space, step, broke, heights, height: heights.reduce((a, b) => a + b, 0) };
  };

  let w = wrap(fontPx);
  const availW = size.width * (1 - zone.left - zone.right);
  /** Width and height of the upright rectangle around the block once turned. */
  const around = (bw: number, bh: number) => ({ w: bw * cos + bh * sin, h: bw * sin + bh * cos });
  const tooBig = () => {
    const a = around(Math.max(...w.rows.map((r) => r.width)) + 2 * padX, w.height + 2 * padY);
    return a.h > availH || (turn !== 0 && a.w > availW + 0.5);
  };
  while (tooBig() && fontPx > t.font.minPx) {
    fontPx = Math.max(t.font.minPx, Math.floor(fontPx * 0.92));
    w = wrap(fontPx);
  }

  const textW = Math.max(...w.rows.map((r) => r.width));
  const blockW = textW + 2 * padX;
  const blockH = w.height + 2 * padY;
  const outer = around(blockW, blockH);
  const minTop = size.height * zone.top;
  const maxTop = size.height * (1 - zone.bottom) - outer.h;
  const wanted = size.height * cy - outer.h / 2;
  const outerTop = maxTop >= minTop ? Math.min(maxTop, Math.max(minTop, wanted)) : minTop;
  // Held inside the left and right margins. With even margins and no placed box this is exactly centred.
  const minLeft = size.width * zone.left;
  const maxLeft = size.width * (1 - zone.right) - outer.w;
  const outerLeft = maxLeft >= minLeft ? Math.min(maxLeft, Math.max(minLeft, size.width * cx - outer.w / 2)) : minLeft;
  const centreX = outerLeft + outer.w / 2;
  const left = centreX - blockW / 2;
  const top = outerTop + outer.h / 2 - blockH / 2;
  const rtl = isRightToLeft(items.map((i) => i.text));

  let down = top + padY;
  const lines: LinePlacement[] = w.rows.map((r, i) => {
    const height = w.heights[i]!;
    const y = down + height / 2;
    down += height;
    let x = t.align === "left" ? left + padX : t.align === "right" ? left + blockW - padX - r.width : centreX - r.width / 2;
    const words = visualOrder(r.words, rtl).map((it) => {
      const p = { index: it.index, text: it.text, x, width: it.width };
      x += it.width + w.space;
      return p;
    });
    return { y, width: r.width, height, words };
  });
  const overflow = outer.w > maxBlockW + 0.5 && turn === 0 ? true : outer.h > availH + 0.5 || outer.w > availW + 0.5;
  return {
    fontPx, step: w.step, lines, overflow, brokenWord: w.broke,
    block: { left: outerLeft, top: outerTop, right: outerLeft + outer.w, bottom: outerTop + outer.h },
    frame: { left, top, right: left + blockW, bottom: top + blockH },
  };
}

/** How far italic letters lean, as a share of their height. Done with a skew, so preview and export lean alike. */
export const ITALIC_SKEW = 0.2;

const RTL_LETTER = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u;
const ANY_LETTER = /\p{L}/u;

/** Which way a word reads, from its first letter; null for numbers and signs, which go with their neighbours. */
export function wordDirection(text: string): "rtl" | "ltr" | null {
  for (const ch of text) if (ANY_LETTER.test(ch)) return RTL_LETTER.test(ch) ? "rtl" : "ltr";
  return null;
}

/** A caption reads the way its first word with a letter does. */
export function isRightToLeft(texts: readonly string[]): boolean {
  for (const text of texts) {
    const d = wordDirection(text);
    if (d !== null) return d === "rtl";
  }
  return false;
}

/**
 * The words of one line from left to right on screen. In a right-to-left caption the line is mirrored, and each run
 * of words going the other way (an English name, a number beside it) keeps its own order; and the same the other way
 * round for a few right-to-left words in a left-to-right line.
 */
export function visualOrder<W extends { text: string }>(words: readonly W[], rtl: boolean): W[] {
  const base = rtl ? "rtl" : "ltr";
  const dirs = words.map((w) => wordDirection(w.text) ?? (rtl && /\d/u.test(w.text) ? "ltr" : null));
  // A word with no direction goes with a run only when the run continues on the other side of it.
  const settled = dirs.map((d, i) => {
    if (d !== null) return d;
    const before = dirs.slice(0, i).reverse().find((x) => x !== null) ?? base;
    const after = dirs.slice(i + 1).find((x) => x !== null) ?? base;
    return before === after ? before : base;
  });
  const runs: W[][] = [];
  words.forEach((w, i) => {
    if (i > 0 && settled[i] === settled[i - 1] && settled[i] !== base) runs[runs.length - 1]!.push(w);
    else runs.push([w]);
  });
  return (rtl ? runs.reverse() : runs.map((run) => [...run].reverse())).flat();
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

export interface Paint { alpha: number; scale: number; /** Pixels below its place. */ dy?: number }

const SLIDE_PX = 60;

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
  if (a.kind === "slide") return { alpha: Math.min(1, p * 2), scale: 1, dy: SLIDE_PX * (1 - p) ** 3 };
  if (a.kind === "zoom") return { alpha: Math.min(1, p * 4), scale: 1 + 0.3 * (1 - p) ** 3 };
  if (a.kind === "reveal") return { alpha: 1, scale: 1 };
  return { alpha: Math.min(1, p * 4), scale: 0.7 + 0.3 * easeOutBack(p) };
}
