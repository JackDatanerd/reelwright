// Session 16 (SPEC 13.2): the checks. Every one is a RULE with a number written down here, shown as a rule, and none
// is a score or a prediction of how a video will do. Pure: whatever has to be measured from a picture, the sound or the
// faces is measured elsewhere and handed in; a missing measurement is "unknown", never a guess.

import { BEAT_TOLERANCE_MS } from "./beat-cuts";

export type CheckStatus = "pass" | "fail" | "unknown";
export interface Check { id: string; label: string; status: CheckStatus; detail: string }

/** The numbers of SPEC 13.2, in one place. */
export const HOOK_CHECK_LIMITS = {
  /** The hook is the first 3 s. */
  windowMs: 3000,
  captionByMs: 400,
  voiceByMs: 300,
  faceByMs: 800,
  soundByMs: 1000,
  /** Mean absolute difference (0..255, per colour channel, on a small picture) between the first frame and one 200 ms later. */
  motionGapMs: 200,
  motionMin: 2,
  /** Mean absolute difference between the last frame and the first frame: at most this and it loops without a jump. */
  loopMax: 12,
  /**
   * A peak counts as a sound at all from this share of full scale (waveform peaks run 0..1). 0.1 is about -20 dBFS: above
   * a quiet room (0.01 to 0.03) and below ordinary unnormalised speech. (0.2 was tried first and called a quiet test
   * tone, peaks 0.125, "silent": measured on a real file, so lowered.)
   */
  hitMin: 0.1,
  /** A hit that comes after quiet: the quiet before it is at most this share of the hit. */
  hitRise: 0.5,
  /** Quiet is measured over this long before the hit. */
  hitLookbackMs: 100,
} as const;

export const PACING_LIMITS = { sameFramingMs: 5000, centreTolerance: 300 } as const;

