import { overfills } from "./document";
import { RATIOS, framingKeys, type OtherRatio, type Ratio } from "./ratio";
import { REFRAME_LIMITS, X_SCALE, clampX, copyKey, fitKeys, hasY, keysInRange, keysProblem, pathYAt, zoomAt, type ReframeKey } from "./reframe";
import type { Clip, Project } from "./types";

// Session 14: edits to a clip's reframe keys. Pure, like every edit: a new Project with version + 1, or the SAME project
// object and a reason when nothing happens. One call is one undo step.

export type ReframeNote = "unknown_clip" | "bad_keys" | "no_change" | "no_keys" | "unknown_key" | "too_many" | "project_full";
export interface ReframeResult { project: Project; changed: boolean; note?: ReframeNote }

export const REFRAME_MESSAGE: Record<ReframeNote, string> = {
  unknown_clip: "That clip is not in the timeline.",
  bad_keys: "Those crop positions are not valid.",
  no_change: "Nothing to change.",
  no_keys: "There are no crop positions to change.",
  unknown_key: "There is no crop position at that time.",
  too_many: `A clip can hold ${REFRAME_LIMITS.maxKeys} crop positions. Remove one, or split the clip.`,
  project_full: "This project is too large to hold more crop positions. Remove another video's script to make room.",
};

const same = (project: Project, note: ReframeNote): ReframeResult => ({ project, changed: false, note });

/** The source time a clip plays from and to (its first token's start or span override, to its last token's end or span override). */
export function clipSourceRange(p: Project, clip: Clip): { start: number; end: number } | null {
  const a = p.tokens.find((t) => t.id === clip.firstTokenId);
  const b = p.tokens.find((t) => t.id === clip.lastTokenId);
  if (!a || !b) return null;
  return { start: clip.spanStart ?? a.start, end: clip.spanEnd ?? b.end };
}

type Stored = ReframeKey[] | "fit" | null;

/**
 * Store a clip's framing for one ratio. For 9:16: keys, or null / "fit" = the whole picture. For 4:5 and 1:1: keys,
 * "fit", or null = follow 9:16 again.
 */
function commit(p: Project, clipId: string, value: Stored, ratio: Ratio, auto = false): ReframeResult {
  const at = p.sequence.findIndex((c) => c.id === clipId);
  const clip = p.sequence[at];
  if (clip === undefined) return same(p, "unknown_clip");
  if (value !== null && value !== "fit" && keysProblem(value) !== null) return same(p, "bad_keys");
  const next: Clip = { ...clip };
  const framing = value === null || value === "fit" ? value : { keys: value.map(copyKey) };
  if (ratio === "9:16") {
    if (framing === null || framing === "fit") {
      delete next.reframe;
      next.wholePicture = true;
    } else {
      next.reframe = framing;
      delete next.wholePicture;
    }
  } else {
    const rest = { ...next.reframeAt };
    if (framing === null) delete rest[ratio];
    else rest[ratio] = framing;
    if (Object.keys(rest).length) next.reframeAt = rest;
    else delete next.reframeAt;
  }
  const state = (c: Clip) => JSON.stringify([c.reframe ?? null, c.wholePicture ?? null, c.reframeAt?.["4:5"] ?? null, c.reframeAt?.["1:1"] ?? null]);
  // Positions Auto-reframe made are marked as its own; the first change by hand takes the mark away.
  if (auto || state(clip) !== state(next)) {
    const followed = RATIOS.filter((r) => (r === ratio ? auto : clip.followed?.includes(r)));
    if (followed.length) next.followed = followed;
    else delete next.followed;
  }
  if (state(clip) === state(next) && String(clip.followed ?? "") === String(next.followed ?? "")) return same(p, "no_change");
  const sequence = p.sequence.slice();
  sequence[at] = next;
  const project = { ...p, sequence, version: p.version + 1 };
  // Crop positions are real weight in the saved project; an edit never leaves it unsaveable. (A smaller clip needs no look.)
  if (JSON.stringify(next).length > JSON.stringify(clip).length && overfills(p, project)) return same(p, "project_full");
  return { project, changed: true };
}

const rounded = (k: ReframeKey): ReframeKey => ({ t: Math.round(k.t), x: clampX(k.x), ...(k.y === undefined ? {} : { y: clampX(k.y) }), ...(k.z === undefined || k.z === 100 ? {} : { z: k.z }) });

/** Replace a clip's keys (null = the whole picture). */
export const setReframeKeys = (p: Project, clipId: string, keys: readonly ReframeKey[] | null, ratio: Ratio = "9:16"): ReframeResult =>
  commit(p, clipId, keys === null ? "fit" : keys.map(rounded), ratio);

/** 4:5 or 1:1 only: drop the ratio's own setting, so it does what 9:16 does. */
export function followNineSixteen(p: Project, clipId: string, ratio: OtherRatio): ReframeResult {
  return commit(p, clipId, null, ratio);
}

/**
 * Add a key at source time `t`, or move the key already there. The first key turns Fill on. A ratio that follows 9:16
 * gets its own copy first, so the other positions stay where they were on screen. `y` undefined keeps the height the
 * path has there.
 */
export function setReframeKey(p: Project, clipId: string, t: number, x: number, ratio: Ratio = "9:16", y?: number): ReframeResult {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (!clip) return same(p, "unknown_clip");
  const when = Math.round(t);
  const base = framingKeys(clip, ratio) ?? [];
  const height = y !== undefined ? clampX(y) : hasY(base) ? clampX(pathYAt(base, when)) : undefined;
  // Moving the window by hand keeps the zoom it has there; from a whole-picture stretch it goes back to the plain fill.
  const zoom = base.length ? zoomAt(base, when) : 100;
  const keys = base.filter((k) => k.t !== when);
  keys.push({ t: when, x: clampX(x), ...(height === undefined ? {} : { y: height }), ...(zoom === 100 || zoom === 0 ? {} : { z: zoom }) });
  keys.sort((a, b) => a.t - b.t);
  if (keys.length > REFRAME_LIMITS.maxKeys) return same(p, "too_many");
  return commit(p, clipId, keys, ratio);
}

