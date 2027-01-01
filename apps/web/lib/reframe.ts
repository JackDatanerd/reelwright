// Session 14: the web side of reframe, as plain functions so they can be tested without a browser.
import { COMMON_TEXT } from "./common-errors";
import { RATIO_SIZE, X_SCALE, cropHeightShare, cropWidthShare, cropOrigin, objectPositionPercent, pathAt, pathYAt, zoomAt, type Ratio, type ReframeKey } from "@reelwright/core";

/** The size a 9:16 export fills; the preview stage has the shape of the chosen ratio (core's RATIO_SIZE). */
export const FRAME = { w: 1080, h: 1920 } as const;

export interface StageFraming { fit: "contain" | "cover"; position: string; /** CSS transform, for a zoomed crop only. */ transform?: string }

/**
 * How the preview's <video> sits in the 9:16 stage at one moment. No keys = Fit (the picture whole, with bars), exactly as
 * before. With keys = Fill: the picture covers the stage and is shifted to the crop position core's `pathAt` gives, through
 * the same layout function the exporter's tests use. A zoomed stretch is the covered picture, enlarged and shifted.
 */
export function stageFraming(keys: readonly ReframeKey[] | null | undefined, srcMs: number, videoW: number, videoH: number, out: { width: number; height: number } = RATIO_SIZE["9:16"]): StageFraming {
  const zoom = keys && keys.length ? zoomAt(keys, srcMs) : 0;
  if (!keys || !zoom || !(videoW > 0) || !(videoH > 0)) return { fit: "contain", position: "50% 50%" };
  const x = pathAt(keys, srcMs), y = pathYAt(keys, srcMs);
  const p = objectPositionPercent(videoW, videoH, x, out.width, out.height, y);
  const position = `${p.x.toFixed(3)}% ${Number(p.y.toFixed(3))}%`;
  if (zoom === 100) return { fit: "cover", position };
  // The element shows the picture covering the stage, placed at `plain`; the window wanted is `close` in the enlarged
  // picture. Enlarge about the middle (CSS's default) and shift by the difference.
  const k = zoom / 100;
  const plain = cropOrigin(videoW, videoH, x, out.width, out.height, y);
  const close = cropOrigin(videoW, videoH, x, out.width, out.height, y, zoom);
  const move = (from: number, to: number, size: number) => ((k * from - to) / size + (k - 1) / 2) * 100;
  return { fit: "cover", position, transform: `translate(${move(plain.left, close.left, out.width).toFixed(3)}%, ${move(plain.top, close.top, out.height).toFixed(3)}%) scale(${k})` };
}

/** 0..100 for the slider. */
export const percentOf = (x: number): number => Math.round((x / X_SCALE) * 100);
export const xOfPercent = (pct: number): number => Math.round((Math.min(100, Math.max(0, pct)) / 100) * X_SCALE);

/** The share of the picture's width the crop shows; 1 means there is nothing to pan sideways. */
export const shareOf = (w: number, h: number, ratio: Ratio = "9:16"): number => cropWidthShare(w, h, RATIO_SIZE[ratio].width, RATIO_SIZE[ratio].height);
/** The same for height; 1 means nothing is cut top and bottom. */
export const heightShareOf = (w: number, h: number, ratio: Ratio): number => cropHeightShare(w, h, RATIO_SIZE[ratio].width, RATIO_SIZE[ratio].height);

const clock = (ms: number): string => `${Math.floor(ms / 60000)}:${(Math.floor(ms / 100) / 10 % 60).toFixed(1).padStart(4, "0")}`;
export const keyText = (k: ReframeKey): string => k.z === 0 ? `${clock(k.t)} in the video, whole picture` : `${clock(k.t)} in the video, ${percentOf(k.x)}% across${k.y === undefined ? "" : `, ${percentOf(k.y)}% down`}${k.z === undefined || k.z === 100 ? "" : `, ${k.z / 100}× closer`}`;

export const REFRAME_TEXT = {
  fitHelp: "The whole picture, with black bars where it does not fill the frame.",
  fillHelp: "The picture fills the frame, and a tall window of it is shown.",
  followsTalker: "The crop now follows whoever is talking, and shows the whole picture where it could not tell. Check it through: you can pick the person yourself at any moment.",
  followsFace: "The crop now follows the main face. Adjust any position, or Undo to go back.",
  softer: "Filling enlarges a landscape video, so it looks a little softer than the original. A 4K video stays sharp.",
  already: "This video is already tall, so there is nothing to pan.",
  alreadyShaped: "This video is already this shape, so there is nothing to move.",
  fillWindow: "The picture fills the frame, and part of it is cut off.",
  follows: (ratio: string) => `${ratio} is using the 9:16 framing. Anything you change here applies to ${ratio} only.`,
  ownFraming: (ratio: string) => `${ratio} has its own framing.`,
  working: "Looking for faces. This takes a few minutes for a long clip. You can keep editing.",
  stopped: "Stopped looking. Nothing was changed.",
  unchanged: "The crop already follows the main face. Nothing changed.",
  allFramed: "Every clip already has crop positions that reach over the whole line, or is set to Whole picture. Nothing changed.",
  nothingToCrop: "This video is already this shape, so there is nothing to follow a face with. Nothing was changed.",
  allDone: (done: number, of: number) => `Framed ${done} of ${of} clip${of === 1 ? "" : "s"} that had no crop here, or had grown past it.${done < of ? " The others have no face to follow, or changed meanwhile." : " Undo takes all of it back."}`,
  allFull: (done: number, of: number, why: string) => `Framed ${done} of ${of} clip${of === 1 ? "" : "s"} that had no crop here, or had grown past it. ${why}`,
  stopFailed: "Stopped waiting, but the search could not be cancelled and may finish in the background.",
  short: "This line is longer than when the crop was made, so over the new part the crop stands still. Press Auto-reframe to follow the face again.",
  noFace: "No face was found in this clip, so nothing was changed. You can still set the position yourself.",
  slow: "Finding faces is taking longer than expected. Try again in a few minutes.",
  tooMuch: "More than 20 minutes of this recording is on the timeline. Cut it down first, then find the faces.",
} as const;

/** Why a face job failed, in words. Anything unknown gets the last line. */
export const FACES_ERROR_TEXT: Record<string, string> = {
  choose_part: "This recording is too long to search all at once. Cut the timeline down to the part you want first.",
  daily_limit: "You have reached today's limit for finding faces. Try again tomorrow.",
  not_ready: "This clip is still being prepared. Try again in a moment.",
  not_a_clip: "Only video clips can be reframed.",
  not_video: "That file is not a video we can read.",
  proxy_missing: "The clip's preview file is missing. Upload the clip again.",
  detector_failed: "Face finding could not run. Try again later.",
  timeout: "Finding faces took too long for this clip.",
  ffmpeg_failed: "Finding faces failed. Try again.",
  storage_failed: "Storage did not respond. Try again.",
  unavailable: "We could not look for faces just now. Try again in a few minutes.",
  output_failed: "Finding faces failed. Try again.",
  bad_track: "The faces found could not be read. Try again.",
  cancelled: "Finding faces was stopped. Press Auto-reframe to try again.",
  network: "Network error. Check your connection and try again.",
};
export const facesError = (code: string): string => FACES_ERROR_TEXT[code] ?? COMMON_TEXT[code] ?? "Something went wrong finding faces. Try again.";
