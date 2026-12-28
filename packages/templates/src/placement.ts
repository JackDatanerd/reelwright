import type { Template } from "./schema";
import { CLEAR_OF_PLATFORMS } from "./zones";

export interface Placement {
  /** Centre of the block and the widest it may be, as shares of the frame. */
  cx: number;
  cy: number;
  w: number;
  /** Shares of the frame the block is held inside. */
  zone: { top: number; bottom: number; left: number; right: number };
}

/** The middle of the area no platform covers. It is left of the frame's middle, because of the button column. */
const CLEAR_CENTRE_X = Math.round(((CLEAR_OF_PLATFORMS.left + 1 - CLEAR_OF_PLATFORMS.right) / 2) * 10000) / 10000;

/**
 * Where a template puts its captions on a frame of this size. The one place the renderer and the editor's caption box
 * both ask, so the box and the drawing cannot disagree. Every unplaced 9:16 caption is centred on the same line, the
 * middle of the clear area, whatever its width, so captions do not hop sideways and a box saved from it stays clear.
 */
export function placementFor(t: Pick<Template, "position" | "safeZone" | "clearCenterYRatio">, size: { width: number; height: number } = { width: 1080, height: 1920 }): Placement {
  const { centerXRatio, centerYRatio, maxWidthRatio } = t.position;
  const vertical = size.height / size.width > 1.7;
  if (centerXRatio === undefined && vertical) return { cx: CLEAR_CENTRE_X, cy: t.clearCenterYRatio, w: maxWidthRatio, zone: CLEAR_OF_PLATFORMS };
  return { cx: centerXRatio ?? 0.5, cy: centerYRatio, w: maxWidthRatio, zone: t.safeZone };
}
