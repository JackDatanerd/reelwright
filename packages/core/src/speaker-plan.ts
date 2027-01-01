import { linkDistance, linkTracks, midX, midY, type Tracklet } from "./face-tracks";
import { REFRAME_LIMITS, X_SCALE, clampX, cropHeightShare, cropWidthShare, fitKeys, pathAt, type ReframeKey } from "./reframe";
import type { Project } from "./types";
import { REFRAME_TUNING, follow, type FaceBox, type FaceTrack } from "./reframe-plan";

// Who should be on screen. The speaker model has scored each face ("is this one talking aloud?", FaceBox.v); the
// transcript says when words are being said and, when it could tell voices apart, by which voice. From the two this
// chooses, moment by moment, one person, or the whole picture when no choice can be trusted; then it frames that
// person closely enough to leave the others out, and cuts (never pans) from one person to the next.

export const SPEAKER_TUNING = {
  /** Words of one voice closer than this are one turn (ms). Without voices, a shorter pause already ends a turn. */
  turnGapMs: 1000,
  phraseGapMs: 500,
  /** A score (model ×10) a face needs to count as talking, and the lead it needs over the next face. */
  speaking: 0,
  margin: 8,
  /** Against the turn's choice, another face must be clearly talking for this long to take the screen (ms). */
  overruleMs: 1500,
  overrule: 10,
  /** No shot is shorter than this (ms): a "yes" or a laugh from someone else does not move the picture. */
  minShotMs: 1200,
  /** The cut comes this much before the new person's first word (ms). */
  leadMs: 200,
  /** A face missed for up to this long is still taken to be where it was (ms). */
  holdFaceMs: 1000,
  /** The face's scores are averaged over this much on either side (ms). */
  smoothMs: 400,
} as const;

/** When something was said (source ms), and by which voice when the transcriber could tell. */
export interface Speech { start: number; end: number; speaker?: string }

/** A stretch of the video and what is shown in it: one person (`seat`), or everything (null). */
export interface Shot { start: number; end: number; seat: number | null; zoom: number }

export interface SpeakerPlan { keys: ReframeKey[]; shots: Shot[] }

export const hasSpeakerScores = (track: FaceTrack): boolean => track.frames.some((f) => f.faces.some((b) => b.v !== undefined));

/** What was said in one video, for the planner. Words put in by hand have no real time of their own and are left out. */
export const speechOf = (p: Project, assetId: string): Speech[] =>
  p.tokens.filter((t) => t.assetId === assetId && t.kind === "word" && !t.estimated && t.end > t.start)
    .map((t) => ({ start: t.start, end: t.end, ...(t.speaker === undefined ? {} : { speaker: t.speaker }) }));

export interface Turn { start: number; end: number; speaker?: string }

export function turnsOf(speech: readonly Speech[]): Turn[] {
  const out: Turn[] = [];
  for (const w of [...speech].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    const gap = w.speaker === undefined ? SPEAKER_TUNING.phraseGapMs : SPEAKER_TUNING.turnGapMs;
    if (last && last.speaker === w.speaker && w.start - last.end <= gap) last.end = Math.max(last.end, w.end);
    else out.push({ start: w.start, end: w.end, ...(w.speaker === undefined ? {} : { speaker: w.speaker }) });
  }
  return out;
}

const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1]!; };
const medianBox = (t: Tracklet): FaceBox => ({
  x: median(t.points.map((p) => p.box.x)), y: median(t.points.map((p) => p.box.y)),
  w: median(t.points.map((p) => p.box.w)), h: median(t.points.map((p) => p.box.h)), s: 1,
});

/** A face in one picture, and the place ("seat") it belongs to. */
interface Seen { seat: number; box: FaceBox; real: boolean }

/**
 * Tracks that sit in the same place at different times are taken to be the same person: a meeting tile, or a chair.
 * Returns, for every analysed picture, who is where.
 */
