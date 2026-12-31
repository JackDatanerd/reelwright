import { hasSpeakerScores, planSpeakerReframe, type Speech } from "./speaker-plan";
import { REFRAME_LIMITS, X_SCALE, clampX, cropHeightShare, cropWidthShare, fitKeys, pathAt, simplifyKeys, type ReframeKey } from "./reframe";

// Session 14: from faces found in a video to a list of crop keys.
//
// The detector (an outside model, run by the media container) only says where faces are, a few times a second. Everything
// after that is plain arithmetic in this file, so it can be tested without a model: choose ONE face to follow, then move a
// virtual camera that STAYS PUT while the face is inside a dead zone and glides (smooth, speed-limited) to re-centre when
// the face leaves it. A still camera cannot jitter; a pan is a deliberate, eased move. The constants are tunable and were
// NOT measured on real footage (see docs/PROGRESS.md).
//
// This file follows ONE face: the largest and steadiest. When the track says who is talking (the speaker model), the
// work is done by speaker-plan.ts instead, which calls on the camera here.

export interface FaceBox {
  /** Left, top, width, height as 1/1000 of the frame (0..1000). */
  x: number; y: number; w: number; h: number;
  /** Detector confidence, 0..1. */
  s: number;
  /**
   * How strongly this face was speaking, aloud, around this picture: the speaker model's score ×10, -100..100, above 0 =
   * speaking. Absent = not judged (a face alone in the picture, a silent stretch, or a track made before there was a model).
   */
  v?: number;
}
export interface FaceFrame { t: number; faces: FaceBox[] }
export interface FaceTrack {
  v: 1;
  /** Size of the analysed picture (the proxy), for the aspect ratio. */
  width: number;
  height: number;
  durationMs: number;
  /** Time between analysed frames. */
  sampleMs: number;
  frames: FaceFrame[];
  /** Which detector and version made this (for the record). */
  detector: string;
}

export const FACE_TRACK_LIMITS = { maxFrames: 20_000, maxFacesPerFrame: 20 } as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

/** Check and rebuild a face track read from storage or the network. Never throws. */
export function parseFaceTrack(input: unknown): { ok: true; track: FaceTrack } | { ok: false; reason: string } {
  const bad = (reason: string) => ({ ok: false as const, reason });
  if (!isRecord(input) || input.v !== 1) return bad("not a face track");
  const { width, height, durationMs, sampleMs, frames, detector } = input;
  if (!isInt(width, 1, 20_000) || !isInt(height, 1, 20_000)) return bad("bad picture size");
  if (!isInt(durationMs, 0, 24 * 3600 * 1000) || !isInt(sampleMs, 1, 10_000)) return bad("bad timing");
  if (typeof detector !== "string" || detector.length > 80) return bad("bad detector name");
  if (!Array.isArray(frames) || frames.length > FACE_TRACK_LIMITS.maxFrames) return bad("bad frames");
  const out: FaceFrame[] = [];
  let prev = -1;
  for (const f of frames as unknown[]) {
    if (!isRecord(f) || !isInt(f.t, 0, 24 * 3600 * 1000) || f.t <= prev || !Array.isArray(f.faces) || f.faces.length > FACE_TRACK_LIMITS.maxFacesPerFrame) return bad("bad frame");
    prev = f.t;
    const faces: FaceBox[] = [];
    for (const b of f.faces as unknown[]) {
      if (!isRecord(b) || !isInt(b.x, -1000, 1000) || !isInt(b.y, -1000, 1000) || !isInt(b.w, 1, 1000) || !isInt(b.h, 1, 1000)) return bad("bad face box");
      if (typeof b.s !== "number" || !(b.s >= 0 && b.s <= 1)) return bad("bad face score");
      if (b.v !== undefined && !isInt(b.v, -100, 100)) return bad("bad speaking score");
      faces.push({ x: b.x, y: b.y, w: b.w, h: b.h, s: b.s, ...(b.v === undefined ? {} : { v: b.v }) });
    }
    out.push({ t: f.t, faces });
  }
  return { ok: true, track: { v: 1, width, height, durationMs, sampleMs, frames: out, detector } };
}

