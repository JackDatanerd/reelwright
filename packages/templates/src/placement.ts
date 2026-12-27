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

/**
 * Where a template puts its captions on a frame of this size. The one place the renderer and the editor's caption box
 * both ask, so the box and the drawing cannot disagree. A wide default block moves left of centre only as far as the
 * platforms' button column requires.
 */
export function placementFor(t: Pick<Template, "position" | "safeZone" | "clearCenterYRatio">, size: { width: number; height: number } = { width: 1080, height: 1920 }): Placement {
  const { centerXRatio, centerYRatio, maxWidthRatio } = t.position;
  const vertical = size.height / size.width > 1.7;
  if (centerXRatio === undefined && vertical) return { cx: 0.5, cy: t.clearCenterYRatio, w: maxWidthRatio, zone: CLEAR_OF_PLATFORMS };
  return { cx: centerXRatio ?? 0.5, cy: centerYRatio, w: maxWidthRatio, zone: t.safeZone };
}