function seatsOf(track: FaceTrack): Seen[][] {
  const T = SPEAKER_TUNING;
  const lines = linkTracks(track.frames, REFRAME_TUNING.minScore)
    // A face in a single picture is a detector slip, unless it is all the video has.
    .filter((t, _, all) => t.points.length > 1 || all.length === 1 || track.frames.length < 4)
    .sort((a, b) => a.points[0]!.frame - b.points[0]!.frame);
  const seats: Array<{ box: FaceBox; busy: Set<number> }> = [];
  const perFrame: Seen[][] = track.frames.map(() => []);
  for (const line of lines) {
    const box = medianBox(line);
    let best = -1, near = Infinity;
    seats.forEach((s, i) => {
      const d = linkDistance(s.box, box);
      if (d !== null && d < near && !line.points.some((p) => s.busy.has(p.frame))) { best = i; near = d; }
    });
    if (best < 0) best = seats.push({ box, busy: new Set() }) - 1;
    for (const p of line.points) { seats[best]!.busy.add(p.frame); perFrame[p.frame]!.push({ seat: best, box: p.box, real: true }); }
  }
  // Carry a face over a short miss, so that one blink of the detector does not look like someone leaving.
  const hold = Math.floor(T.holdFaceMs / track.sampleMs);
  const last = new Map<number, { frame: number; box: FaceBox }>();
  const filled = perFrame.map((list) => [...list]);
  perFrame.forEach((list, i) => {
    for (const seen of list) {
      const before = last.get(seen.seat);
      if (before && i - before.frame > 1 && i - before.frame - 1 <= hold) for (let j = before.frame + 1; j < i; j++) {
        // Not where someone else was found meanwhile: the layout changed there.
        if (!filled[j]!.some((o) => linkDistance(o.box, before.box) !== null)) filled[j]!.push({ seat: seen.seat, box: before.box, real: false });
      }
      last.set(seen.seat, { frame: i, box: seen.box });
    }
  });
  return filled;
}

/** Averages of the scores a seat has over the given pictures; undefined when it was never judged in them. */
function meanScore(seen: readonly Seen[][], frames: readonly number[], seat: number): number | undefined {
  let sum = 0, n = 0;
  for (const i of frames) for (const f of seen[i]!) if (f.seat === seat && f.real && f.box.v !== undefined) { sum += f.box.v; n++; }
  return n ? sum / n : undefined;
}

/** The clear winner among the seats, or null: talking, and well ahead of everyone else who is there. */
function winner(seats: readonly number[], score: (seat: number) => number | undefined): number | null {
  const T = SPEAKER_TUNING;
  const ranked = seats.map((s) => ({ s, v: score(s) })).filter((r): r is { s: number; v: number } => r.v !== undefined).sort((a, b) => b.v - a.v);
  const [first, second] = ranked;
  if (!first || first.v <= T.speaking) return null;
  if (second && first.v - second.v < T.margin) return null;
  return first.s;
}