export const REFRAME_TUNING = {
  /** Faces below this confidence are ignored. */
  minScore: 0.5,
  /** A different face must be this many times larger (by area) to take over from the one being followed. */
  switchRatio: 1.6,
  /** When the followed face has been missing this long, anything may take over (ms). */
  lostMs: 1500,
  /** A larger face must stay larger for this long before the camera goes to it: one odd picture does not move it. */
  holdMs: 600,
  /** The camera stays still while the face centre is within this share of the crop's width of the camera centre. */
  deadZoneOfCrop: 0.15,
  /** Smooth time of the glide (s) and the speed limit (share of the picture width per second). */
  smoothTimeS: 0.4,
  maxSpeedPerS: 0.5,
  /** The glide ends when the camera is this close to the face and slow (1/10 000). */
  settle: 40,
  /** Path simplification: how far the straight-line keys may stray from the simulated path (1/10 000). */
  tolerance: 10,
  /** The camera aims at where the face will be this much later: the whole track is known, so it need not trail behind. */
  leadMs: 300,
  /** Median filter over this many samples removes one-off detector misses. */
  medianWindow: 5,
} as const;

const area = (b: FaceBox) => b.w * b.h;
const midX = (b: FaceBox) => b.x + b.w / 2;
const midY = (b: FaceBox) => b.y + b.h / 2;
/** Close enough to be the same person one sample later: within about a face of where they were. */
const samePlace = (a: FaceBox, b: FaceBox) => Math.abs(midX(a) - midX(b)) <= Math.max(a.w, b.w) && Math.abs(midY(a) - midY(b)) <= Math.max(a.h, b.h);

/** Whether the followed face is seen where it was again, within the time it may be missing. */
function returnsWithin(track: FaceTrack, from: number, face: FaceBox, until: number): boolean {
  for (let j = from + 1; j < track.frames.length && track.frames[j]!.t <= until; j++) {
    if (track.frames[j]!.faces.some((b) => b.s >= REFRAME_TUNING.minScore && samePlace(b, face))) return true;
  }
  return false;
}

const apart = (a: FaceBox, b: FaceBox) => Math.hypot(midX(a) - midX(b), midY(a) - midY(b));
const nearestSame = (faces: readonly FaceBox[], to: FaceBox): FaceBox | undefined =>
  faces.filter((b) => samePlace(b, to)).sort((a, b) => apart(a, to) - apart(b, to))[0];

/**
 * Whether `face`, seen at frame `from`, stays for `holdMs` as the face that should take over from `followed`: there in
 * every picture of that time, and large enough wherever the followed face is seen beside it. The whole track is known,
 * so this delays nothing. A face first seen in the very last picture has not stayed.
 */
function staysLarger(track: FaceTrack, from: number, face: FaceBox, followed: FaceBox): boolean {
  const T = REFRAME_TUNING;
  let here = face, other = followed, checked = 0;
  for (let j = from + 1; j < track.frames.length && track.frames[j]!.t <= track.frames[from]!.t + T.holdMs; j++) {
    const faces = track.frames[j]!.faces.filter((b) => b.s >= T.minScore);
    // The nearest, not the first listed: two faces can be within a face of each other.
    const next = nearestSame(faces, here);
    if (!next) return false;
    const beside = nearestSame(faces.filter((b) => b !== next), other);
    if (beside) { if (!(area(next) > area(beside) * T.switchRatio)) return false; other = beside; }
    here = next;
    checked++;
  }
  return checked > 0;
}

