import { createCanvas, loadImage, GlobalFonts, type Canvas } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EMOJI_FONT, FALLBACK_FONTS, FONT_FILES, extFamily, extFile, resolveTemplate, resolveTitle, userFontFamily, type Template } from "@reelwright/templates";
import { OUTPUT_SIZE, type RenderCaption, type Size } from "./layout";
import { drawCaption, drawTitles, paintKey, titlesAt, titlesKey, type Ctx2D, type RenderTitle } from "./draw";
import { drawEndCard, type EndCard, type EndCardCtx } from "./end-card";

// Session 8: the Node side of the shared caption renderer. Export draws every frame with `drawCaption`, the very
// function the preview calls on a browser canvas; only the canvas underneath is different. Not exported from
// the package root, so the web app never bundles the native canvas module.

/** Register the bundled caption fonts with the Node canvas. Throws if one is missing or cannot be read. */
export function registerFonts(fontDir: string): void {
  const faces = [...FONT_FILES.flatMap((f) => [[f.file, f.family], [extFile(f), extFamily(f)]]), ...FALLBACK_FONTS.map((f) => [f.file, f.family]), [EMOJI_FONT.file, EMOJI_FONT.family]] as [string, string][];
  for (const [file, family] of faces) {
    if (!GlobalFonts.registerFromPath(join(fontDir, file), family)) throw new Error(`font_failed: ${file}`);
  }
}

/**
 * Register one uploaded font under the name the shared renderer asks for. Read into memory: the file is deleted with
 * the job's folder. False when the text engine cannot use it.
 */
export function registerUserFont(path: string, id: string): boolean {
  return Boolean(GlobalFonts.register(readFileSync(path), userFontFamily(`u:${id}`)));
}

/** The caption on screen at `timeMs`: start <= t < end (same rule as core's captionAt). */
export function captionAtTime<C extends { start: number; end: number }>(captions: readonly C[], timeMs: number): C | null {
  let lo = 0;
  let hi = captions.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (captions[mid]!.start <= timeMs) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (found < 0) return null;
  const c = captions[found]!;
  return timeMs < c.end ? c : null;
}

export interface CaptionFrame {
  index: number;
  timeMs: number;
  /** Straight (not premultiplied) RGBA, width x height x 4. Shared between frames that look the same: do not modify. */
  rgba: Uint8ClampedArray;
  /** Nothing is drawn in this frame. */
  blank: boolean;
}

export interface FrameOptions {
  /** Text on screen, each with its stored style. */
  titles?: ReadonlyArray<Omit<RenderTitle, "template"> & { style: unknown }>;
  captions: readonly (RenderCaption & { start: number; end: number })[];
  captionStyle: unknown;
  fps: number;
  frames: number;
  /** Time of frame k in ms; defaults to k * 1000 / fps. */
  timeOf?: (k: number) => number;
  /** The output frame (Session 17). Default 1080x1920. */
  size?: Size;
}

/**
 * One transparent caption layer frame per output frame. A frame that looks the same as the one before (same
 * `paintKey`) is not drawn again; it is the same buffer. Nothing is held between caption changes, so a minute of
 * captions costs a few hundred draws, not 1800.
 */
export function* captionFrames(o: FrameOptions): Generator<CaptionFrame> {
  const size = o.size ?? OUTPUT_SIZE;
  const { width, height } = size;
  const template: Template = resolveTemplate(o.captionStyle);
  const titles: RenderTitle[] = (o.titles ?? []).map((t) => ({ start: t.start, end: t.end, words: t.words, template: resolveTitle(t.style) }));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const blank = new Uint8ClampedArray(width * height * 4);
  let prevKey = "";
  let prev: Uint8ClampedArray = blank;
  for (let k = 0; k < o.frames; k++) {
    const timeMs = o.timeOf ? o.timeOf(k) : (k * 1000) / o.fps;
    const caption = captionAtTime(o.captions, timeMs);
    const key = `${paintKey(caption, template, timeMs)}\n${titlesKey(titles, timeMs)}`;
    if (key !== prevKey || k === 0) {
      if (caption === null && titlesAt(titles, timeMs).length === 0) prev = blank;
      else {
        drawCaption(ctx as unknown as Ctx2D, caption, size, template, timeMs); // clears the frame, also when there is no caption
        drawTitles(ctx as unknown as Ctx2D, titles, size, timeMs);
        prev = ctx.getImageData(0, 0, width, height).data; // a fresh copy each call, so it can be kept
      }
      prevKey = key;
    }
    yield { index: k, timeMs, rgba: prev, blank: prev === blank };
  }
}

/** Draw one frame from scratch, with no reuse: what the preview would show at `timeMs`. Used as the reference in tests and scripts. */
let shared: Canvas | null = null;
export function drawFrame(captions: FrameOptions["captions"], captionStyle: unknown, timeMs: number, size: Size = OUTPUT_SIZE): { rgba: Uint8ClampedArray; blank: boolean } {
  const { width, height } = size;
  const canvas = (shared ??= createCanvas(width, height));
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const ctx = canvas.getContext("2d");
  const caption = captionAtTime(captions, timeMs);
  drawCaption(ctx as unknown as Ctx2D, caption, size, resolveTemplate(captionStyle), timeMs);
  return { rgba: ctx.getImageData(0, 0, width, height).data, blank: caption === null };
}


/** Session 27: the end card as one frame of straight RGBA. `logo` is a PNG data URL; throws if it cannot be decoded. */
export async function endCardFrame(card: EndCard & { logo?: string }, size: Size = OUTPUT_SIZE): Promise<Uint8ClampedArray> {
  const canvas = createCanvas(size.width, size.height);
  const ctx = canvas.getContext("2d");
  const logo = card.logo ? await loadImage(Buffer.from(card.logo.slice(card.logo.indexOf(",") + 1), "base64")) : null;
  drawEndCard(ctx as unknown as EndCardCtx, card, size, logo);
  return ctx.getImageData(0, 0, size.width, size.height).data;
}