/** Who to show in each analysed picture: a seat, or null for the whole picture. */
function choose(track: FaceTrack, seen: Seen[][], speech: readonly Speech[]): Array<number | null> {
  const T = SPEAKER_TUNING;
  const times = track.frames.map((f) => f.t);
  const indexAt = (t: number) => { let lo = 0, hi = times.length; while (lo < hi) { const m = (lo + hi) >> 1; if (times[m]! < t) lo = m + 1; else hi = m; } return lo; };
  const span = (a: number, b: number) => { const out: number[] = []; for (let i = indexAt(a - track.sampleMs / 2); i < times.length && times[i]! <= b + track.sampleMs / 2; i++) out.push(i); return out; };
  const reach = Math.round(T.smoothMs / track.sampleMs);
  const around = (i: number) => { const out: number[] = []; for (let j = Math.max(0, i - reach); j <= Math.min(times.length - 1, i + reach); j++) out.push(j); return out; };

  const turns = turnsOf(speech);
  // What each voice's face usually scores while that voice is heard: it settles turns too short to judge alone.
  const byVoice = new Map<string, number[]>();
  for (const t of turns) if (t.speaker !== undefined) { const list = byVoice.get(t.speaker) ?? []; list.push(...span(t.start, t.end)); byVoice.set(t.speaker, list); }
  const usual = new Map<string, Map<number, number | undefined>>();
  const usualOf = (voice: string, seat: number) => {
    let m = usual.get(voice);
    if (!m) usual.set(voice, (m = new Map()));
    if (!m.has(seat)) m.set(seat, meanScore(seen, byVoice.get(voice)!, seat));
    return m.get(seat);
  };

  // The turn each picture belongs to, counting from the cut a little before its first word.
  const turnAt: Array<number | null> = times.map(() => null);
  turns.forEach((t, k) => { for (const i of span(t.start - T.leadMs, t.end)) if (turnAt[i] === null || times[i]! >= t.start - T.leadMs) turnAt[i] = k; });
  const frames = turns.map((t) => span(t.start, t.end));
  const inTurn = turns.map(() => new Map<number, number | undefined>());

  const out: Array<number | null> = [];
  let current: number | null = null;
  let other: { seat: number; since: number } | null = null;
  times.forEach((t, i) => {
    const here = [...new Set(seen[i]!.map((f) => f.seat))];
    if (here.length === 0) { out.push((current = null)); other = null; return; }
    if (here.length === 1) { out.push((current = here[0]!)); other = null; return; }
    const local = (seat: number) => meanScore(seen, around(i), seat);
    const k = turnAt[i];
    const kept = current !== null && here.includes(current) ? current : null;
    let pick: number | null = null;
    if (speech.length === 0) {
      // No transcript: go by the faces alone.
      pick = winner(here, local) ?? kept;
    } else if (k !== null && k !== undefined) {
      const turn = turns[k]!;
      const ofTurn = (seat: number) => { const m = inTurn[k]!; if (!m.has(seat)) m.set(seat, meanScore(seen, frames[k]!, seat)); return m.get(seat); };
      pick = winner(here, (seat) => {
        const a = ofTurn(seat), b = turn.speaker === undefined ? undefined : usualOf(turn.speaker, seat);
        return a === undefined ? b : b === undefined ? a : a * 0.7 + b * 0.3;
      });
      if (pick === null && turn.speaker !== undefined) pick = winner(here, (seat) => usualOf(turn.speaker!, seat));
      // Within the turn, someone else is plainly the one talking and the chosen face plainly is not: a second voice the
      // transcriber did not separate. It has to last.
      const clear = winner(here, local);
      const chosen = pick ?? kept;
      if (clear !== null && clear !== chosen && local(clear)! >= T.overrule && (chosen === null || (local(chosen) ?? 0) < -T.speaking)) {
        if (other?.seat !== clear) other = { seat: clear, since: t };
        if (t - other.since >= T.overruleMs || current === clear) pick = clear;
      } else other = null;
      // Unsure: stay on the person already shown only while the same turn goes on; a new voice we cannot place gets everyone.
      if (pick === null && kept !== null && i > 0 && turnAt[i - 1] === k) pick = kept;
    } else {
      pick = kept;
    }
    out.push((current = pick));
  });
  return out;
}