/** One face per analysed frame (or null), following a face rather than hopping between them. */
export function pickMainFaces(track: FaceTrack): Array<FaceBox | null> {
  const T = REFRAME_TUNING;
  const out: Array<FaceBox | null> = [];
  let cur = null as FaceBox | null;
  let lastSeen = -Infinity;
  for (let i = 0; i < track.frames.length; i++) {
    const f = track.frames[i]!;
    const faces = f.faces.filter((b) => b.s >= T.minScore);
    let pick: FaceBox | null = null;
    if (faces.length > 0) {
      const biggest = faces.reduce((a, b) => (area(b) > area(a) ? b : a));
      if (cur === null || f.t - lastSeen > T.lostMs) pick = biggest;
      else {
        const followed: FaceBox = cur;
        const distance = (b: FaceBox) => (midX(b) - midX(followed)) ** 2 + (midY(b) - midY(followed)) ** 2;
        const near: FaceBox = faces.reduce((a: FaceBox, b: FaceBox) => (distance(b) < distance(a) ? b : a));
        if (samePlace(near, followed)) pick = area(biggest) > area(near) * T.switchRatio && staysLarger(track, i, biggest, near) ? biggest : near;
        else if (area(biggest) > area(followed) * T.switchRatio && staysLarger(track, i, biggest, followed)) pick = biggest;
        // Every face here is someone else (or somewhere else). If the followed one is back in time, it was a detector
        // miss: hold. If not, it has really moved or gone, and the nearest face is followed from now.
        else pick = returnsWithin(track, i, followed, lastSeen + T.lostMs) ? null : near;
      }
    }
    if (pick) { cur = pick; lastSeen = f.t; }
    out.push(pick);
  }
  return out;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1]!;
}

/** Unity-style critically damped smoothing with a speed limit; deterministic. */
function smoothDamp(cur: number, target: number, vel: number, smoothTime: number, maxSpeed: number, dt: number): [number, number] {
  const omega = 2 / smoothTime;
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const maxChange = maxSpeed * smoothTime;
  let change = Math.min(maxChange, Math.max(-maxChange, cur - target));
  const t0 = target;
  target = cur - change;
  const temp = (vel + omega * change) * dt;
  vel = (vel - omega * temp) * exp;
  let out = target + (change + temp) * exp;
  if (t0 - cur > 0 === out > t0) { out = t0; vel = 0; }
  return [out, vel];
}

/**
 * Which analysed frames open on a different picture: the followed face changes to one somewhere else and nobody is left
 * where it was (a cut in the footage, or one person gone and another found). The camera jumps there instead of gliding.
 * While the old face is still in view, a change of who is followed stays a glide.
 */
function jumps(track: FaceTrack, picks: ReadonlyArray<FaceBox | null>, acrossShare: number, downShare: number): boolean[] {
  // Only a direction the crop cuts off can jump: along the other one the whole picture is shown.
  const moved = (distance: number, share: number) => share < 0.999 && distance / 1000 > share / 2;
  let last: FaceBox | null = null;
  return picks.map((pick, i) => {
    if (!pick) return false;
    const before = last;
    last = pick;
    if (!before || samePlace(pick, before)) return false;
    if (track.frames[i]!.faces.some((b) => b.s >= REFRAME_TUNING.minScore && samePlace(b, before))) return false;
    return moved(Math.abs(midX(pick) - midX(before)), acrossShare) || moved(Math.abs(midY(pick) - midY(before)), downShare);
  });
}

/**
 * The crop keys for a whole video, in source time, or null when no face was found at all. `srcW`/`srcH` are the picture's
 * size (the share of width the crop shows decides how far the camera may go and how large the dead zone is).
 */
