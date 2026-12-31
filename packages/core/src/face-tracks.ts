import type { FaceBox, FaceFrame } from "./reframe-plan";

// Joining the faces of successive pictures into tracks ("this is still the same face"), used both by the media worker
// (to feed the speaker model one face at a time) and by the planner.

export const LINK = {
  /** A face missing for longer than this starts a new track when it is seen again. */
  lostMs: 1500,
  /** Sizes further apart than this ratio (width) are not the same face. */
  maxGrowth: 1.8,
} as const;

export const midX = (b: FaceBox): number => b.x + b.w / 2;
export const midY = (b: FaceBox): number => b.y + b.h / 2;

/** How far apart two boxes are, in units of the larger box, or null when they cannot be the same face one step apart. */
export function linkDistance(a: FaceBox, b: FaceBox): number | null {
  if (Math.max(a.w, b.w) > Math.min(a.w, b.w) * LINK.maxGrowth) return null;
  const d = Math.hypot((midX(a) - midX(b)) / Math.max(a.w, b.w), (midY(a) - midY(b)) / Math.max(a.h, b.h));
  return d <= 0.8 ? d : null;
}

export interface TrackPoint { frame: number; t: number; box: FaceBox }
export interface Tracklet { id: number; points: TrackPoint[] }

/** Feeds pictures one at a time; each face of the picture comes back with the id of its track. */
export function faceLinker(): (t: number, faces: readonly FaceBox[]) => number[] {
  let next = 0;
  let live: Array<{ id: number; t: number; box: FaceBox }> = [];
  return (t, faces) => {
    live = live.filter((l) => t - l.t <= LINK.lostMs);
    const pairs: Array<{ d: number; f: number; l: number }> = [];
    faces.forEach((face, f) => live.forEach((l, i) => { const d = linkDistance(l.box, face); if (d !== null) pairs.push({ d, f, l: i }); }));
    pairs.sort((a, b) => a.d - b.d);
    const ids = new Array<number>(faces.length).fill(-1);
    const used = new Set<number>();
    for (const p of pairs) if (ids[p.f] === -1 && !used.has(p.l)) { ids[p.f] = live[p.l]!.id; used.add(p.l); }
    faces.forEach((face, f) => {
      if (ids[f] === -1) { ids[f] = next++; live.push({ id: ids[f]!, t, box: face }); return; }
      const l = live.find((x) => x.id === ids[f])!;
      l.t = t; l.box = face;
    });
    return ids;
  };
}

/** The whole video's tracks. */
export function linkTracks(frames: readonly FaceFrame[], minScore: number): Tracklet[] {
  const link = faceLinker();
  const tracks = new Map<number, Tracklet>();
  frames.forEach((f, frame) => {
    const faces = f.faces.filter((b) => b.s >= minScore);
    link(f.t, faces).forEach((id, i) => {
      let t = tracks.get(id);
      if (!t) tracks.set(id, (t = { id, points: [] }));
      t.points.push({ frame, t: f.t, box: faces[i]! });
    });
  });
  return [...tracks.values()];
}
