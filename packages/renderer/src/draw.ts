import { cssFont, displayWords, placementFor, type Template } from "@reelwright/templates";
import { OUTPUT_SIZE, activeWordIndex, animationAt, layoutCaption, stressScale, STRESS_POP, type CaptionLayout, type Measure, type RenderCaption, type Size } from "./layout";

// Session 6 made this the one caption renderer; Session 7 gives it a template to draw with.
// Preview draws with it on a canvas in the browser; Session 8 export calls the same functions with a canvas in Node.

/** The part of CanvasRenderingContext2D the renderer uses. The browser's context and @napi-rs/canvas both fit. */
export interface Ctx2D {
  font: string;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineJoin: string;
  textAlign: string;
  textBaseline: string;
  globalAlpha: number;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void;
  closePath(): void;
  fill(): void;
  fillText(text: string, x: number, y: number): void;
  strokeText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
}

/** "#rrggbb" / "#rrggbbaa" as an rgba() string every canvas understands. */
export function cssColor(hex: string): string {
  const h = hex.replace("#", "");
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
  const a = h.length === 8 ? Math.round((n(6) / 255) * 1000) / 1000 : 1;
  return `rgba(${n(0)},${n(2)},${n(4)},${a})`;
}

function roundRect(ctx: Ctx2D, x: number, y: number, w: number, h: number, radius: number): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Keep something centred at `centre`, `half` wide each way, inside lo..hi while it is scaled up: the scale is limited to
 * what fits, and the centre shifts just enough.
 */
function held(centre: number, half: number, scale: number, lo: number, hi: number): { scale: number; shift: number } {
  const s = Math.min(scale, Math.max(1, (hi - lo) / (2 * half)));
  const from = centre - s * half;
  const to = centre + s * half;
  return { scale: s, shift: from < lo ? lo - from : to > hi ? hi - to : 0 };
}

/**
 * A string that changes exactly when what is on screen would change: the words as shown, the template choice,
 * the word being spoken, and (only while it runs) the animation frame. Preview redraws when it changes.
 */
export function paintKey(caption: RenderCaption | null, t: Template, timeMs: number, opts: DrawOptions = {}): string {
  if (caption === null) return "";
  const elapsed = timeMs - caption.start;
  const animating = !opts.settled && t.animation.kind !== "none" && elapsed < t.animation.durationMs;
  const active = t.activeWord.mode === "none" ? -1 : activeWordIndex(caption.words, timeMs);
  const marks = caption.words.map((w) => (w.emphasis ? 1 : 0)).join("");
  const popping = t.emphasis?.pop ? caption.words.map((w) => (w.emphasis && timeMs > w.start && timeMs - w.start < STRESS_POP.durationMs ? Math.floor((timeMs - w.start) / 16) : "-")).join(",") : "-";
  return [t.id, t.font.family, t.fill, t.stroke, t.box.fill, t.activeWord.fill, t.activeWord.boxFill, marks, t.emphasis?.fill ?? "-", popping, t.text.case, t.text.punctuation, t.position.centerXRatio ?? "-", t.position.centerYRatio, t.position.maxWidthRatio, caption.start, caption.words.map((w) => w.text).join(" "), active, animating ? Math.floor(Math.max(0, elapsed) / 16) : "-", opts.settled ? "s" : "-"].join("|");
}

export interface DrawOptions {
  /** Show the caption as it looks once its entrance is over: a paused preview must never be an empty first frame. */
  settled?: boolean;
}

/**
 * Clear the frame and draw one caption (or nothing, for null) as it looks at `timeMs` on the timeline.
 * Always clears first, so a canvas shown over a video never keeps the previous caption.
 */