export function planReframe(track: FaceTrack, outW = 1080, outH = 1920, speech: readonly Speech[] = []): ReframeKey[] | null {
  // Once the speaker model has judged the faces, who is talking decides; otherwise the largest, steadiest face does.
  if (hasSpeakerScores(track)) return planSpeakerReframe(track, speech, outW, outH)?.keys ?? null;
  const faces = pickMainFaces(track);
  if (!faces.some((f) => f !== null)) return null;
  const acrossShare = cropWidthShare(track.width, track.height, outW, outH);
  const downShare = cropHeightShare(track.width, track.height, outW, outH);
  const cuts = jumps(track, faces, acrossShare, downShare);
  const centres = (of: (b: FaceBox) => number) => track.frames.map((f, i) => ({ t: f.t, c: faces[i] ? of(faces[i]!) * (X_SCALE / 1000) : null, cut: cuts[i]! }));
  const across = follow(centres((b) => b.x + b.w / 2), acrossShare, track.durationMs, track.sampleMs);
  // Something is cut top and bottom only when the video is taller than the output (at 9:16: taller than 9:16).
  if (downShare >= 0.999) return across;
  const down = follow(centres((b) => b.y + b.h / 2), downShare, track.durationMs, track.sampleMs);
  const times = [...new Set([...across, ...down].map((k) => k.t))].sort((a, b) => a - b);
  const merged = times.map((t) => ({ t, x: clampX(pathAt(across, t)), y: clampX(pathAt(down, t)) }));
  // The path of a whole video; each clip takes its own part and is held to the per-clip limit there.
  return fitKeys(merged, REFRAME_LIMITS.maxPlanKeys);
}

/** The virtual camera in one direction. `share` is how much of the picture the crop shows that way. */
export function follow(raw: Array<{ t: number; c: number | null; cut: boolean }>, share: number, durationMs: number, sampleMs: number): ReframeKey[] {
  const T = REFRAME_TUNING;
  const half = (share / 2) * X_SCALE;
  const lo = half;
  const hi = X_SCALE - half;
  const clampC = (c: number) => (lo > hi ? X_SCALE / 2 : Math.min(hi, Math.max(lo, c)));

  // Missing frames carry the last known value.
  const seen = raw.filter((r) => r.c !== null);
  let last = seen[0]!.c!;
  const filled = raw.map((r) => { if (r.c !== null) last = r.c; return { t: r.t, c: last, cut: r.cut }; });

  // One run per picture: nothing is smoothed, or looked ahead to, across a jump.
  const runs: Array<typeof filled> = [];
  for (const p of filled) { if (p.cut || !runs.length) runs.push([]); runs[runs.length - 1]!.push(p); }

  const W = T.medianWindow;
  const dt = 1 / 30;
  const dead = T.deadZoneOfCrop * share * X_SCALE;
  // The cut itself happened somewhere between the two frames looked at.
  const startOf = (run: typeof filled, r: number): number => (r === 0 ? run[0]!.t : run[0]!.t - Math.floor(sampleMs / 2));
  const samples: ReframeKey[] = [];
  runs.forEach((run, r) => {
    const smooth = run.map((p, i) => ({ t: p.t, c: clampC(median(run.slice(Math.max(0, i - (W >> 1)), i + (W >> 1) + 1).map((q) => q.c))) }));
    const targetAt = (t: number): number => {
      const a = smooth;
      if (t <= a[0]!.t) return a[0]!.c;
      if (t >= a[a.length - 1]!.t) return a[a.length - 1]!.c;
      let l = 0; let h = a.length - 1;
      while (l < h - 1) { const m = (l + h) >> 1; if (a[m]!.t <= t) l = m; else h = m; }
      return a[l]!.c + ((a[h]!.c - a[l]!.c) * (t - a[l]!.t)) / (a[h]!.t - a[l]!.t);
    };
    // Simulate the camera at 30 Hz over this run.
    const t0 = startOf(run, r);
    const next = runs[r + 1];
    const t1 = next ? startOf(next, r + 1) - 1 : Math.max(run[run.length - 1]!.t, durationMs);
    let p = smooth[0]!.c;
    let v = 0;
    let moving = false;
    let at = t0;
    samples.push({ t: Math.round(t0), x: p });
    for (let t = t0 + dt * 1000; t <= t1 + 1e-6; t += dt * 1000) {
      const c = targetAt(t + T.leadMs);
      if (!moving && Math.abs(c - p) > dead) moving = true;
      if (moving) {
        [p, v] = smoothDamp(p, c, v, T.smoothTimeS, T.maxSpeedPerS * X_SCALE, dt);
        if (Math.abs(c - p) < T.settle && Math.abs(v) < T.settle * 2) { moving = false; v = 0; }
      }
      at = Math.round(t);
      samples.push({ t: at, x: p });
    }
    // Hold to the last moment before the jump, so that nothing glides into it.
    if (next && Math.round(t1) > at) samples.push({ t: Math.round(t1), x: p });
  });

  // Few keys: simplify, widening the tolerance only if the list would not fit a plan.
  let tol: number = T.tolerance;
  let keys = simplifyKeys(samples, tol);
  while (keys.length > REFRAME_LIMITS.maxPlanKeys) { tol *= 2; keys = simplifyKeys(samples, tol); }
  // Whole-number x, strictly increasing t.
  const out: ReframeKey[] = [];
  for (const k of keys) {
    const x = clampX(k.x);
    const prev = out[out.length - 1];
    if (prev && prev.t >= k.t) continue;
    out.push({ t: k.t, x });
  }
  return out;
}

