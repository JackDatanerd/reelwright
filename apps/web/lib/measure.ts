// Session 16: take the measurements the hook checks need, from the opening pieces and the last piece of the timeline.
// The outside world is passed in (so the logic is tested with fakes), like findFaces. A measurement that cannot be taken
// is left out (the check then says "unknown" and why); it is never guessed. Only footage that is in the video counts.
import { FX, HOOK_CHECK_LIMITS as L, X_SCALE, firstFaceMs, firstSoundHit, outputMs, pathAt, pathYAt, zoomAt, unwarp, warp, type ReframeKey, type SpeedKey, meanAbsDiff, parseFaceTrack, type EndCardSpec, type FaceBox, type HookInput, type Project } from "@reelwright/core";
import type { Grab } from "./frame-source";
import { viewRect, type View } from "./view";

export interface Piece {
  assetId: string; srcStart: number; srcEnd: number;
  /** Session 22: the clip's speed; absent = normal. */
  speed?: SpeedKey[];
  /** The crop keys of the shape being looked at; absent = the whole picture. */
  keys?: readonly ReframeKey[] | undefined;
  punch?: boolean | undefined;
}
export interface MeasureDeps {
  playback(assetId: string): Promise<{ videoUrl: string; waveformUrl: string | null }>;
  waveform(url: string): Promise<{ peaksPerSec: number; peaks: number[] } | null>;
  /** The faces already found for a video, or null (never starts a job: finding faces is an explicit click). */
  faces(assetId: string): Promise<unknown | null>;
  grab: Grab;
  /** The end card drawn at the size the pictures are read at (RGBA). */
  card?(spec: EndCardSpec, size: { w: number; h: number }): Promise<ArrayLike<number>>;
}

export const MEASURE_TEXT = {
  noFaces: "Faces have not been found for this video yet. Use Auto-reframe (Framing) to find them, then this check can run.",
  facesFailed: "The faces of this video could not be read. Press Measure again.",
  noSound: "This video has no sound track to read.",
  noMusicWave: "The sound shape of the music could not be loaded.",
  noWave: "The sound shape of the first clip could not be loaded.",
  cors: "The browser may not read pictures from the video storage (it needs a CORS header). Playback is not affected.",
  noPicture: "The picture could not be read.",
} as const;

/** The project's music, as far as the opening goes: it starts with the video, `startMs` into the track. */
export interface OpeningMusic { assetId: string; startMs: number; gainDb: number }
export const openingMusic = (p: Pick<Project, "music"> | null | undefined): OpeningMusic | null =>
  p?.music ? { assetId: p.music.assetId, startMs: p.music.startMs ?? 0, gainDb: p.music.gainDb } : null;

/**
 * When the music is first heard in the opening, at the volume it is mixed at (ducking is left out: it only happens under
 * speech, which is then the sound). null = not within the window.
 */
async function musicHitMs(music: OpeningMusic, deps: MeasureDeps): Promise<number | null> {
  const url = (await deps.playback(music.assetId)).waveformUrl;
  const wave = url ? await deps.waveform(url) : null;
  if (!wave || !(wave.peaksPerSec > 0)) throw new Error("no waveform");
  const gain = Math.pow(10, music.gainDb / 20);
  const from = Math.round((music.startMs * wave.peaksPerSec) / 1000);
  const heard = wave.peaks.slice(from, from + Math.ceil((L.windowMs * wave.peaksPerSec) / 1000) + 1).map((v) => v * gain);
  return firstSoundHit(heard, wave.peaksPerSec, 0, L.windowMs);
}

const FIRST_WIDTH = 72;
const PORTRAIT = { width: 1080, height: 1920 };

/** What a piece puts on screen at a moment of its source. */
export function viewOf(p: Pick<Piece, "keys" | "punch">, srcMs: number, out: View["out"] = PORTRAIT): View {
  const fill = p.keys && p.keys.length ? zoomAt(p.keys, srcMs) : 0;
  const keys = fill ? p.keys! : null;
  return { centre: keys ? { x: pathAt(keys, srcMs), y: pathYAt(keys, srcMs) } : null, ...(keys && fill !== 100 ? { fill } : {}), zoom: p.punch ? FX.punchZoom : 1, out };
}

/** Whether the framing keeps at least half of this face in the picture. */
function inPicture(face: FaceBox, track: { width: number; height: number }, view: View): boolean {
  const { width, height } = view.out;
  const p = viewRect(track.width, track.height, view, width, height);
  const x = p.x + (face.x / 1000) * p.w, y = p.y + (face.y / 1000) * p.h;
  const w = (face.w / 1000) * p.w, h = (face.h / 1000) * p.h;
  const seen = Math.max(0, Math.min(width, x + w) - Math.max(0, x)) * Math.max(0, Math.min(height, y + h) - Math.max(0, y));
  return seen >= (w * h) / 2;
}