/** Runs of the same choice, none shorter than the shortest shot. */
function shotsOf(track: FaceTrack, seen: Seen[][], picks: ReadonlyArray<number | null>): Array<{ from: number; to: number; seat: number | null }> {
  const runs: Array<{ from: number; to: number; seat: number | null }> = [];
  picks.forEach((seat, i) => { const last = runs[runs.length - 1]; if (last && last.seat === seat) last.to = i; else runs.push({ from: i, to: i, seat }); });
  const min = Math.ceil(SPEAKER_TUNING.minShotMs / track.sampleMs);
  // Someone who is not in the picture cannot stay on screen: a short run may only be absorbed where its neighbour is seen.
  const canCover = (seat: number | null, r: { from: number; to: number }) => {
    if (seat === null) return true;
    for (let i = r.from; i <= r.to; i++) if (!seen[i]!.some((f) => f.seat === seat)) return false;
    return true;
  };
  for (let again = true; again;) {
    again = false;
    const shortest = runs.map((r, i) => ({ i, n: r.to - r.from + 1 })).filter((r) => r.n < min).sort((a, b) => a.n - b.n);
    for (const { i } of shortest) {
      const r = runs[i]!, before = runs[i - 1], after = runs[i + 1];
      if (before && canCover(before.seat, r)) before.to = r.to;
      else if (after && canCover(after.seat, r)) after.from = r.from;
      else continue;
      runs.splice(i, 1);
      for (let j = runs.length - 1; j > 0; j--) if (runs[j]!.seat === runs[j - 1]!.seat) { runs[j - 1]!.to = runs[j]!.to; runs.splice(j, 1); }
      again = true;
      break;
    }
  }
  return runs;
}

const ZOOMS = [100, 125, 150, 175, 200, 250, 300] as const;

/**
 * How close to go on one face: close enough that nobody else is in the window, and that a small face fills a fair part
 * of it, but never so close that the face no longer fits with room around it.
 */
function zoomFor(mine: readonly FaceBox[], others: ReadonlyArray<readonly FaceBox[]>, across: number, down: number): number {
  const fits = (z: number) => mine.every((b) => b.w / 1000 <= (across * 100 / z) * 0.75 && b.h / 1000 <= (down * 100 / z) * 0.6);
  /** Share of pictures in which some other face's middle is inside the window. */
  const crowded = (z: number) => {
    const w = (across * 100 / z) * 1000, h = (down * 100 / z) * 1000;
    let bad = 0;
    mine.forEach((b, i) => {
      const left = Math.min(1000 - w, Math.max(0, midX(b) - w / 2));
      const top = Math.min(1000 - h, Math.max(0, midY(b) + h * 0.1 - h / 2));
      if (others[i]!.some((o) => midX(o) > left && midX(o) < left + w && midY(o) > top && midY(o) < top + h)) bad++;
    });
    return bad / mine.length;
  };
  if (others.every((o) => o.length === 0)) return 100;
  const possible = ZOOMS.filter((z) => z === 100 || fits(z));
  const clear = possible.filter((z) => crowded(z) <= 0.05);
  // A small face is brought up to about a fifth of the window's height.
  const size = median(mine.map((b) => b.h / 1000));
  const bigEnough = (z: number) => size / ((down * 100) / z) >= 0.2;
  if (clear.length) return clear.find(bigEnough) ?? clear[clear.length - 1]!;
  // Faces side by side so close that no window holds one alone: go as close as the face allows.
  return possible.reduce((a, b) => (crowded(b) < crowded(a) - 0.01 ? b : a), 100);
}

