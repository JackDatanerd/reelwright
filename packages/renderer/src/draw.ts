import { cssFont, displayWords, placementFor, type Template } from "@reelwright/templates";
import { OUTPUT_SIZE, ITALIC_SKEW, activeWordIndex, animationAt, layoutCaption, stressScale, wordDirection, BOLD_WEIGHT, STRESS_POP, type CaptionLayout, type Measure, type RenderCaption, type Size } from "./layout";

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
  letterSpacing?: string;
  direction?: string;
  shadowColor?: string;
  shadowBlur?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
  rotate(radians: number): void;
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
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
 * A string that changes exactly when what is on screen would change: the words as shown, the whole look, the word
 * being spoken, and (only while it runs) the animation frame. Preview redraws when it changes.
 */
export function paintKey(caption: RenderCaption | null, t: Template, timeMs: number, opts: DrawOptions = {}): string {
  if (caption === null) return "";
  const elapsed = timeMs - caption.start;
  const reveals = t.animation.kind === "reveal";
  const animating = !opts.settled && t.animation.kind !== "none" && !reveals && elapsed < t.animation.durationMs;
  const active = t.activeWord.mode === "none" ? -1 : activeWordIndex(caption.words, timeMs);
  const spoken = reveals && !opts.settled ? activeWordIndex(caption.words, timeMs) : "-";
  const marks = caption.words.map((w) => `${w.emphasis ? 1 : 0}${w.look ? JSON.stringify(w.look) : ""}${w.newLine ? "n" : ""}`).join("");
  const popping = t.emphasis?.pop ? caption.words.map((w) => (w.emphasis && timeMs > w.start && timeMs - w.start < STRESS_POP.durationMs ? Math.floor((timeMs - w.start) / 16) : "-")).join(",") : "-";
  return [JSON.stringify(t), marks, popping, caption.start, caption.words.map((w) => w.text).join(" "), active, spoken, animating ? Math.floor(Math.max(0, elapsed) / 16) : "-", opts.settled ? "s" : "-"].join("|");
}

export interface DrawOptions {
  /** Draw over what is already on the canvas instead of clearing it first. */
  over?: boolean;
  /** Show the caption as it looks once its entrance is over: a paused preview must never be an empty first frame. */
  settled?: boolean;
}

/**
 * Clear the frame and draw one caption (or nothing, for null) as it looks at `timeMs` on the timeline.
 * Always clears first, so a canvas shown over a video never keeps the previous caption.
 */
