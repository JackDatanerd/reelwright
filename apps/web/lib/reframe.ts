// Session 14: the web side of reframe, as plain functions so they can be tested without a browser.
import { COMMON_TEXT } from "./common-errors";
import { RATIO_SIZE, X_SCALE, cropHeightShare, cropWidthShare, objectPositionPercent, pathAt, pathYAt, type Ratio, type ReframeKey } from "@reelwright/core";

/** The size a 9:16 export fills; the preview stage has the shape of the chosen ratio (core's RATIO_SIZE). */
export const FRAME = { w: 1080, h: 1920 } as const;

export interface StageFraming { fit: "contain" | "cover"; position: string }

/**
 * How the preview's <video> sits in the 9:16 stage at one moment. No keys = Fit (the picture whole, with bars), exactly as
 * before. With keys = Fill: the picture covers the stage and is shifted to the crop position core's `pathAt` gives, through
 * the same layout function the exporter's tests use.
 */
export function stageFraming(keys: readonly ReframeKey[] | null | undefined, srcMs: number, videoW: number, videoH: number, out: { width: number; height: number } = RATIO_SIZE["9:16"]): StageFraming {
  if (!keys || keys.length === 0 || !(videoW > 0) || !(videoH > 0)) return { fit: "contain", position: "50% 50%" };
  const p = objectPositionPercent(videoW, videoH, pathAt(keys, srcMs), out.width, out.height, pathYAt(keys, srcMs));
  return { fit: "cover", position: `${p.x.toFixed(3)}% ${Number(p.y.toFixed(3))}%` };
}

/** 0..100 for the slider. */
export const percentOf = (x: number): number => Math.round((x / X_SCALE) * 100);
export const xOfPercent = (pct: number): number => Math.round((Math.min(100, Math.max(0, pct)) / 100) * X_SCALE);

/** The share of the picture's width the crop shows; 1 means there is nothing to pan sideways. */
export const shareOf = (w: number, h: number, ratio: Ratio = "9:16"): number => cropWidthShare(w, h, RATIO_SIZE[ratio].width, RATIO_SIZE[ratio].height);
/** The same for height; 1 means nothing is cut top and bottom. */
export const heightShareOf = (w: number, h: number, ratio: Ratio): number => cropHeightShare(w, h, RATIO_SIZE[ratio].width, RATIO_SIZE[ratio].height);

const clock = (ms: number): string => `${Math.floor(ms / 60000)}:${(Math.floor(ms / 100) / 10 % 60).toFixed(1).padStart(4, "0")}`;
export const keyText = (k: ReframeKey): string => `${clock(k.t)} in the video, ${percentOf(k.x)}% across${k.y === undefined ? "" : `, ${percentOf(k.y)}% down`}`;

export const REFRAME_TEXT = {
  fitHelp: "The whole picture, with black bars where it does not fill the frame.",
  fillHelp: "The picture fills the frame, and a tall window of it is shown.",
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
} as const;

/** Why a face job failed, in words. Anything unknown gets the last line. */
export const FACES_ERROR_TEXT: Record<string, string> = {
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
