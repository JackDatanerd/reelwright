// Session 16: take the measurements the hook checks need, from the first and last piece of the timeline. The outside
// world is passed in (so the logic is tested with fakes), like findFaces. A measurement that cannot be taken is
// left out (the check then says "unknown" and why); it is never guessed.
import { HOOK_CHECK_LIMITS as L, firstFaceMs, firstSoundHit, outputMs, speedAt, type SpeedKey, meanAbsDiff, parseFaceTrack, type FaceTrack, type HookInput } from "@reelwright/core";
import type { Grab } from "./frame-source";

export interface Piece { assetId: string; srcStart: number; srcEnd: number; /** Session 22: the clip's speed; absent = normal. */ speed?: SpeedKey[] }
export interface MeasureDeps {
  playback(assetId: string): Promise<{ videoUrl: string; waveformUrl: string | null }>;
  waveform(url: string): Promise<{ peaksPerSec: number; peaks: number[] } | null>;
  /** The faces already found for a video, or null (never starts a job: finding faces is an explicit click). */
  faces(assetId: string): Promise<unknown | null>;
  grab: Grab;
}

export const MEASURE_TEXT = {
  noFaces: "Faces have not been found for this video yet. Use Auto-reframe (Framing) to find them, then this check can run.",
  noSound: "This video has no sound track to read.",
  noWave: "The sound shape of the first clip could not be loaded.",
  cors: "The browser may not read pictures from the video storage (it needs a CORS header). Playback is not affected.",
  noPicture: "The picture could not be read.",
} as const;

const FIRST = { w: 72, h: 128 } as const;

// The checks are about what a viewer gets, so their windows are in output time; the video is read in source time.
const sourceSpan = (p: Piece, outMs: number): number => Math.round(outMs * speedAt(p.speed, p.srcStart));
const asHeard = (p: Piece, fromStartMs: number | null): number | null => (fromStartMs === null ? null : outputMs(p.speed, p.srcStart, p.srcStart + fromStartMs));

export async function measureHook(first: Piece, last: Piece, deps: MeasureDeps): Promise<Pick<HookInput, "faceFirstMs" | "soundHitMs" | "motion" | "loop" | "why">> {
  const out: Pick<HookInput, "faceFirstMs" | "soundHitMs" | "motion" | "loop" | "why"> = { why: {} };
  const why = out.why!;
  let play: Awaited<ReturnType<MeasureDeps["playback"]>> | null = null;
  try { play = await deps.playback(first.assetId); } catch { /* every picture and sound check below says why */ }

  // faces: only what has already been found
  try {
    const raw = await deps.faces(first.assetId);
    if (raw === null) why.face = MEASURE_TEXT.noFaces;
    else {
      const t = parseFaceTrack(raw);
      if (!t.ok) why.face = MEASURE_TEXT.noFaces;
      else out.faceFirstMs = asHeard(first, firstFaceMs((t.track as FaceTrack).frames, first.srcStart, sourceSpan(first, L.windowMs)));
    }
  } catch { why.face = MEASURE_TEXT.noFaces; }

  // sound
  if (!play) why.sound = MEASURE_TEXT.noWave;
  else if (!play.waveformUrl) why.sound = MEASURE_TEXT.noSound;
  else {
    try {
      const w = await deps.waveform(play.waveformUrl);
      if (!w) why.sound = MEASURE_TEXT.noWave;
      else out.soundHitMs = asHeard(first, firstSoundHit(w.peaks, w.peaksPerSec, first.srcStart, first.srcStart + sourceSpan(first, L.windowMs)));
    } catch { why.sound = MEASURE_TEXT.noWave; }
  }

  // pictures
  if (!play) { why.motion = MEASURE_TEXT.noPicture; why.loop = MEASURE_TEXT.noPicture; return out; }
  const reason = (r: string) => (r === "cors" ? MEASURE_TEXT.cors : MEASURE_TEXT.noPicture);
  const g1 = await deps.grab(play.videoUrl, [first.srcStart / 1000, (first.srcStart + sourceSpan(first, L.motionGapMs)) / 1000], FIRST);
  if (!g1.ok) { why.motion = reason(g1.reason); why.loop = reason(g1.reason); return out; }
  out.motion = meanAbsDiff(g1.frames[0]!.data, g1.frames[1]!.data);
  let lastUrl = play.videoUrl;
  if (last.assetId !== first.assetId) {
    try { lastUrl = (await deps.playback(last.assetId)).videoUrl; } catch { why.loop = MEASURE_TEXT.noPicture; return out; }
  }
  const g2 = await deps.grab(lastUrl, [Math.max(0, last.srcEnd - Math.round(80 * speedAt(last.speed, last.srcEnd))) / 1000], FIRST);
  if (!g2.ok) { why.loop = reason(g2.reason); return out; }
  out.loop = meanAbsDiff(g1.frames[0]!.data, g2.frames[0]!.data);
  return out;
}