export function drawCaption(ctx: Ctx2D, caption: RenderCaption | null, size: Size, t: Template, timeMs: number = caption?.start ?? 0, opts: DrawOptions = {}): CaptionLayout {
  if (!opts.over) ctx.clearRect(0, 0, size.width, size.height);
  const none = (): CaptionLayout => layoutCaption(() => 0, [], size, t);
  if (caption === null) return none();

  const texts = displayWords(caption.words.map((w) => w.text), t.text);
  ctx.letterSpacing = "0px"; // the layout adds the spacing itself
  const layout = layoutCaption((text, px, weight) => { ctx.font = cssFont(t.font.family, weight ?? t.font.weight, px); return ctx.measureText(text).width; }, texts, size, t, caption.words);
  if (layout.lines.length === 0) return layout;

  const paint = opts.settled ? { alpha: 1, scale: 1, dy: 0 } : animationAt(t.animation, timeMs - caption.start);
  const active = t.activeWord.mode === "none" ? -1 : activeWordIndex(caption.words, timeMs);
  // "Reveal" shows the words spoken so far; the others keep their place, so nothing jumps.
  const shownUpTo = t.animation.kind === "reveal" && !opts.settled ? activeWordIndex(caption.words, timeMs) : Infinity;
  const { frame } = layout;
  const midX = (frame.left + frame.right) / 2;
  const midY = (frame.top + frame.bottom) / 2;

  ctx.save();
  ctx.globalAlpha = paint.alpha;
  if (paint.dy) ctx.translate(0, paint.dy);
  if (paint.scale !== 1 || t.rotation) {
    ctx.translate(midX, midY);
    if (t.rotation) ctx.rotate((t.rotation * Math.PI) / 180);
    if (paint.scale !== 1) ctx.scale(paint.scale, paint.scale);
    ctx.translate(-midX, -midY);
  }
  if (t.box.enabled) {
    ctx.fillStyle = cssColor(t.box.fill);
    roundRect(ctx, frame.left, frame.top, frame.right - frame.left, frame.bottom - frame.top, t.box.radius);
    ctx.fill();
  }

  ctx.letterSpacing = `${t.letterSpacing ?? 0}px`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  // A word popping on stress grows over its neighbours, so it is painted after all of them; and it grows inwards from
  // an edge of the safe zone, never past it.
  const { zone } = placementFor(t, size);
  const words = layout.lines.flatMap((line) => line.words.map((w) => {
    const word = caption.words[w.index]!;
    return { w, y: line.y, height: line.height, word, scale: word.emphasis && t.emphasis?.pop ? stressScale(timeMs - word.start) : 1 };
  })).filter((x) => x.w.index <= shownUpTo);
  const ordered = [...words.filter((x) => x.scale === 1), ...words.filter((x) => x.scale !== 1)];
  // With a shadow, a first pass casts every word's shadow, so none falls on top of a neighbour.
  for (const casting of t.shadow ? [true, false] : [false]) {
    for (const { w, y, height, word, scale } of ordered) {
      const own = word.look;
      const px = layout.fontPx * (own?.scale ?? 1);
      const isActive = w.index === active;
      const boxed = isActive && t.activeWord.mode === "box";
      const cx = w.x + w.width / 2;
      ctx.save();
      if (casting) {
        ctx.shadowColor = cssColor(t.shadow!.color);
        ctx.shadowBlur = t.shadow!.blur;
        ctx.shadowOffsetX = t.shadow!.x;
        ctx.shadowOffsetY = t.shadow!.y;
      }
      if (scale !== 1) {
        const halfW = w.width / 2 + Math.max(t.strokePx / 2, boxed ? t.activeWord.boxPadX : 0);
        // In a turned block the edges of the frame are not these lines, so the word simply grows where it is.
        const across = t.rotation ? { scale, shift: 0 } : held(cx, halfW, scale, size.width * zone.left, size.width * (1 - zone.right));
        const down = t.rotation ? across : held(y, height / 2, across.scale, size.height * zone.top, size.height * (1 - zone.bottom));
        ctx.translate(cx + across.shift, y + down.shift);
        ctx.scale(across.scale, across.scale);
        ctx.translate(-cx, -y);
      }
      if (boxed) {
        ctx.fillStyle = cssColor(t.activeWord.boxFill);
        const h = height * 0.92;
        roundRect(ctx, w.x - t.activeWord.boxPadX, y - h / 2, w.width + 2 * t.activeWord.boxPadX, h, t.activeWord.boxRadius);
        ctx.fill();
      }
      if (own?.bg && !boxed) {
        const pad = px * 0.1;
        ctx.fillStyle = cssColor(own.bg);
        roundRect(ctx, w.x - pad, y - px * 0.6, w.width + 2 * pad, px * 1.2, px * 0.18);
        ctx.fill();
      }
      ctx.font = cssFont(t.font.family, own?.bold ? BOLD_WEIGHT : t.font.weight, px);
      if (t.italic || own?.italic) {
        ctx.translate(cx, y);
        ctx.transform(1, 0, -ITALIC_SKEW, 1, 0, 0);
        ctx.translate(-cx, -y);
      }
      ctx.direction = wordDirection(w.text) === "rtl" ? "rtl" : "ltr";
      const marked = word.emphasis && !boxed ? t.emphasis?.fill : null;
      // A word's own colour wins, except while it is spoken in a look that shows that by colour.
      const speaking = isActive && t.activeWord.mode !== "none";
      const ink = cssColor(speaking && (boxed || own?.color) ? t.activeWord.fill : own?.color ?? marked ?? (speaking ? t.activeWord.fill : t.fill));
      // The boxed word gets no outline: a dark outline inside a coloured box looks dirty.
      const outlined = t.strokePx > 0 && !boxed;
      const line = t.underline || own?.underline ? { x: w.x, y: y + px * 0.4, width: Math.max(1, w.width - (t.letterSpacing ?? 0)), height: Math.max(3, px * 0.08) } : null;
      if (outlined) {
        ctx.lineWidth = t.strokePx;
        ctx.strokeStyle = cssColor(t.stroke);
        ctx.strokeText(w.text, w.x, y);
        if (line) {
          ctx.fillStyle = cssColor(t.stroke);
          const edge = t.strokePx / 2;
          roundRect(ctx, line.x - edge, line.y - edge, line.width + 2 * edge, line.height + 2 * edge, edge);
          ctx.fill();
        }
      }
      ctx.fillStyle = ink;
      ctx.fillText(w.text, w.x, y);
      if (line) {
        roundRect(ctx, line.x, line.y, line.width, line.height, 0);
        ctx.fill();
      }
      ctx.restore();
    }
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
    const l = layoutCaption(measure, texts, size, t, c.words);
    if (l.lines.length === 0) continue;
    broken ||= l.brokenWord;
    width = Math.max(width, l.block.right - l.block.left);
    height = Math.max(height, l.block.bottom - l.block.top);
  }
  return width > 0 ? { width, height, ...(broken ? { broken: true as const } : {}) } : null;
}

/** A title on screen, with the look it is drawn with. */
export interface RenderTitle { start: number; end: number; words: ReadonlyArray<{ text: string; newLine?: boolean }>; template: Template }

const asCaption = (t: RenderTitle): RenderCaption => ({ start: t.start, end: t.end, words: t.words.map((w) => ({ text: w.text, start: t.start, end: t.end, ...(w.newLine ? { newLine: true } : {}) })) });
export const titlesAt = (titles: readonly RenderTitle[], timeMs: number): RenderTitle[] => titles.filter((t) => timeMs >= t.start && timeMs < t.end);

/** Changes exactly when what the titles show would change. "" when none is on screen. */
export function titlesKey(titles: readonly RenderTitle[], timeMs: number, opts: DrawOptions = {}): string {
  return titlesAt(titles, timeMs).map((t) => paintKey(asCaption(t), t.template, timeMs, opts)).join("\n");
}

/** Draw the titles on screen at `timeMs` over whatever is there (the captions). */
export function drawTitles(ctx: Ctx2D, titles: readonly RenderTitle[], size: Size, timeMs: number, opts: DrawOptions = {}): void {
  for (const t of titlesAt(titles, timeMs)) drawCaption(ctx, asCaption(t), size, t.template, timeMs, { ...opts, over: true });
}
