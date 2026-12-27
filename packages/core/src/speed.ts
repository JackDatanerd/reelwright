// Session 22: clip speed. The one place that knows how fast a moment of a video plays, so the time map, the preview and
// the export cannot disagree.
//
// A speed is a short list of keys in SOURCE time, like a reframe path: straight lines between them, held before the first
// and after the last. One key is a constant speed, two are a ramp. Because they sit in source time, a split, a reorder or
// a reused line carries them without any sums. Percent, whole numbers: 100 is normal.
//
// Output time comes from ONE function of source time: warp(s) = how long the video from 0 to s takes to play. A piece
// from a to b lasts round(warp(b)) - round(warp(a)) ms, so cutting it in two at any m gives exactly the same total.

export interface SpeedKey { t: number; pct: number }

export const SPEED = { minPct: 50, maxPct: 200, maxKeys: 8 } as const;

/** null when fine; otherwise what is wrong with a list of speed keys (for the parser and the validator). */
export function speedProblem(keys: unknown): string | null {
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > SPEED.maxKeys) return "an invalid number of speed keys";
  let last = -1;
  for (const k of keys as unknown[]) {
    const { t, pct } = (typeof k === "object" && k !== null ? k : {}) as { t?: unknown; pct?: unknown };
    if (typeof t !== "number" || !Number.isInteger(t) || t < 0 || t > 86_400_000) return "a speed key with an invalid time";
    if (typeof pct !== "number" || !Number.isInteger(pct) || pct < SPEED.minPct || pct > SPEED.maxPct) return "a speed outside 0.5x to 2x";
    if (t <= last) return "speed keys out of order";
    last = t;
  }
  return null;
}

/** True when the keys change nothing (no keys, or every one of them normal). */
export const isNormalSpeed = (keys: readonly SpeedKey[] | undefined): boolean => keys === undefined || keys.every((k) => k.pct === 100);

/** The one percent of a list of keys that never changes speed, else null. */
const constantPct = (keys: readonly SpeedKey[]): number | null => (keys.every((k) => k.pct === keys[0]!.pct) ? keys[0]!.pct : null);

/**
 * Whether two lists of keys play every moment of the source at the same speed. A constant speed is the same wherever its key
 * was put: the halves of a split that were each set to 1.5x play straight on.
 */
export function sameSpeed(a: readonly SpeedKey[] | undefined, b: readonly SpeedKey[] | undefined): boolean {
  if (isNormalSpeed(a) || isNormalSpeed(b)) return isNormalSpeed(a) && isNormalSpeed(b);
  const x = constantPct(a!), y = constantPct(b!);
  return x !== null || y !== null ? x === y : JSON.stringify(a) === JSON.stringify(b);
}

/** The speed (1 = normal) at a moment of the source. */
export function speedAt(keys: readonly SpeedKey[] | undefined, srcMs: number): number {
  if (keys === undefined || keys.length === 0) return 1;
  if (srcMs <= keys[0]!.t) return keys[0]!.pct / 100;
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1]!; const b = keys[i]!;
    if (srcMs <= b.t) return (a.pct + ((b.pct - a.pct) * (srcMs - a.t)) / (b.t - a.t)) / 100;
  }
  return keys[keys.length - 1]!.pct / 100;
}

/**
 * The stretches of constant or evenly changing speed, from source 0 to infinity. `out` is the output time (ms) at `from`.
 * Speed goes from `v0` (at `from`) by `slope` per source ms; slope 0 = constant.
 */
export interface SpeedPiece { from: number; to: number; out: number; v0: number; slope: number }

const over = (p: Pick<SpeedPiece, "v0" | "slope">, ds: number): number =>
  p.slope === 0 ? ds / p.v0 : Math.log1p((p.slope * ds) / p.v0) / p.slope;

export function speedPieces(keys: readonly SpeedKey[]): SpeedPiece[] {
  const pieces: SpeedPiece[] = [];
  let from = 0;
  let out = 0;
  const push = (to: number, v0: number, v1: number) => {
    if (to <= from) return;
    const p: SpeedPiece = { from, to, out, v0, slope: v1 === v0 ? 0 : (v1 - v0) / (to - from) };
    pieces.push(p);
    if (to !== Infinity) out += over(p, to - from);
    from = to;
  };
  // A constant speed is one piece wherever its keys are, so equal speeds round to equal times.
  const constant = constantPct(keys);
  if (constant !== null) return [{ from: 0, to: Infinity, out: 0, v0: constant / 100, slope: 0 }];
  push(keys[0]!.t, keys[0]!.pct / 100, keys[0]!.pct / 100);
  for (let i = 1; i < keys.length; i++) push(keys[i]!.t, keys[i - 1]!.pct / 100, keys[i]!.pct / 100);
  const last = keys[keys.length - 1]!.pct / 100;
  push(Infinity, last, last);
  return pieces;
}

/** Output ms taken to play the source from 0 to `srcMs` (not rounded). Without keys it is `srcMs` itself. */
export function warp(keys: readonly SpeedKey[] | undefined, srcMs: number): number {
  if (keys === undefined || keys.length === 0) return srcMs;
  const pieces = speedPieces(keys);
  let p = pieces[0]!;
  for (const q of pieces) if (q.from <= srcMs) p = q;
  return p.out + over(p, srcMs - p.from);
}

/** The other way: the source moment reached after `outMs` of output (not rounded). Negative output gives negative source. */
export function unwarp(keys: readonly SpeedKey[] | undefined, outMs: number): number {
  if (keys === undefined || keys.length === 0) return outMs;
  const pieces = speedPieces(keys);
  let p = pieces[0]!;
  for (const q of pieces) if (q.out <= outMs) p = q;
  const d = outMs - p.out;
  return p.from + (p.slope === 0 ? d * p.v0 : (Math.expm1(d * p.slope) * p.v0) / p.slope);
}

/** Output length in whole ms of the source span [a, b). */
export const outputMs = (keys: readonly SpeedKey[] | undefined, a: number, b: number): number =>
  Math.round(warp(keys, b)) - Math.round(warp(keys, a));
