import { clipSourceRange } from "./reframe-edit";
import type { FaceTrack } from "./reframe-plan";
import { savedTimeline, withTimeline } from "./saved";
import type { Project } from "./types";

// A long recording is not searched for faces from end to end: that would take longer than the recording itself.
// Only the parts a project actually uses are, and the track then holds pictures for those parts alone.

export type Range = [startMs: number, endMs: number];

/** Recordings up to this long are searched whole. */
export const FACES_WHOLE_MAX_MS = 10 * 60 * 1000;
/** The most of one recording that one search covers. */
export const FACES_SEARCH_MAX_MS = 20 * 60 * 1000;
export const FACES_MAX_RANGES = 60;
/** Searched either side of a line, so a small change of its ends does not need another search. */
const PAD_MS = 1500;

/** Sorted, and with overlapping or touching ranges made one. */
export function mergeRanges(ranges: readonly Range[]): Range[] {
  const out: Range[] = [];
  for (const [s, e] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/** No more than one search takes: the nearest neighbours are made one, which searches the little between them too. */
export function capRanges(ranges: readonly Range[], max: number = FACES_MAX_RANGES): Range[] {
  const out = mergeRanges(ranges.map(([s, e]) => [s, e] as Range));
  while (out.length > max) {
    let at = 1;
    for (let i = 2; i < out.length; i++) if (out[i]![0] - out[i - 1]![1] < out[at]![0] - out[at - 1]![1]) at = i;
    out[at - 1]![1] = out[at]![1];
    out.splice(at, 1);
  }
  return out;
}

export const rangesLength = (ranges: readonly Range[]): number => ranges.reduce((n, [s, e]) => n + e - s, 0);

/** The parts of one recording the timeline uses, with a little room around each. */
export function usedRanges(p: Project, assetId: string, durationMs: number): Range[] {
  const out: Range[] = [];
  for (const c of p.sequence) {
    if (c.assetId !== assetId) continue;
    const r = clipSourceRange(p, c);
    if (!r) continue;
    const s = Math.max(0, Math.floor(r.start - PAD_MS));
    const e = Math.min(durationMs, Math.ceil(r.end + PAD_MS));
    if (e > s) out.push([s, e]);
  }
  return mergeRanges(out);
}

/**
 * What the saved clips use of one recording. Searched along with the clip on screen when it all fits in one search, so
 * that switching between clips does not mean waiting for faces again.
 */
export function savedRanges(p: Project, assetId: string, durationMs: number): Range[] {
  return mergeRanges((p.saved?.clips ?? []).flatMap((c) => usedRanges(withTimeline(p, savedTimeline(p, c.id)!), assetId, durationMs)));
}

/** Runs of pictures with no hole in them, as [first index, last index]. */
function runsOf(track: FaceTrack): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  track.frames.forEach((f, i) => {
    const last = out[out.length - 1];
    if (last && f.t - track.frames[i - 1]!.t <= track.sampleMs * 1.5) last[1] = i;
    else out.push([i, i]);
  });
  return out;
}

/** Whether every range was searched. A couple of samples short at either end does not count. */
export function trackCovers(track: FaceTrack, ranges: readonly Range[]): boolean {
  const slack = track.sampleMs * 2;
  const runs = runsOf(track);
  return ranges.every(([s, e]) => runs.some(([a, b]) => track.frames[a]!.t <= s + slack && track.frames[b]!.t >= Math.min(e, track.durationMs) - slack));
}

/** What a track has searched, as ranges. */
export const searchedRanges = (track: FaceTrack): Range[] =>
  runsOf(track).map(([a, b]) => [track.frames[a]!.t, Math.min(track.durationMs, track.frames[b]!.t + track.sampleMs)] as Range);

/**
 * The unbroken part of the track that holds this moment of the source, so that a plan never carries one person over a
 * hole into another part. A track with no holes comes back as it is.
 */
export function segmentOf(track: FaceTrack, srcStartMs: number, srcEndMs: number): FaceTrack {
  const runs = runsOf(track);
  if (runs.length <= 1 && (!track.frames.length || track.frames[0]!.t < track.sampleMs)) return track;
  const middle = (srcStartMs + srcEndMs) / 2;
  const distance = ([a, b]: [number, number]) => Math.max(0, track.frames[a]!.t - middle, middle - track.frames[b]!.t);
  const [a, b] = runs.reduce((best, r) => (distance(r) < distance(best) ? r : best));
  const frames = track.frames.slice(a, b + 1);
  return { ...track, frames, durationMs: Math.min(track.durationMs, frames[frames.length - 1]!.t + track.sampleMs) };
}