export function drawCaption(ctx: Ctx2D, caption: RenderCaption | null, size: Size, t: Template, timeMs: number = caption?.start ?? 0, opts: DrawOptions = {}): CaptionLayout {
  ctx.clearRect(0, 0, size.width, size.height);
  const none = (): CaptionLayout => layoutCaption(() => 0, [], size, t);
  if (caption === null) return none();

  const texts = displayWords(caption.words.map((w) => w.text), t.text);
  const layout = layoutCaption((text, px) => { ctx.font = cssFont(t.font.family, t.font.weight, px); return ctx.measureText(text).width; }, texts, size, t);
  if (layout.lines.length === 0) return layout;

  const paint = opts.settled ? { alpha: 1, scale: 1 } : animationAt(t.animation, timeMs - caption.start);
  const active = t.activeWord.mode === "none" ? -1 : activeWordIndex(caption.words, timeMs);
  const { block } = layout;

  ctx.save();
  ctx.globalAlpha = paint.alpha;
  if (paint.scale !== 1) {
    const cx = (block.left + block.right) / 2;
    const cy = (block.top + block.bottom) / 2;
    ctx.translate(cx, cy);
    ctx.scale(paint.scale, paint.scale);
    ctx.translate(-cx, -cy);
  }
  if (t.box.enabled) {
    ctx.fillStyle = cssColor(t.box.fill);
    roundRect(ctx, block.left, block.top, block.right - block.left, block.bottom - block.top, t.box.radius);
    ctx.fill();
  }

  ctx.font = cssFont(t.font.family, t.font.weight, layout.fontPx);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  // A word popping on stress grows over its neighbours, so it is painted after all of them; and it grows inwards from
  // an edge of the safe zone, never past it.
  const { zone } = placementFor(t, size);
  const words = layout.lines.flatMap((line) => line.words.map((w) => {
    const word = caption.words[w.index]!;
    return { w, y: line.y, word, scale: word.emphasis && t.emphasis?.pop ? stressScale(timeMs - word.start) : 1 };
  }));
  for (const { w, y, word, scale } of [...words.filter((x) => x.scale === 1), ...words.filter((x) => x.scale !== 1)]) {
    const isActive = w.index === active;
    const boxed = isActive && t.activeWord.mode === "box";
    if (scale !== 1) {
      const cx = w.x + w.width / 2;
      const halfW = w.width / 2 + Math.max(t.strokePx / 2, boxed ? t.activeWord.boxPadX : 0);
      const across = held(cx, halfW, scale, size.width * zone.left, size.width * (1 - zone.right));
      const down = held(y, layout.step / 2, across.scale, size.height * zone.top, size.height * (1 - zone.bottom));
      ctx.save();
      ctx.translate(cx + across.shift, y + down.shift);
      ctx.scale(across.scale, across.scale);
      ctx.translate(-cx, -y);
    }
    if (boxed) {
      ctx.fillStyle = cssColor(t.activeWord.boxFill);
      const h = layout.step * 0.92;
      roundRect(ctx, w.x - t.activeWord.boxPadX, y - h / 2, w.width + 2 * t.activeWord.boxPadX, h, t.activeWord.boxRadius);
      ctx.fill();
    }
    // The boxed word gets no outline: a dark outline inside a coloured box looks dirty.
    if (t.strokePx > 0 && !boxed) {
      ctx.lineWidth = t.strokePx;
      ctx.strokeStyle = cssColor(t.stroke);
      ctx.strokeText(w.text, w.x, y);
    }
    const marked = word.emphasis && !boxed ? t.emphasis?.fill : null;
    ctx.fillStyle = cssColor(marked ?? (isActive && t.activeWord.mode !== "none" ? t.activeWord.fill : t.fill));
    ctx.fillText(w.text, w.x, y);
    if (scale !== 1) ctx.restore();
  }
  ctx.restore();
  return layout;
}

/**
 * Session 16: the widest and the tallest block any of these captions takes with this template (the caption box and the
 * safe-zone checks need the worst case, not the caption that happens to be on screen). Pure; `measure` is the same one
 * the drawing uses. null when no caption shows any word.
 */
export function worstBlock(measure: Measure, captions: readonly RenderCaption[], size: Size, t: Template): { width: number; height: number; /** Some word is split across lines. */ broken?: true } | null {
  let broken = false;
  let width = 0;
  let height = 0;
  for (const c of captions) {
    const texts = displayWords(c.words.map((w) => w.text), t.text);
    const l = layoutCaption(measure, texts, size, t);
    if (l.lines.length === 0) continue;
    broken ||= l.brokenWord;
    width = Math.max(width, l.block.right - l.block.left);
    height = Math.max(height, l.block.bottom - l.block.top);
  }
  return width > 0 ? { width, height, ...(broken ? { broken: true as const } : {}) } : null;
}
