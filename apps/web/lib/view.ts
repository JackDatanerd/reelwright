// What one frame of the finished picture shows of a video: the framing (crop or whole picture) and the punch-in. The
// hook checks and the scopes read pictures through this, so they see what a viewer gets rather than the raw upload.
// Captions, transitions and shake are not part of it.
import { X_SCALE, cropOrigin } from "@reelwright/core";

export interface View {
  /** Crop centre in core's 0..X_SCALE units; null = the whole picture (Fit), with bars. */
  centre: { x: number; y: number } | null;
  /** The reframe's zoom in percent of the plain fill (core's ReframeKey.z); absent = 100. */
  fill?: number;
  /** 1 = none; a punch-in enlarges about the middle of the frame. */
  zoom: number;
  out: { width: number; height: number };
}

/** Where to draw the whole source picture on a w x h canvas so the canvas shows what the view shows. */
export function viewRect(videoW: number, videoH: number, view: View, w: number, h: number): { x: number; y: number; w: number; h: number } {
  const { width: ow, height: oh } = view.out;
  let x: number, y: number, pw: number, ph: number;
  if (view.centre) {
    const c = cropOrigin(videoW, videoH, view.centre.x, ow, oh, view.centre.y ?? X_SCALE / 2, view.fill ?? 100);
    [x, y, pw, ph] = [-c.left, -c.top, c.sw, c.sh];
  } else {
    const s = Math.min(ow / videoW, oh / videoH);
    [pw, ph] = [videoW * s, videoH * s];
    [x, y] = [(ow - pw) / 2, (oh - ph) / 2];
  }
  const z = view.zoom;
  x = ow / 2 + (x - ow / 2) * z;
  y = oh / 2 + (y - oh / 2) * z;
  return { x: (x * w) / ow, y: (y * h) / oh, w: (pw * z * w) / ow, h: (ph * z * h) / oh };
}
