// Session 14: reframe. A clip may carry keyframes for a 9:16 crop of its picture.
//
// Model (proposed in the Session 14 plan, accepted): `Clip.reframe = { keys }`. Each key is a source time `t` (integer ms,
// like every stored time) and a horizontal position `x`: the CENTRE of the crop as a share of the picture's width, in
// 1/10 000 (0 = left edge, 10 000 = right edge; the crop is held inside the picture, so a centre near an edge is
// clamped). No keys = "Fit": the letterbox every earlier session shipped. Between keys the position moves in a straight
// line, so a key added ON the line (a split, the edge of a plan segment) changes nothing. Before the first key and after
// the last the position holds.
//
// ONE function of time (`pathAt`) and ONE layout (`cropOrigin`) give the crop. The preview and the exporter both use
// them, so they cannot disagree.

/** x is stored in 1/10 000 of the picture width. */
export const X_SCALE = 10_000;
/**
 * `maxKeys` is per clip and shape. A new project has one clip per video, so it has to hold a restless ten-minute video
 * (several thousand corners); 400, the first limit, bent such a path far enough to lose the face.
 */
export const REFRAME_LIMITS = { maxKeys: 4000, maxPlanKeys: 20_000 } as const;

export interface ReframeKey {
  /** Source time, integer ms. */
  t: number;
  /** Crop centre, integer 0..X_SCALE. */
  x: number;
  /**
   * Session 17: vertical crop centre as 1/10 000 of the picture HEIGHT. Absent = the middle, which is what every 9:16
   * key has. It matters when the output is wider than the video (a tall phone video at 1:1).
   */
  y?: number;
  /**
   * Zoom in percent of the plain fill, held from this key until the next one (it never glides). Absent = 100. Larger
   * shows a smaller window, to show one person of several. 0 = the whole picture with bars, for moments with no one to choose.
   */
  z?: number;
}
export const ZOOM_MAX = 400;
export interface Reframe {
  /** Strictly increasing in t (a saved clip); a plan segment may hold two keys at one t, a jump. */
  keys: ReframeKey[];
}

export const clampX = (x: number): number => Math.min(X_SCALE, Math.max(0, Math.round(Number.isFinite(x) ? x : X_SCALE / 2)));

/** Why a key list is not acceptable, or null. A clip's list must be strictly increasing; `allowJump` lets a plan hold equal times. */
export function keysProblem(keys: unknown, allowJump = false, max: number = REFRAME_LIMITS.maxKeys): string | null {
  if (!Array.isArray(keys) || keys.length === 0) return "no keys";
  if (keys.length > max) return "too many keys";
  let prev: ReframeKey | null = null;
  for (const k of keys as unknown[]) {
    if (typeof k !== "object" || k === null) return "a key is not an object";
    const { t, x, y, z } = k as Record<string, unknown>;
    if (typeof t !== "number" || !Number.isInteger(t) || t < 0 || t > 24 * 3600 * 1000) return "a key has an invalid time";
    if (typeof x !== "number" || !Number.isInteger(x) || x < 0 || x > X_SCALE) return "a key has an invalid position";
    if (y !== undefined && (typeof y !== "number" || !Number.isInteger(y) || y < 0 || y > X_SCALE)) return "a key has an invalid height";
    if (z !== undefined && (typeof z !== "number" || !Number.isInteger(z) || (z !== 0 && (z < 100 || z > ZOOM_MAX)))) return "a key has an invalid zoom";
    if (prev !== null && (allowJump ? t < prev.t : t <= prev.t)) return "keys are not in time order";
    prev = { t, x };
  }
  return null;
}

/** A key rebuilt from its known fields only (y kept only when the key has one). */
export const copyKey = (k: ReframeKey): ReframeKey => ({ t: k.t, x: k.x, ...(k.y === undefined ? {} : { y: k.y }), ...(k.z === undefined || k.z === 100 ? {} : { z: k.z }) });

function interpolate(keys: readonly ReframeKey[], t: number, of: (k: ReframeKey) => number): number {
  const n = keys.length;
  if (n === 0) return X_SCALE / 2;
  if (t < keys[0]!.t) return of(keys[0]!);
  // The last key at or before t.
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (keys[mid]!.t <= t) lo = mid;
    else hi = mid - 1;
  }
  const a = keys[lo]!;
  if (lo === n - 1) return of(a);
  const b = keys[lo + 1]!; // b.t > t here
  return of(a) + ((of(b) - of(a)) * (t - a.t)) / (b.t - a.t);
}