const lengthOf = (p: Piece): number => outputMs(p.speed, p.srcStart, p.srcEnd);
/** The source moment `outMs` of output into a piece, never past its end. Follows speed ramps exactly. */
const sourceAt = (p: Piece, outMs: number): number => Math.min(p.srcEnd, Math.round(unwarp(p.speed, warp(p.speed, p.srcStart) + Math.max(0, outMs))));

interface Placed { piece: Piece; at: number; length: number }
/** The pieces that play during the first `windowMs` of output, with where each starts. */
export function openingPieces(pieces: readonly Piece[], windowMs: number = L.windowMs): Placed[] {
  const out: Placed[] = [];
  let at = 0;
  for (const piece of pieces) {
    if (at >= windowMs) break;
    const length = lengthOf(piece);
    out.push({ piece, at, length });
    at += length;
  }
  return out;
}

/** Which piece, and which moment of its video, is on screen at `outMs`. */
function locate(head: readonly Placed[], outMs: number): { piece: Piece; srcMs: number } {
  const p = head.find((x) => outMs < x.at + x.length) ?? head[head.length - 1]!;
  return { piece: p.piece, srcMs: Math.max(p.piece.srcStart, Math.min(p.piece.srcEnd - 1, sourceAt(p.piece, outMs - p.at))) };
}

/**
 * `opening` is the timeline from its first piece (one piece, or as many as cover the first 3 seconds); `last` is its
 * final piece. `shape` is the output shape being looked at.
 */