/** Remove the key at `t`. Removing the last key goes back to the whole picture. */
export function removeReframeKey(p: Project, clipId: string, t: number, ratio: Ratio = "9:16"): ReframeResult {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (!clip) return same(p, "unknown_clip");
  const current = framingKeys(clip, ratio);
  if (!current) return same(p, "no_keys");
  const keys = current.filter((k) => k.t !== t);
  if (keys.length === current.length) return same(p, "unknown_key");
  return commit(p, clipId, keys.length ? keys : "fit", ratio);
}

/** Turn a path planned for a whole video into this clip's keys (only the part the clip plays). */
export function applyReframePath(p: Project, clipId: string, path: readonly ReframeKey[], ratio: Ratio = "9:16"): ReframeResult {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (!clip) return same(p, "unknown_clip");
  const range = clipSourceRange(p, clip);
  if (!range || path.length === 0) return same(p, "bad_keys");
  return commit(p, clipId, fitKeys(keysInRange(path, range.start, range.end)), ratio, true);
}

/** A line has to grow by more than this past what Auto-reframe followed before the crop is called out of date. */
export const REFRAME_SHORT_MS = 250;

/**
 * Whether the line now reaches past what Auto-reframe followed: it was lengthened afterwards, so over the new part the
 * crop stands still where it was left. Positions set or changed by hand are never called this.
 */
export function stoppedShort(p: Project, clip: Clip, ratio: Ratio): boolean {
  const own: Ratio = ratio !== "9:16" && clip.reframeAt?.[ratio] === undefined ? "9:16" : ratio;
  if (!clip.followed?.includes(own)) return false;
  const keys = framingKeys(clip, own);
  const range = clipSourceRange(p, clip);
  if (!keys?.length || !range) return false;
  return keys[0]!.t - range.start > REFRAME_SHORT_MS || range.end - keys[keys.length - 1]!.t > REFRAME_SHORT_MS;
}

/** The centre of the picture, used when someone switches to Fill without Auto-reframe. */
export const CENTRE_X = X_SCALE / 2;

/**
 * The shape Auto-reframe should write when asked in the `ratio` view. A shape still following 9:16 whose line outgrew
 * what was followed is put right in 9:16, so that it goes on following and both reach the new end.
 */
export const shapeToFollow = (p: Project, clip: Clip, ratio: Ratio): Ratio =>
  ratio !== "9:16" && clip.reframeAt?.[ratio] === undefined && stoppedShort(p, clip, ratio) ? "9:16" : ratio;

/** A cut in a clip's crop path: two keys a millisecond apart that show different things. Returns the times after and before. */
function cutsOf(keys: readonly ReframeKey[]): Array<{ before: number; after: number }> {
  const out: Array<{ before: number; after: number }> = [];
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1]!, b = keys[i]!;
    if (b.t - a.t <= 1 && (a.x !== b.x || a.y !== b.y || (a.z ?? 100) !== (b.z ?? 100))) out.push({ before: a.t, after: b.t });
  }
  return out;
}

/** A choice made this soon after a cut means "this shot", not "from this instant". */
export const SHOT_SNAP_MS = 600;

/**
 * Show one thing (a face's framing, or the whole picture with z = 0) from source time `t` until the next cut, cutting
 * to it rather than gliding. Everything before `t` and from the next cut on stays as it was.
 */
export function setReframeShot(p: Project, clipId: string, t: number, choice: { x: number; y?: number; z?: number }, ratio: Ratio = "9:16"): ReframeResult {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (!clip) return same(p, "unknown_clip");
  const range = clipSourceRange(p, clip);
  if (!range) return same(p, "unknown_clip");
  const base = framingKeys(clip, ratio) ?? [];
  const cuts = cutsOf(base);
  let from = Math.max(range.start, Math.min(range.end, Math.round(t)));
  const opened = [...cuts].reverse().find((c) => c.after <= from)?.after ?? range.start;
  if (from - opened <= SHOT_SNAP_MS) from = opened;
  const to = cuts.find((c) => c.before > from)?.before ?? Math.max(from, range.end);
  const shown = (at: number): ReframeKey => ({ t: at, x: clampX(choice.x), ...(choice.y === undefined ? {} : { y: clampX(choice.y) }), ...(choice.z === undefined || choice.z === 100 ? {} : { z: choice.z }) });
  // What stands before stays, up to the last millisecond before the change. A clip still showing the whole picture stays so.
  const before: ReframeKey[] = base.length
    ? (from > range.start ? keysInRange(base, Math.min(range.start, from - 1), from - 1).filter((k) => k.t < from) : base.filter((k) => k.t < from))
    : from > range.start ? [{ t: range.start, x: CENTRE_X, z: 0 }, { t: from - 1, x: CENTRE_X, z: 0 }] : [];
  const keys = [...base.filter((k) => k.t < (before[0]?.t ?? from)), ...before, shown(from), ...(to > from ? [shown(to)] : []), ...base.filter((k) => k.t > to)];
  const ordered = keys.filter((k, i) => i === 0 || k.t > keys[i - 1]!.t);
  if (ordered.length > REFRAME_LIMITS.maxKeys) return same(p, "too_many");
  return commit(p, clipId, ordered, ratio);
}