/** The crop centre (1/10 000, not rounded) at source time `t`. With two keys at one time the later one wins from that time on. */
export const pathAt = (keys: readonly ReframeKey[], t: number): number => interpolate(keys, t, (k) => k.x);
/** The vertical crop centre at source time `t`; a key without one is in the middle. */
export const pathYAt = (keys: readonly ReframeKey[], t: number): number => interpolate(keys, t, (k) => k.y ?? X_SCALE / 2);
export const hasY = (keys: readonly ReframeKey[]): boolean => keys.some((k) => k.y !== undefined);
export const hasZ = (keys: readonly ReframeKey[]): boolean => keys.some((k) => (k.z ?? 100) !== 100);
/** The zoom at source time `t`: that of the last key at or before it (the first key's before all of them). */
export function zoomAt(keys: readonly ReframeKey[], t: number): number {
  let lo = 0, hi = keys.length - 1;
  if (hi < 0) return 100;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (keys[mid]!.t <= t) lo = mid; else hi = mid - 1; }
  return keys[lo]!.z ?? 100;
}
const zoomOf = (k: ReframeKey): number => k.z ?? 100;

/** A key ON the path at `t`. It has a height only if the path has one. */
const keyOn = (keys: readonly ReframeKey[], t: number): ReframeKey => {
  const z = zoomAt(keys, t);
  return { t, x: clampX(pathAt(keys, t)), ...(hasY(keys) ? { y: clampX(pathYAt(keys, t)) } : {}), ...(z === 100 ? {} : { z }) };
};

const sameKey = (a: ReframeKey, b: ReframeKey): boolean => a.t === b.t && a.x === b.x && a.y === b.y && zoomOf(a) === zoomOf(b);

/**
 * At most `max` keys. While there are too many, the one whose removal bends the path least goes (never the first or the
 * last). Only a list at the limit loses anything, and only its least visible corner. A list far over the limit is first
 * brought near it by `simplifyKeys`, which is much quicker than removing thousands one at a time.
 */
export function fitKeys(keys: readonly ReframeKey[], max: number = REFRAME_LIMITS.maxKeys): ReframeKey[] {
  let out = [...keys];
  if (out.length > max + 50) {
    let lo = 0, hi = 4;
    while (simplifyKeys(keys, hi).length > max && hi < X_SCALE) { lo = hi; hi *= 2; }
    for (let i = 0; i < 6; i++) { const mid = (lo + hi) / 2; if (simplifyKeys(keys, mid).length > max) lo = mid; else hi = mid; }
    out = simplifyKeys(keys, hi);
  }
  while (out.length > max && out.length > 2) {
    let at = 1;
    let least = Infinity;
    for (let i = 1; i < out.length - 1; i++) {
      const a = out[i - 1]!, k = out[i]!, b = out[i + 1]!;
      if (zoomOf(k) !== zoomOf(a) && least < Infinity) continue; // where the zoom changes is kept
      const u = b.t === a.t ? 0 : (k.t - a.t) / (b.t - a.t);
      const off = (p: number, q: number, r: number) => Math.abs(q - (p + (r - p) * u));
      const bend = Math.max(off(a.x, k.x, b.x), off(a.y ?? X_SCALE / 2, k.y ?? X_SCALE / 2, b.y ?? X_SCALE / 2));
      if (bend < least) { least = bend; at = i; }
    }
    out.splice(at, 1);
  }
  return out;
}