export async function measureHook(opening: Piece | readonly Piece[], last: Piece, deps: MeasureDeps, shape: View["out"] = PORTRAIT, endCard: EndCardSpec | null = null, music: OpeningMusic | null = null): Promise<Pick<HookInput, "faceFirstMs" | "faceCut" | "soundHitMs" | "motion" | "loop" | "why">> {
  const out: Pick<HookInput, "faceFirstMs" | "faceCut" | "soundHitMs" | "motion" | "loop" | "why"> = { why: {} };
  const why = out.why!;
  const head = openingPieces(Array.isArray(opening) ? opening : [opening as Piece]);
  const first = head[0]!.piece;

  const plays = new Map<string, ReturnType<MeasureDeps["playback"]>>();
  const playback = (id: string) => { let p = plays.get(id); if (!p) { p = deps.playback(id); plays.set(id, p); } return p; };
  let play: Awaited<ReturnType<MeasureDeps["playback"]>> | null = null;
  try { play = await playback(first.assetId); } catch { /* every picture and sound check below says why */ }

  // faces: only what has already been found
  const tracks = new Map<string, unknown>();
  let faceAt: number | null = null;
  let faceUnknown: string | null = null;
  let faceHidden = false;
  for (const { piece, at } of head) {
    try {
      if (!tracks.has(piece.assetId)) tracks.set(piece.assetId, await deps.faces(piece.assetId));
      const raw = tracks.get(piece.assetId);
      const t = raw === null ? null : parseFaceTrack(raw);
      if (!t || !t.ok) { faceUnknown = MEASURE_TEXT.noFaces; break; }
      const end = sourceAt(piece, L.windowMs - at);
      // the moment a piece ends is already the next piece
      const span = end - piece.srcStart - (end >= piece.srcEnd ? 1 : 0);
      const found = firstFaceMs(t.track.frames, piece.srcStart, span, (face, ms) => inPicture(face, t.track, viewOf(piece, ms, shape)));
      // Only an early face matters to the rule, so only an early one that is cut off is said to be.
      if (found === null && firstFaceMs(t.track.frames, piece.srcStart, span) !== null) faceHidden = true;
      if (found !== null) { faceAt = at + outputMs(piece.speed, piece.srcStart, piece.srcStart + found); break; }
    } catch { faceUnknown = MEASURE_TEXT.facesFailed; break; }
  }
  if (faceUnknown) why.face = faceUnknown;
  else { out.faceFirstMs = faceAt; if (faceAt === null && faceHidden) out.faceCut = true; }

  // sound: what is heard, piece after piece, then one search over it
  if (!play) why.sound = MEASURE_TEXT.noWave;
  else {
    const heard: number[] = [];
    let perSec = 0;
    let failed = false;
    let any = false;
    const waves = new Map<string, Awaited<ReturnType<MeasureDeps["waveform"]>>>();
    for (const { piece, at, length } of head) {
      let wave: Awaited<ReturnType<MeasureDeps["waveform"]>> = null;
      try {
        const url = (await playback(piece.assetId)).waveformUrl;
        if (url) {
          if (!waves.has(piece.assetId)) waves.set(piece.assetId, await deps.waveform(url));
          wave = waves.get(piece.assetId) ?? null;
          if (!wave || !(wave.peaksPerSec > 0)) { failed = true; break; }
          any = true;
        }
      } catch { failed = true; break; }
      perSec ||= wave?.peaksPerSec ?? 100;
      const step = 1000 / perSec;
      while (heard.length * step < at + length && heard.length * step <= L.windowMs) {
        const from = heard.length * step - at;
        let peak = 0;
        if (wave) {
          const i0 = Math.round((sourceAt(piece, from) * wave.peaksPerSec) / 1000);
          const i1 = Math.max(i0 + 1, Math.round((sourceAt(piece, from + step) * wave.peaksPerSec) / 1000));
          for (let i = i0; i < i1 && i < wave.peaks.length; i++) peak = Math.max(peak, wave.peaks[i]!);
        }
        heard.push(peak);
      }
    }
    const hit = perSec ? firstSoundHit(heard, perSec, 0, L.windowMs) : null;
    if (hit !== null) out.soundHitMs = hit;
    else if (failed) why.sound = MEASURE_TEXT.noWave;
    else if (!any) why.sound = MEASURE_TEXT.noSound;
    else out.soundHitMs = null;
  }

  // the music plays under the first frame too, so it can be the first hit
  if (music) {
    try {
      const at = await musicHitMs(music, deps);
      if (at !== null) { out.soundHitMs = Math.min(out.soundHitMs ?? at, at); delete why.sound; }
    } catch {
      // Without the music's shape, "nothing is heard" cannot be said.
      if (out.soundHitMs === undefined || out.soundHitMs === null) { delete out.soundHitMs; why.sound ??= MEASURE_TEXT.noMusicWave; }
    }
  }

  // pictures, as framed
  if (!play) { why.motion = MEASURE_TEXT.noPicture; why.loop = MEASURE_TEXT.noPicture; return out; }
  const reason = (r: string) => (r === "cors" ? MEASURE_TEXT.cors : MEASURE_TEXT.noPicture);
  const size = { w: FIRST_WIDTH, h: Math.round((FIRST_WIDTH * shape.height) / shape.width) };
  const read = async (spots: ReadonlyArray<{ piece: Piece; srcMs: number }>) => {
    const frames = [];
    // one request per video, in the order asked for
    for (let i = 0; i < spots.length;) {
      let j = i + 1;
      while (j < spots.length && spots[j]!.piece.assetId === spots[i]!.piece.assetId) j++;
      const mine = spots.slice(i, j);
      const url = (await playback(mine[0]!.piece.assetId)).videoUrl;
      const got = await deps.grab(url, mine.map((s) => s.srcMs / 1000), size, mine.map((s) => viewOf(s.piece, s.srcMs, shape)));
      if (!got.ok) return got;
      frames.push(...got.frames);
      i = j;
    }
    return { ok: true as const, frames };
  };
  let start: Awaited<ReturnType<typeof read>>;
  try { start = await read([locate(head, 0), locate(head, L.motionGapMs)]); } catch { why.motion = MEASURE_TEXT.noPicture; why.loop = MEASURE_TEXT.noPicture; return out; }
  if (!start.ok) { why.motion = reason(start.reason); why.loop = reason(start.reason); return out; }
  out.motion = meanAbsDiff(start.frames[0]!.data, start.frames[1]!.data);
  try {
    // With an end card the exported video ends on the card, not on the last clip.
    if (endCard) {
      if (!deps.card) { why.loop = MEASURE_TEXT.noPicture; return out; }
      out.loop = meanAbsDiff(start.frames[0]!.data, await deps.card(endCard, size));
      return out;
    }
    const srcMs = Math.max(last.srcStart, Math.round(unwarp(last.speed, warp(last.speed, last.srcEnd) - 80)));
    const end = await read([{ piece: last, srcMs }]);
    if (!end.ok) { why.loop = reason(end.reason); return out; }
    out.loop = meanAbsDiff(start.frames[0]!.data, end.frames[0]!.data);
  } catch { why.loop = MEASURE_TEXT.noPicture; }
  return out;
}

/** The pieces to measure and a name for them: when the name changes, measure again. */
export function hookPieces<S extends { clipId: string; assetId: string; srcStart: number; srcEnd: number; speed?: SpeedKey[] }>(
  segments: readonly S[], framing: (clipId: string) => { keys?: readonly ReframeKey[] | null | undefined; punch?: boolean | undefined },
): { opening: Piece[]; last: Piece; key: string } | null {
  if (!segments.length) return null;
  const piece = (s: S): Piece => {
    const f = framing(s.clipId);
    return { assetId: s.assetId, srcStart: s.srcStart, srcEnd: s.srcEnd, ...(s.speed ? { speed: s.speed } : {}), ...(f.keys?.length ? { keys: f.keys } : {}), ...(f.punch ? { punch: true } : {}) };
  };
  const all: Piece[] = [];
  for (const s of segments) { all.push(piece(s)); if (openingPieces(all).reduce((n, p) => n + p.length, 0) >= L.windowMs) break; }
  const last = piece(segments[segments.length - 1]!);
  return { opening: all, last, key: JSON.stringify([all, last, X_SCALE]) };
}
