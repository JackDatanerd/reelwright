import { holdInside, placementFor, touchesCovered, cssFont, type CaptionBox, type PlatformZone, type Rect, type Template } from "@reelwright/templates";
import type { Measure } from "@reelwright/renderer";

// Session 16: moving and resizing the caption block on the preview. Everything here is pure (no DOM), so the
// numbers can be tested. A box is three shares of the frame: cx, cy (its centre) and w (the widest it may be).
// It is a STYLE override: it never touches words, breaks or timing.

export const BOX_MIN_W = 0.3;
export const BOX_MAX_W = 1;
export const NUDGE = 0.01;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const r4 = (n: number): number => Math.round(n * 10000) / 10000;

/** What a drawn caption block depends on. A block measured under another placement says nothing about this one. */
export const boxKey = (t: Template): string => `${t.id} ${JSON.stringify(ownBox(t))}`;

type Placed = Pick<Template, "position" | "safeZone" | "clearCenterYRatio">;
const FRAME = { width: 1080, height: 1920 };

/** The box the template draws into on a frame of this shape: the user's own, or else the template's default. */
export function ownBox(t: Placed, frame = FRAME): CaptionBox {
  const { cx, cy, w } = placementFor(t, frame);
  return { cx, cy, w };
}

/** The frame drawn around the caption: centred on (cx, cy), `w` wide and `h` tall, as shares of the picture. */
export function frameRect(box: CaptionBox, h: number): Rect {
  return { x: box.cx - box.w / 2, y: box.cy - h / 2, w: box.w, h };
}

/** The widest a box can be: the renderer never draws past the template's side margins, so a wider box changes nothing. */
export const widestBox = (safe: Template["safeZone"]): number => Math.max(BOX_MIN_W, r4(1 - safe.left - safe.right));

/**
 * The box kept where the captions can really go, so that the frame and the text agree and every press moves something.
 * `block` is the widest and tallest caption as shares of the picture; the renderer holds it inside the template's safe
 * zone, so a centre beyond that only adds distance that has to be pressed back without anything moving.
 */
export function holdBox(box: CaptionBox, safe: Template["safeZone"], block: { width: number; height: number } | null): CaptionBox {
  const w = Math.min(box.w, widestBox(safe));
  const bw = Math.min(block?.width ?? 0, w);
  const bh = block?.height ?? 0;
  const lox = safe.left + bw / 2, loy = safe.top + bh / 2;
  return {
    cx: r4(clamp(box.cx, lox, Math.max(lox, 1 - safe.right - bw / 2))),
    cy: r4(clamp(box.cy, loy, Math.max(loy, 1 - safe.bottom - bh / 2))),
    w: r4(w),
  };
}

/** Dragging the whole frame by (dx, dy) shares of the picture. The centre stays inside the picture. */
export function moveBox(start: CaptionBox, dx: number, dy: number): CaptionBox {
  return { cx: r4(clamp(start.cx + dx, 0, 1)), cy: r4(clamp(start.cy + dy, 0, 1)), w: start.w };
}

/** Dragging the left or the right edge by dx: that edge follows the pointer, the other stays. Width stays within limits. */
export function resizeBox(start: CaptionBox, edge: "left" | "right", dx: number): CaptionBox {
  const left = start.cx - start.w / 2;
  const right = start.cx + start.w / 2;
  let nl = edge === "left" ? left + dx : left;
  let nr = edge === "right" ? right + dx : right;
  // Only the edge being dragged is held to the picture: the other one stays exactly where it is.
  if (edge === "left") nl = Math.max(0, nl); else nr = Math.min(1, nr);
  let w = clamp(nr - nl, BOX_MIN_W, BOX_MAX_W);
  // If the limit stopped the width, keep the edge that does not move where it is.
  if (edge === "left") nl = nr - w; else nr = nl + w;
  w = clamp(nr - nl, BOX_MIN_W, BOX_MAX_W);
  return { cx: r4((nl + nr) / 2), cy: start.cy, w: r4(w) };
}

export type Dir = "up" | "down" | "left" | "right" | "narrower" | "wider";
/** One button press. */
export function nudgeBox(start: CaptionBox, dir: Dir, step = NUDGE): CaptionBox {
  switch (dir) {
    case "up": return moveBox(start, 0, -step);
    case "down": return moveBox(start, 0, step);
    case "left": return moveBox(start, -step, 0);
    case "right": return moveBox(start, step, 0);
    case "narrower": return { ...start, w: r4(clamp(start.w - 2 * step, BOX_MIN_W, BOX_MAX_W)) };
    case "wider": return { ...start, w: r4(clamp(start.w + 2 * step, BOX_MIN_W, BOX_MAX_W)) };
  }
}