/** Ramer-Douglas-Peucker: the fewest of these keys whose straight lines stay within `tol` of every one of them. */
export function simplifyKeys(keys: readonly ReframeKey[], tol: number): ReframeKey[] {
  if (keys.length <= 2) return keys.slice();
  const keep = new Uint8Array(keys.length);
  keep[0] = 1; keep[keys.length - 1] = 1;
  // A change of zoom is a cut: the key that makes it and the one before it always stay.
  for (let i = 1; i < keys.length; i++) if (zoomOf(keys[i]!) !== zoomOf(keys[i - 1]!)) { keep[i] = 1; keep[i - 1] = 1; }
  const stack: Array<[number, number]> = [];
  for (let i = 1, from = 0; i < keys.length; i++) if (keep[i]) { stack.push([from, i]); from = i; }
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1, at = -1;
    const A = keys[a]!, B = keys[b]!;
    for (let i = a + 1; i < b; i++) {
      const k = keys[i]!;
      const u = B.t === A.t ? 0 : (k.t - A.t) / (B.t - A.t);
      const off = (p: number, q: number, r: number) => Math.abs(q - (p + (r - p) * u));
      const d = Math.max(off(A.x, k.x, B.x), off(A.y ?? X_SCALE / 2, k.y ?? X_SCALE / 2, B.y ?? X_SCALE / 2));
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > tol && at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return keys.filter((_, i) => keep[i]);
}

/** Whether an output of this shape cuts nothing off a video of this size, so there is nothing to follow a face with. */
export const nothingToCrop = (srcW: number, srcH: number, outW: number, outH: number): boolean =>
  cropWidthShare(srcW, srcH, outW, outH) >= 0.99 && cropHeightShare(srcW, srcH, outW, outH) >= 0.99;

/** The keys that give the same path over [a, b]: a key at each end (on the path) and the keys between. */
export function keysInRange(keys: readonly ReframeKey[], a: number, b: number): ReframeKey[] {
  const out: ReframeKey[] = [keyOn(keys, a)];
  for (const k of keys) if (k.t > a && k.t < b) out.push(copyKey(k));
  if (b > a) out.push(keyOn(keys, b));
  return out;
}

/** Split a path at source time m into the two halves a split clip keeps. Both halves follow exactly the path the whole did. */
export function splitKeys(keys: readonly ReframeKey[], m: number): [ReframeKey[], ReframeKey[]] {
  const at = keyOn(keys, m);
  const first = [...keys.filter((k) => k.t < m), at];
  const second = [at, ...keys.filter((k) => k.t > m)];
  return [fitKeys(first), fitKeys(second)];
}

/** Join path pieces that touch (plan segments of one video that play straight on). Equal neighbours are dropped; a jump stays. */
export function joinKeys(a: readonly ReframeKey[], b: readonly ReframeKey[]): ReframeKey[] {
  const out = [...a];
  for (const k of b) {
    const last = out[out.length - 1];
    if (last && sameKey(last, k)) continue;
    out.push(k);
  }
  return out;
}

export interface CoverLayout {
  /** The picture scaled so it covers outW x outH (what object-fit: cover and the exporter's scale give). */
  sw: number;
  sh: number;
}
export function coverLayout(srcW: number, srcH: number, outW: number, outH: number): CoverLayout {
  const s = Math.max(outW / srcW, outH / srcH);
  return { sw: srcW * s, sh: srcH * s };
}

/** Where the crop window sits inside the covered picture, in output pixels (left edge and top edge). Floats. */
export function cropOrigin(srcW: number, srcH: number, centre: number, outW: number, outH: number, centreY: number = X_SCALE / 2, zoom = 100): { left: number; top: number } & CoverLayout {
  const cover = coverLayout(srcW, srcH, outW, outH);
  const sw = cover.sw * (zoom / 100), sh = cover.sh * (zoom / 100);
  const left = Math.min(Math.max(0, sw - outW), Math.max(0, (centre / X_SCALE) * sw - outW / 2));
  const top = Math.min(Math.max(0, sh - outH), Math.max(0, (centreY / X_SCALE) * sh - outH / 2));
  return { left, top, sw, sh };
}

/** The same position as a CSS object-position in percent (0..100) for an element that is outW x outH with object-fit: cover. */
export function objectPositionPercent(srcW: number, srcH: number, centre: number, outW: number, outH: number, centreY: number = X_SCALE / 2, zoom = 100): { x: number; y: number } {
  const { left, top, sw, sh } = cropOrigin(srcW, srcH, centre, outW, outH, centreY, zoom);
  const spareX = sw - outW;
  const spareY = sh - outH;
  return { x: spareX > 0.0001 ? (left / spareX) * 100 : 50, y: spareY > 0.0001 ? (top / spareY) * 100 : 50 };
}

/** The share of the picture's width the crop shows (1 = all of it, so there is nothing to pan). */
export function cropWidthShare(srcW: number, srcH: number, outW: number, outH: number): number {
  return Math.min(1, outW / coverLayout(srcW, srcH, outW, outH).sw);
}

/** The share of the picture's height the crop shows (1 = all of it, so there is nothing to move up or down). */
export function cropHeightShare(srcW: number, srcH: number, outW: number, outH: number): number {
  return Math.min(1, outH / coverLayout(srcW, srcH, outW, outH).sh);
}