/** The keys for a whole video, or null when no face was found. */
export function planSpeakerReframe(track: FaceTrack, speech: readonly Speech[], outW = 1080, outH = 1920): SpeakerPlan | null {
  const T = SPEAKER_TUNING;
  if (!track.frames.some((f) => f.faces.some((b) => b.s >= REFRAME_TUNING.minScore))) return null;
  const across = cropWidthShare(track.width, track.height, outW, outH);
  const down = cropHeightShare(track.width, track.height, outW, outH);
  const seen = seatsOf(track);
  const runs = shotsOf(track, seen, choose(track, seen, speech));

  const startOf = (r: number): number => (r === 0 ? 0 : Math.max(0, track.frames[runs[r]!.from]!.t - Math.floor(track.sampleMs / 2)));
  const keys: ReframeKey[] = [];
  const shots: Shot[] = [];
  const push = (k: ReframeKey) => { if (!keys.length || k.t > keys[keys.length - 1]!.t) keys.push(k); };
  runs.forEach((run, r) => {
    const start = startOf(r);
    const end = r + 1 < runs.length ? startOf(r + 1) - 1 : Math.max(track.frames[run.to]!.t, track.durationMs);
    if (run.seat === null) {
      shots.push({ start, end, seat: null, zoom: 0 });
      push({ t: start, x: X_SCALE / 2, z: 0 });
      push({ t: end, x: X_SCALE / 2, z: 0 });
      return;
    }
    const mine: Array<{ t: number; box: FaceBox }> = [];
    const others: FaceBox[][] = [];
    for (let i = run.from; i <= run.to; i++) {
      const me = seen[i]!.find((f) => f.seat === run.seat);
      if (!me) continue;
      mine.push({ t: track.frames[i]!.t, box: me.box });
      others.push(seen[i]!.filter((f) => f.seat !== run.seat).map((f) => f.box));
    }
    const zoom = zoomFor(mine.map((m) => m.box), others, across, down);
    shots.push({ start, end, seat: run.seat, zoom });
    const wide = (across * 100) / zoom, tall = (down * 100) / zoom;
    const camera = (of: (b: FaceBox) => number, share: number) => {
      const raw = mine.map((m, i) => ({ t: i === 0 ? start : m.t, c: of(m.box) * (X_SCALE / 1000), cut: false }));
      return follow(raw, share, end, track.sampleMs);
    };
    const xs = camera(midX, wide);
    // Zoomed in, the face sits a little above the middle, as a camera operator would place it.
    const ys = tall < 0.999 ? camera((b) => midY(b) + tall * 100, tall) : null;
    const at = [...new Set([...xs, ...(ys ?? [])].map((k) => k.t))].sort((a, b) => a - b);
    for (const t of at) push({ t, x: clampX(pathAt(xs, t)), ...(ys ? { y: clampX(pathAt(ys, t)) } : {}), ...(zoom === 100 ? {} : { z: zoom }) });
    // Held to the last moment, so that nothing glides into the next cut.
    const last = keys[keys.length - 1]!;
    if (r + 1 < runs.length) push({ ...last, t: end });
  });
  return { keys: fitKeys(keys, REFRAME_LIMITS.maxPlanKeys), shots };
}

// ---- choosing by hand -----------------------------------------------------------------------------------------

/** One face in the picture at a moment, with the framing that would show it. Listed from left to right, top to bottom first. */
export interface FaceChoice { box: FaceBox; x: number; y: number; z: number }

/** The faces at source time `t`, for the person to say which one should be on screen. */
export function faceChoices(track: FaceTrack, t: number, outW = 1080, outH = 1920): FaceChoice[] {
  if (!track.frames.length) return [];
  // The picture nearest this moment. A long recording is searched in parts, so its place in the list says nothing.
  let i = 0;
  for (let lo = 0, hi = track.frames.length - 1; lo <= hi;) {
    const mid = (lo + hi) >> 1;
    if (track.frames[mid]!.t <= t) { i = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (i + 1 < track.frames.length && track.frames[i + 1]!.t - t < t - track.frames[i]!.t) i++;
  if (Math.abs(track.frames[i]!.t - t) > track.sampleMs * 2) return [];
  const faces = track.frames[i]!.faces.filter((b) => b.s >= REFRAME_TUNING.minScore);
  const across = cropWidthShare(track.width, track.height, outW, outH);
  const down = cropHeightShare(track.width, track.height, outW, outH);
  return [...faces]
    .sort((a, b) => (Math.abs(midY(a) - midY(b)) > Math.max(a.h, b.h) ? midY(a) - midY(b) : midX(a) - midX(b)))
    .map((box) => {
      const z = zoomFor([box], [faces.filter((o) => o !== box)], across, down);
      const tall = (down * 100) / z;
      return { box, x: clampX(midX(box) * 10), y: clampX((midY(box) + (tall < 0.999 ? tall * 100 : 0)) * 10), z };
    });
}