/** Pointer position to shares of the picture's own rectangle (what getBoundingClientRect returns). */
export function toShares(dxPx: number, dyPx: number, bounds: { width: number; height: number }): { dx: number; dy: number } {
  return { dx: bounds.width > 0 ? dxPx / bounds.width : 0, dy: bounds.height > 0 ? dyPx / bounds.height : 0 };
}

/**
 * The worst-case block of the project's captions (`worst`: widest and tallest, in frame pixels) placed at `box`,
 * the way the renderer places it: the untouched default is held clear of the platforms, a moved box inside the
 * template's own safe zone.
 */
export function placedRect(box: CaptionBox, worst: { width: number; height: number }, template: Placed, frame = FRAME): Rect {
  const own = ownBox(template, frame);
  const untouched = box.cx === own.cx && box.cy === own.cy && box.w === own.w;
  const w = Math.min(worst.width / frame.width, 1);
  const h = worst.height / frame.height;
  const z = untouched ? placementFor(template, frame).zone : template.safeZone;
  const x = clamp(box.cx - w / 2, z.left, Math.max(z.left, 1 - z.right - w));
  const y = clamp(box.cy - h / 2, z.top, Math.max(z.top, 1 - z.bottom - h));
  return { x, y, w, h };
}

export type ZoneFix = { ok: true; box: CaptionBox } | { ok: false; reason: "too_big" };

/**
 * Where the box must go so that even the biggest caption touches nothing the platform covers.
 * Moves the centre only; the width the user chose is kept. "too_big" when the biggest caption cannot fit at all
 * (then the answer is a narrower box, which the message says).
 */
export function fixForZone(zone: PlatformZone, box: CaptionBox, worst: { width: number; height: number }, template: Placed): ZoneFix {
  const rect = placedRect(box, worst, template);
  if (!touchesCovered(zone, rect)) return { ok: true, box };
  // A moved box is drawn inside the template's own margins, which are wider than the ones an untouched default gets:
  // keep the width the captions are wrapped at now, or they would re-wrap wider than what was just measured.
  const own = ownBox(template);
  const untouched = box.cx === own.cx && box.cy === own.cy && box.w === own.w;
  const width = untouched ? Math.min(box.w, widestBox(placementFor(template).zone)) : box.w;
  const held = holdInside(zone, rect);
  if (held === null) return { ok: false, reason: "too_big" };
  const exact = { cx: held.x + held.w / 2, cy: held.y + held.h / 2 };
  // The box is saved to 4 decimals, and rounding can push the block 0.0001 back into the covered area. Round, then step
  // away from the area (the way the box moved) until it is clear again.
  const sx = Math.sign(exact.cx - box.cx);
  const sy = Math.sign(exact.cy - box.cy);
  let next: CaptionBox = { cx: r4(exact.cx), cy: r4(exact.cy), w: width };
  for (let i = 0; i < 20 && touchesCovered(zone, placedRect(next, worst, template)); i++) next = { cx: r4(next.cx + sx * 0.0001), cy: r4(next.cy + sy * 0.0001), w: width };
  // The renderer holds the block inside the template's own safe zone too; the answer must survive that.
  if (touchesCovered(zone, placedRect(next, worst, template))) return { ok: false, reason: "too_big" };
  return { ok: true, box: next };
}

/** Does the biggest caption at `box` touch the platform's covered area? */
export function touchesZone(zone: PlatformZone, box: CaptionBox, worst: { width: number; height: number }, template: Placed): boolean {
  return touchesCovered(zone, placedRect(box, worst, template));
}

export const BOX_TEXT = {
  tooBig: "The longest caption is too big to fit between the covered areas. Make the caption box narrower, or pick a template with smaller letters.",
  fixed: (label: string) => `Moved the captions so they stay clear of the ${label} areas.`,
  alreadyClear: (label: string) => `Captions already stay clear of the ${label} areas.`,
} as const;

/**
 * Measures text the way the preview draws it (a canvas with the template's font). Where there is no canvas (tests,
 * very old browsers) it falls back to a plain width per letter, so a check still gives an answer.
 */
export function makeMeasure(t: Template): Measure {
  let ctx: CanvasRenderingContext2D | null = null;
  try { ctx = typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null; } catch { ctx = null; }
  if (ctx && typeof ctx.measureText === "function") {
    const c = ctx;
    return (text, px, weight) => { c.font = cssFont(t.font.family, weight ?? t.font.weight, px); return c.measureText(text).width; };
  }
  return (text, px) => [...text].length * px * 0.55;
}