export interface ReframeMetrics {
  /** Analysed frames with a followed face. */
  framesWithFace: number;
  /** Share of those frames in which the whole face box is inside the crop (0..1). */
  inCrop: number;
  /** How many times the camera changed direction by more than a small step. A still camera plus clean pans keeps this low. */
  reversals: number;
  /** Fastest camera speed, as a share of the picture width per second. */
  maxSpeedPerS: number;
  keyCount: number;
}

/** Numbers that describe a crop path against a face track. Used by tests and by the owner's report script. */
export function reframeMetrics(track: FaceTrack, keys: readonly ReframeKey[], outW = 1080, outH = 1920): ReframeMetrics {
  const share = cropWidthShare(track.width, track.height, outW, outH);
  const faces = pickMainFaces(track);
  let withFace = 0; let inside = 0;
  track.frames.forEach((f, i) => {
    const b = faces[i];
    if (!b) return;
    withFace++;
    const left = Math.min(1 - share, Math.max(0, pathAt(keys, f.t) / X_SCALE - share / 2));
    if (b.x / 1000 >= left - 1e-9 && (b.x + b.w) / 1000 <= left + share + 1e-9) inside++;
  });
  // Direction changes and speed from the path itself, at 30 Hz.
  let reversals = 0; let maxSpeed = 0; let prevDir = 0;
  if (keys.length > 0) {
    const a = keys[0]!.t; const b = keys[keys.length - 1]!.t;
    let prev = pathAt(keys, a);
    for (let t = a + 1000 / 30; t <= b + 1e-6; t += 1000 / 30) {
      const cur = pathAt(keys, t);
      const d = cur - prev;
      maxSpeed = Math.max(maxSpeed, (Math.abs(d) / X_SCALE) * 30);
      if (Math.abs(d) > 0.5) { const dir = Math.sign(d); if (prevDir !== 0 && dir !== prevDir) reversals++; prevDir = dir; }
      prev = cur;
    }
  }
  return { framesWithFace: withFace, inCrop: withFace ? inside / withFace : 1, reversals, maxSpeedPerS: maxSpeed, keyCount: keys.length };
}

/** Time between analysed frames: 5 a second, fewer for a very long video so the track stays under the frame limit. */
export function faceSampleMs(durationMs: number): number {
  const base = 200;
  const cap = FACE_TRACK_LIMITS.maxFrames * 0.3; // keep well under the limit, and the detector's time bounded
  return Math.max(base, Math.ceil(durationMs / cap));
}
