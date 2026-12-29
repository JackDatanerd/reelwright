import type { Clip } from "./types";
import type { ReframeKey } from "./reframe";

// Session 17 (SPEC 13.4): one project, three output shapes. 9:16 is the original; 4:5 and 1:1 are made from the same
// words, cuts and captions. Only the layout of the captions and the framing of the picture differ.

export const RATIOS = ["9:16", "4:5", "1:1"] as const;
export type Ratio = (typeof RATIOS)[number];
export type OtherRatio = Exclude<Ratio, "9:16">;
export const OTHER_RATIOS: readonly OtherRatio[] = ["4:5", "1:1"];

export const RATIO_SIZE: Record<Ratio, { width: number; height: number }> = {
  "9:16": { width: 1080, height: 1920 },
  "4:5": { width: 1080, height: 1350 },
  "1:1": { width: 1080, height: 1080 },
};

export const isRatio = (v: unknown): v is Ratio => typeof v === "string" && (RATIOS as readonly string[]).includes(v);
export const ratioOfSize = (width: unknown, height: unknown): Ratio | null => RATIOS.find((r) => RATIO_SIZE[r].width === width && RATIO_SIZE[r].height === height) ?? null;

/** What a clip has for a 4:5 or 1:1 output: its own crop keys, or "fit" (the whole picture). Absent = whatever 9:16 does. */
export type RatioFraming = { keys: ReframeKey[] } | "fit";

export type FramingSource = "own" | "follows" | "fit";

/** Where a clip's framing for a ratio comes from. For 9:16 it is always the clip's own. */
export function framingSource(clip: Clip, ratio: Ratio): FramingSource {
  if (ratio === "9:16") return clip.reframe ? "own" : "fit";
  const f = clip.reframeAt?.[ratio];
  if (f === undefined) return "follows";
  return f === "fit" ? "fit" : "own";
}

/** The crop keys a clip uses at a ratio. undefined = the whole picture (letterbox). */
export function framingKeys(clip: Clip, ratio: Ratio): ReframeKey[] | undefined {
  if (ratio === "9:16") return clip.reframe?.keys;
  const f = clip.reframeAt?.[ratio];
  if (f === undefined) return clip.reframe?.keys;
  return f === "fit" ? undefined : f.keys;
}

/**
 * Whether "reframe every clip" may frame this clip: it has no crop positions in this shape, and nobody set "Whole
 * picture" for it. At 9:16 the whole picture is simply the absence of positions, so there the two cannot be told apart.
 */
export const needsFraming = (clip: Clip, ratio: Ratio): boolean => framingKeys(clip, ratio) === undefined && (ratio === "9:16" || framingSource(clip, ratio) !== "fit");
