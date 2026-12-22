// Session 12b: timeline zoom. 1 means Fit (the whole project across the panel); 2 is twice as wide, and so on.
export const ZOOM_MIN = 1;
export const ZOOM_MAX = 8;
export const ZOOM_STEP = 0.25;

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return ZOOM_MIN;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z / ZOOM_STEP) * ZOOM_STEP));
}
export const zoomText = (z: number): string => (z <= ZOOM_MIN ? "Fit" : `${Math.round(z * 100)}%`);

/**
 * Where to scroll so the playhead (x, in pixels from the left of the whole strip) stays on screen.
 * Returns null when it is already visible. When it is not, puts it a quarter of the way in, so playback has room to run.
 */
export function scrollToShow(view: { left: number; width: number }, x: number, margin = 24): number | null {
  if (view.width <= 0) return null;
  if (x >= view.left + margin && x <= view.left + view.width - margin) return null;
  return Math.max(0, Math.round(x - view.width * 0.25));
}