const sec = (ms: number): string => `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;

/**
 * Time in the first `toMs` of `peaks` where a sound begins: a peak of at least `hitMin` that is not just the tail of
 * something louder before it. Sound already loud at the very first sample counts (something is audible at 0).
 * `peaks` run 0..1 at `perSec` per second from `fromMs` of the source. Returns ms from `fromMs`, or null if none.
 */
export function firstSoundHit(peaks: readonly number[], perSec: number, fromMs: number, toMs: number): number | null {
  if (!(perSec > 0)) return null;
  const i0 = Math.max(0, Math.round((fromMs / 1000) * perSec));
  const i1 = Math.min(peaks.length, Math.round((toMs / 1000) * perSec) + 1);
  const back = Math.max(1, Math.round((HOOK_CHECK_LIMITS.hitLookbackMs / 1000) * perSec));
  for (let i = i0; i < i1; i++) {
    const p = peaks[i]!;
    if (!(p >= HOOK_CHECK_LIMITS.hitMin)) continue;
    let before = 0;
    for (let k = Math.max(i0, i - back); k < i; k++) before = Math.max(before, peaks[k]!);
    if (i === i0 || before <= p * HOOK_CHECK_LIMITS.hitRise) return Math.round(((i - i0) / perSec) * 1000);
  }
  return null;
}

/**
 * First time a face is seen, in ms from `srcStart` of the first piece, looking only `windowMs` ahead. The track's
 * times are source times. null = none in that window. A face counts from `minScore` (detector confidence 0..1).
 * (It does not ask whether the crop keeps the face in the picture: it says a face is there.)
 */
export function firstFaceMs(frames: ReadonlyArray<{ t: number; faces: ReadonlyArray<{ s: number }> }>, srcStart: number, windowMs: number, minScore = 0.5): number | null {
  let best: number | null = null;
  for (const f of frames) {
    if (f.t < srcStart || f.t > srcStart + windowMs) continue;
    if (!f.faces.some((x) => x.s >= minScore)) continue;
    const at = f.t - srcStart;
    if (best === null || at < best) best = at;
  }
  return best;
}

/** Mean absolute difference per colour channel between two same-size RGBA pictures (alpha ignored). 0 = identical. */
export function meanAbsDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  let count = 0;
  for (let i = 0; i + 2 < n; i += 4) { sum += Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!); count += 3; }
  return count === 0 ? 0 : sum / count;
}

/**
 * What was measured for the hook. `undefined` = not measured (say why in the screen); `null` = measured and there was
 * none; a number = ms from the start of the video (the picture ones are differences, see HOOK_CHECK_LIMITS).
 */
export interface HookInput {
  captionStartMs: number | null;
  voiceStartMs: number | null;
  faceFirstMs?: number | null;
  soundHitMs?: number | null;
  motion?: number;
  loop?: number;
  /** Session 19: how far the last cut is from the nearest beat (ms). Absent = no music beat, so no such check; null = no cut. */
  lastCutOffMs?: number | null;
  /** Why something is unknown, shown instead of a pass or a fail. */
  why?: { face?: string; sound?: string; motion?: string; loop?: string };
}

export function hookChecks(i: HookInput): Check[] {
  const L = HOOK_CHECK_LIMITS;
  const timed = (id: string, label: string, ms: number | null | undefined, limit: number, none: string, unknownWhy: string): Check => {
    if (ms === undefined) return { id, label, status: "unknown", detail: unknownWhy };
    if (ms === null) return { id, label, status: "fail", detail: none };
    return ms <= limit ? { id, label, status: "pass", detail: `At ${sec(ms)} (the rule: by ${sec(limit)}).` } : { id, label, status: "fail", detail: `At ${sec(ms)}; the rule is by ${sec(limit)}.` };
  };
  return [
    {
      id: "motion", label: "Motion in the first frame",
      ...(i.motion === undefined
        ? { status: "unknown" as const, detail: i.why?.motion ?? "The picture could not be read." }
        : i.motion >= L.motionMin ? { status: "pass" as const, detail: `The picture changes in the first ${L.motionGapMs} ms (difference ${i.motion.toFixed(1)}; the rule: at least ${L.motionMin}).` }
          : { status: "fail" as const, detail: `The first ${L.motionGapMs} ms are almost still (difference ${i.motion.toFixed(1)}; the rule: at least ${L.motionMin}).` }),
    },
    timed("caption", "Caption on screen by 0.4 s", i.captionStartMs, L.captionByMs, "There is no caption in the video.", "No captions yet."),
    timed("face", "Face in frame by 0.8 s", i.faceFirstMs, L.faceByMs, `No face was found in the first ${sec(L.windowMs)}.`, i.why?.face ?? "Faces have not been found for this clip yet."),
    timed("voice", "Voice starts by 0.3 s", i.voiceStartMs, L.voiceByMs, "Nobody speaks in the video.", "No words yet."),
    timed("sound", "A sound hit within the first second", i.soundHitMs, L.soundByMs, `No sound starts in the first ${sec(L.soundByMs)}.`, i.why?.sound ?? "The sound of the first clip could not be read."),
    {
      id: "loop", label: "Last frame matches the first (loop)",
      ...(i.loop === undefined
        ? { status: "unknown" as const, detail: i.why?.loop ?? "The picture could not be read." }
        : i.loop <= L.loopMax ? { status: "pass" as const, detail: `The last frame is close to the first (difference ${i.loop.toFixed(1)}; the rule: at most ${L.loopMax}).` }
          : { status: "fail" as const, detail: `The last frame differs from the first (difference ${i.loop.toFixed(1)}; the rule: at most ${L.loopMax}), so a loop will jump.` }),
    },
    ...(i.lastCutOffMs === undefined ? [] : [
      i.lastCutOffMs === null
        ? { id: "last-cut", label: "Last cut on a beat", status: "unknown" as const, detail: "There are no cuts in the video." }
        : { id: "last-cut", label: "Last cut on a beat", status: i.lastCutOffMs <= BEAT_TOLERANCE_MS ? "pass" as const : "fail" as const, detail: `The last cut is ${i.lastCutOffMs} ms from the nearest beat (the rule: at most ${BEAT_TOLERANCE_MS} ms).` },
    ]),
  ];
}

/** "4 of 6 checks pass" and how many are unknown. Never a score. */
export function summarize(checks: readonly Check[]): { pass: number; fail: number; unknown: number; total: number } {
  const c = { pass: 0, fail: 0, unknown: 0, total: checks.length };
  for (const k of checks) c[k.status]++;
  return c;
}

// ---- pacing ---------------------------------------------------------------------------------------------------

export interface PacingSegment { clipId: string; tlStart: number; tlEnd: number; /** Where the crop is during this piece, 0..10000 (5000 = the middle; no framing = 5000). */ centre: number }
export interface LongShot { startMs: number; endMs: number; lengthMs: number }
export interface PacingReport { shots: number; meanShotMs: number; longShots: LongShot[]; totalMs: number }

/**
 * A SHOT here is a stretch of the timeline with the same framing: pieces of one clip whose crop does not move more than
 * `centreTolerance` (3 % of the width) from where the shot began. A cut inside it (a jump cut) does not start a new shot.
 * This is a rule, labelled as one: it cannot tell whether a still shot is boring.
 */
export function pacingReport(segments: readonly PacingSegment[]): PacingReport {
  const shots: LongShot[] = [];
  let cur: { clipId: string; centre: number; start: number; end: number } | null = null;
  for (const s of segments) {
    if (cur && cur.clipId === s.clipId && Math.abs(s.centre - cur.centre) <= PACING_LIMITS.centreTolerance && Math.abs(s.tlStart - cur.end) <= 1) cur.end = s.tlEnd;
    else { if (cur) shots.push({ startMs: cur.start, endMs: cur.end, lengthMs: cur.end - cur.start }); cur = { clipId: s.clipId, centre: s.centre, start: s.tlStart, end: s.tlEnd }; }
  }
  if (cur) shots.push({ startMs: cur.start, endMs: cur.end, lengthMs: cur.end - cur.start });
  const totalMs = shots.reduce((a, x) => a + x.lengthMs, 0);
  return { shots: shots.length, meanShotMs: shots.length ? totalMs / shots.length : 0, longShots: shots.filter((x) => x.lengthMs > PACING_LIMITS.sameFramingMs), totalMs };
}

// ---- before export ----------------------------------------------------------------------------------------------

export interface PreflightInput {
  fillersLeft: number;
  pausesLeft: number;
  durationMs: number;
  /** One entry per platform: its label, its longest video in seconds, and whether the biggest caption touches what it covers. */
  platforms: ReadonlyArray<{ id: string; label: string; maxSeconds: number | null; captionsTouch: boolean | null }>;
}

export function preflight(i: PreflightInput): Check[] {
  const out: Check[] = [];
  out.push(i.fillersLeft === 0
    ? { id: "fillers", label: "Filler words", status: "pass", detail: "No filler words left that clean-up would cut." }
    : { id: "fillers", label: "Filler words", status: "fail", detail: `${i.fillersLeft} filler word${i.fillersLeft === 1 ? "" : "s"} left (clean-up can cut them).` });
  out.push(i.pausesLeft === 0
    ? { id: "pauses", label: "Long pauses", status: "pass", detail: "No long pauses left that clean-up would shorten." }
    : { id: "pauses", label: "Long pauses", status: "fail", detail: `${i.pausesLeft} long pause${i.pausesLeft === 1 ? "" : "s"} left (clean-up can shorten them).` });
  for (const p of i.platforms) {
    if (p.captionsTouch === null) out.push({ id: `zone-${p.id}`, label: `Captions clear of ${p.label}`, status: "unknown", detail: "There are no captions to check." });
    else out.push({ id: `zone-${p.id}`, label: `Captions clear of ${p.label}`, status: p.captionsTouch ? "fail" : "pass", detail: p.captionsTouch ? `The longest caption reaches into the area ${p.label} covers.` : `Every caption stays clear of the area ${p.label} covers.` });
  }
  for (const p of i.platforms) {
    if (p.maxSeconds === null) continue;
    const over = i.durationMs / 1000 - p.maxSeconds;
    out.push({ id: `length-${p.id}`, label: `Length for ${p.label}`, status: over > 0 ? "fail" : "pass", detail: over > 0 ? `${sec(i.durationMs)} is ${over.toFixed(1)} s over the ${p.maxSeconds} s limit.` : `${sec(i.durationMs)}, within the ${p.maxSeconds} s limit.` });
  }
  return out;
}

// ---- loudness as exported ---------------------------------------------------------------------------------------

/** What the finished file measures, written by the exporter next to the video. `silent`: nothing to measure. */
export type ExportLoudness =
  | { v: 1; silent: true }
  | { v: 1; silent: false; integratedLufs: number; truePeakDb: number; lra: number; targetLufs: number; targetPeakDb: number };

/** The file is read back from storage, so it is untrusted: anything odd is null (shown as "not measured"). */
export function parseExportLoudness(raw: unknown): ExportLoudness | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1) return null;
  if (o.silent === true) return { v: 1, silent: true };
  if (o.silent !== false) return null;
  const n = (k: string, lo: number, hi: number): number | null => (typeof o[k] === "number" && Number.isFinite(o[k]) && (o[k] as number) >= lo && (o[k] as number) <= hi ? (o[k] as number) : null);
  const integratedLufs = n("integratedLufs", -70, 5), truePeakDb = n("truePeakDb", -100, 20), lra = n("lra", 0, 100), targetLufs = n("targetLufs", -70, 0), targetPeakDb = n("targetPeakDb", -20, 0);
  if (integratedLufs === null || truePeakDb === null || lra === null || targetLufs === null || targetPeakDb === null) return null;
  return { v: 1, silent: false, integratedLufs, truePeakDb, lra, targetLufs, targetPeakDb };
}

/** How the measured sound sits against the target: a plain sentence and a status, not a score. */
export function loudnessCheck(l: ExportLoudness | null): Check {
  if (l === null) return { id: "loudness", label: "Loudness as exported", status: "unknown", detail: "Measured after your first export; it is not guessed before." };
  if (l.silent) return { id: "loudness", label: "Loudness as exported", status: "fail", detail: "The exported file has no sound to measure." };
  const off = l.integratedLufs - l.targetLufs;
  const peakOver = l.truePeakDb > l.targetPeakDb + 0.1;
  const text = `${l.integratedLufs.toFixed(1)} LUFS (target ${l.targetLufs}), true peak ${l.truePeakDb.toFixed(1)} dBTP (limit ${l.targetPeakDb}).`;
  return Math.abs(off) <= 1 && !peakOver ? { id: "loudness", label: "Loudness as exported", status: "pass", detail: text } : { id: "loudness", label: "Loudness as exported", status: "fail", detail: `${text} ${Math.abs(off) > 1 ? `It is ${Math.abs(off).toFixed(1)} LU ${off < 0 ? "quieter" : "louder"} than the target. ` : ""}${peakOver ? "The peak is above the limit." : ""}`.trim() };
}
