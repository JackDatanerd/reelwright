// Session 19 (SPEC 13.6): cuts against the beat. Pure. The music starts with the video and does not repeat, so a beat
// time in the track IS a timeline time.
//
// A CUT is a place where the picture and sound jump: two pieces of the timeline that do not play straight through.
// Clips are laid end to end, so a cut can only be moved by making the piece BEFORE it longer or shorter, which moves
// everything after it too. A nudge does that inside the silence after the last word of that piece, and never anywhere
// else; the new end is stored as Clip.cutAt[thatWord] and applied by the time map (see cutBounds there).
import { isNormalSpeed, outputMs, sameSpeed, speedAt, unwarp, warp } from "./speed";
import { createTimeMap, cutBounds, lastWordIn, type TimeMap } from "./timemap";
import type { Project, Token } from "./types";

/** A cut this close to a beat is on it. */
export const BEAT_TOLERANCE_MS = 50;

export interface Cut {
  /** Timeline ms. */
  at: number;
  clipId: string;
  /** The last word heard before the cut; null when the piece before it holds no word (then it cannot be nudged). */
  wordId: string | null;
  /**
   * The word a sound on this cut is named by: `wordId`, or, when the piece holds no word (a pause split into its own
   * line), the last word of the sound that runs straight into it from the line before.
   */
  anchor: string | null;
  /** Source ms where the piece before the cut ends. */
  srcEnd: number;
}

export function cutsOf(tm: TimeMap, p: Project): Cut[] {
  const out: Cut[] = [];
  let carried: string | null = null;
  for (let i = 0; i + 1 < tm.segments.length; i++) {
    const a = tm.segments[i]!, b = tm.segments[i + 1]!, prev = tm.segments[i - 1];
    const wordId = lastWordIn(p, a.clipId, a.srcStart, a.srcEnd)?.id ?? null;
    const runsOn = prev !== undefined && prev.clipId !== a.clipId && prev.assetId === a.assetId && prev.srcEnd === a.srcStart;
    carried = wordId ?? (runsOn ? carried : null);
    if (a.assetId === b.assetId && a.srcEnd === b.srcStart) continue;
    out.push({ at: b.tlStart, clipId: a.clipId, wordId, anchor: carried, srcEnd: a.srcEnd });
  }
  return out;
}

/** Index of the nearest value in an ascending list, or -1 when it is empty. */
function nearestIndex(sorted: readonly number[], v: number): number {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m]! < v) lo = m + 1; else hi = m; }
  if (lo === sorted.length) return lo - 1;
  return lo > 0 && v - sorted[lo - 1]! <= sorted[lo]! - v ? lo - 1 : lo;
}

export const nearestBeat = (beats: readonly number[], ms: number): number | null => beats[nearestIndex(beats, ms)] ?? null;
export const onBeat = (beats: readonly number[], ms: number, toleranceMs = BEAT_TOLERANCE_MS): boolean => {
  const b = nearestBeat(beats, ms);
  return b !== null && Math.abs(b - ms) <= toleranceMs;
};

export interface BeatSync { cuts: number; onBeat: number; /** Exactly 100 * onBeat / cuts; null when there is no cut. */ percent: number | null }

export function beatSync(cutTimes: readonly number[], beats: readonly number[], toleranceMs = BEAT_TOLERANCE_MS): BeatSync {
  const hit = cutTimes.filter((t) => onBeat(beats, t, toleranceMs)).length;
  return { cuts: cutTimes.length, onBeat: hit, percent: cutTimes.length ? (100 * hit) / cutTimes.length : null };
}

export function projectBeatSync(p: Project, beats: readonly number[]): BeatSync {
  const tm = createTimeMap(p);
  return beatSync(cutsOf(tm, p).map((c) => c.at), beats);
}

export type NudgeNote = "no_cut" | "no_beats" | "on_beat" | "no_word" | "estimated" | "no_room";

export interface Nudge {
  project: Project;
  changed: boolean;
  note?: NudgeNote;
  /** The sentence for the screen when nothing moved. */
  reason?: string;
  beatMs?: number;
  /** How far the cut moved: positive = later. */
  movedMs?: number;
}

const NUDGE_TEXT: Record<Exclude<NudgeNote, "no_room">, string> = {
  no_cut: "That cut is not there any more.",
  no_beats: "There is no beat to move to.",
  on_beat: "This cut is already on a beat.",
  no_word: "There is no word before this cut to work from.",
  estimated: "The word times next to this cut are estimated, so the silence there is not known.",
};

/** A cut with everything needed to judge a nudge without rebuilding the timeline. */
interface Nudgeable {
  clipId: string;
  wordId: string | null;
  at: number;
  /** The piece before the cut: where it plays from and to (source ms), and where it starts on the timeline. */
  srcStart: number;
  srcEnd: number;
  tlStart: number;
  /** Where the clip's next piece starts; absent when this is the clip's last. */
  nextStart?: number;
  /** Where the piece after would have to start for the cut to vanish into it. */
  joinsAt?: number;
  /** A split half that reaches past its words is re-fitted to its neighbour by the time map: work those out in full. */
  reaches: boolean;
}

function nudgeables(p: Project): Nudgeable[] {
  const tm = createTimeMap(p);
  const clips = new Map(p.sequence.map((c) => [c.id, c]));
  const out: Nudgeable[] = [];
  for (let i = 0; i + 1 < tm.segments.length; i++) {
    const a = tm.segments[i]!, b = tm.segments[i + 1]!;
    if (a.assetId === b.assetId && a.srcEnd === b.srcStart) continue;
    const within = a.clipId === b.clipId;
    out.push({
      clipId: a.clipId,
      wordId: lastWordIn(p, a.clipId, a.srcStart, a.srcEnd)?.id ?? null,
      at: b.tlStart,
      srcStart: a.srcStart,
      srcEnd: a.srcEnd,
      tlStart: a.tlStart,
      ...(within ? { nextStart: b.srcStart } : {}),
      ...(a.assetId === b.assetId && sameSpeed(a.speed, b.speed) ? { joinsAt: b.srcStart } : {}),
      reaches: !within && (clips.get(a.clipId)!.spanEnd !== undefined || clips.get(b.clipId)!.spanStart !== undefined),
    });
  }
  return out;
}

const withNudge = (p: Project, clipId: string, wordId: string, end: number): Project => ({
  ...p,
  sequence: p.sequence.map((c) => (c.id === clipId ? { ...c, cutAt: { ...c.cutAt, [wordId]: end } } : c)),
});

type Verdict = { end: number; beat: number; moved: number } | { note: Exclude<NudgeNote, "no_room">; } | { note: "no_room"; reason: string };

/** Where the piece before `cut` would have to end. `now` is the cut as it stands, after the nudges before it. */
function judge(p: Project, cut: Nudgeable, words: ReadonlyMap<string, Token>, beats: readonly number[]): Verdict {
  if (beats.length === 0) return { note: "no_beats" };
  if (onBeat(beats, cut.at)) return { note: "on_beat" };
  if (cut.wordId === null) return { note: "no_word" };
  const word = words.get(cut.wordId)!;
  const bounds = cutBounds(p, word);
  if (word.estimated || bounds.nextWord?.estimated) return { note: "estimated" };
  const clip = p.sequence.find((c) => c.id === cut.clipId)!;
  // Session 22: at speed v, `moved` ms of timeline is about moved * v of source, and whole-ms rounding can put the
  // exact answer a step either side.
  const speed = isNormalSpeed(clip.speed) ? undefined : clip.speed;
  const i = nearestIndex(beats, cut.at);
  const other = beats[i]! < cut.at ? i + 1 : i - 1;
  for (const beat of [beats[i]!, beats[other]]) {
    if (beat === undefined) continue;
    const moved = beat - cut.at;
    const guess = speed ? Math.round(unwarp(speed, Math.round(warp(speed, cut.srcEnd)) + moved)) : cut.srcEnd + moved;
    for (const end of speed ? [guess, guess - 1, guess + 1, guess - 2, guess + 2] : [guess]) {
      if (end < bounds.lo || end > bounds.hi || end <= cut.srcStart) continue;
      // The time map takes a nudge only short of the next piece; and the cut is gone if the two sides play straight on.
      if ((cut.nextStart !== undefined && end >= cut.nextStart) || end === cut.joinsAt) continue;
      if (cut.tlStart + outputMs(speed, cut.srcStart, end) !== beat) continue;
      return { end, beat, moved };
    }
  }
  // How far the cut can move, as heard (output ms).
  const v = speedAt(clip.speed, cut.srcEnd);
  const earlier = Math.round(Math.max(0, cut.srcEnd - bounds.lo) / v), later = Math.round(Math.max(0, bounds.hi - cut.srcEnd) / v);
  const near = beats[i]! - cut.at;
  return {
    note: "no_room",
    reason: `The nearest beat is ${Math.abs(near)} ms ${near < 0 ? "earlier" : "later"}. The silence here lets the cut move ${earlier} ms earlier or ${later} ms later, so it cannot reach a beat without going into a word.`,
  };
}

const wordsOf = (p: Project): Map<string, Token> => new Map(p.tokens.map((t) => [t.id, t]));

/** Move one cut, named by its clip and the word before it, onto the nearer of the two beats around it that it can reach. */
export function nudgeCut(p: Project, clipId: string, wordId: string | null, beats: readonly number[]): Nudge {
  const same = (note: Exclude<NudgeNote, "no_room">): Nudge => ({ project: p, changed: false, note, reason: NUDGE_TEXT[note] });
  const cut = nudgeables(p).find((c) => c.clipId === clipId && c.wordId === wordId);
  if (!cut) return same("no_cut");
  const v = judge(p, cut, wordsOf(p), beats);
  if ("note" in v) return v.note === "no_room" ? { project: p, changed: false, note: v.note, reason: v.reason } : same(v.note);
  return { project: { ...withNudge(p, clipId, cut.wordId!, v.end), version: p.version + 1 }, changed: true, beatMs: v.beat, movedMs: v.moved };
}

export interface BeatSuggestion {
  id: string;
  clipId: string;
  wordId: string;
  /** The word before the cut, for the list. */
  word: string;
  /** Where the cut is when its turn comes (after the chosen nudges above it) and where it goes. */
  fromMs: number;
  toMs: number;
  chosen: boolean;
}

export interface BeatPlan {
  suggestions: BeatSuggestion[];
  /** The project with the chosen suggestions applied (the same object when none are). */
  project: Project;
  before: BeatSync;
  after: BeatSync;
}

/**
 * Auto-cut to beat: nudge every off-beat cut that can be nudged, first to last (each one moves all the cuts after it,
 * so order matters). Nothing is changed; `skip` holds the ids the person unticked. When doing all of them would not put
 * more cuts on the beat than now, nothing is suggested.
 */
export function suggestBeatCuts(p: Project, beats: readonly number[], skip: ReadonlySet<string> = new Set()): BeatPlan {
  const before = projectBeatSync(p, beats);
  const cuts = nudgeables(p);
  const words = wordsOf(p);
  const run = (skipped: ReadonlySet<string>): BeatPlan => {
    let cur = p;
    // The cuts of `cur`: a nudge lengthens or shortens one piece, so every later cut moves by that much.
    let now = cuts.map((c) => ({ ...c }));
    const suggestions: BeatSuggestion[] = [];
    for (let k = 0; k < now.length; k++) {
      const c = now[k]!;
      if (c.wordId === null) continue;
      const v = judge(cur, c, words, beats);
      if ("note" in v) continue;
      const id = `${c.clipId}:${c.wordId}`;
      const chosen = !skipped.has(id);
      if (chosen) {
        const next = withNudge(cur, c.clipId, c.wordId, v.end);
        if (c.reaches) {
          // Only if the cut really lands there once the neighbour has been re-fitted.
          const fresh = nudgeables(next);
          const j = fresh.findIndex((x) => x.clipId === c.clipId && x.wordId === c.wordId);
          if (j < 0 || fresh[j]!.at !== v.beat) continue;
          cur = next; now = fresh; k = j;
        } else {
          cur = next;
          const delta = v.beat - c.at;
          for (let j = k + 1; j < now.length; j++) { now[j]!.at += delta; now[j]!.tlStart += delta; }
          c.at = v.beat; c.srcEnd = v.end;
        }
      }
      suggestions.push({ id, clipId: c.clipId, wordId: c.wordId, word: words.get(c.wordId)!.text ?? "", fromMs: v.beat - v.moved, toMs: v.beat, chosen });
    }
    // One undo step, one version step.
    const project = cur === p ? p : { ...cur, version: p.version + 1 };
    return { suggestions, project, before, after: cur === p ? before : projectBeatSync(project, beats) };
  };
  const all = run(new Set());
  if (all.after.onBeat <= before.onBeat) return { suggestions: [], project: p, before, after: before };
  return skip.size === 0 ? all : run(skip);
}

export type LoopUnit = "beat" | "four";

/** The stretch Loop beat repeats: the beat, or the group of four beats counted from the first one, around `ms`. */
export function loopRange(beats: readonly number[], ms: number, unit: LoopUnit, durationMs: number): { start: number; end: number } | null {
  if (beats.length < 2) return null;
  let i = 0;
  while (i + 1 < beats.length && beats[i + 1]! <= ms) i++;
  const size = unit === "beat" ? 1 : 4;
  const from = Math.floor(i / size) * size;
  const start = beats[from]!;
  const end = Math.min(durationMs, beats[from + size] ?? beats[beats.length - 1]!);
  return end - start >= 100 ? { start, end } : null;
}

/** A cut is late when more than this passes after the last word before it (SPEC 13.2 pre-flight). */
export const LATE_CUT_MS = 500;
export interface LateCut { /** Where the cut (or the end of the video) is, on the timeline. */ at: number; /** How long nobody speaks before it. */ deadMs: number; end: boolean }

/**
 * Cuts, and the end of the video, that leave more than LATE_CUT_MS of quiet after the last word heard. A piece of the
 * same line with no word in it (what is left around a removed filler) is more of the same quiet. A line with no word at
 * all is a shot chosen for its picture, and a held pause was kept on purpose: neither is late.
 */
export function lateCuts(p: Project, tm: TimeMap): LateCut[] {
  const out: LateCut[] = [];
  let last: { word: Token; at: number } | null = null; // the last word of the line being played, and where it ends
  for (let i = 0; i < tm.segments.length; i++) {
    const s = tm.segments[i]!, next = tm.segments[i + 1];
    const word = lastWordIn(p, s.clipId, s.srcStart, s.srcEnd);
    const spoken = word ? tm.toTimeline(s.clipId, Math.min(word.end, s.srcEnd), "end") : null;
    if (word && spoken !== null) last = { word, at: spoken };
    if (next && next.assetId === s.assetId && next.srcStart === s.srcEnd && next.clipId === s.clipId) continue; // no cut here
    if (next && next.clipId === s.clipId && !lastWordIn(p, next.clipId, next.srcStart, next.srcEnd)) continue; // the quiet goes on
    const cut = !next || next.assetId !== s.assetId || next.srcStart !== s.srcEnd;
    if (cut && last) {
      const { word: w, at: from } = last;
      const at = next ? next.tlStart : tm.duration;
      const held = p.tokens.some((t) => t.kind === "gap" && t.hold && t.assetId === w.assetId && t.start >= w.end && t.start < s.srcEnd);
      const deadMs = Math.round(at - from);
      if (!held && deadMs > LATE_CUT_MS) out.push({ at, deadMs, end: !next });
    }
    if (!next || next.clipId !== s.clipId || cut) last = null;
  }
  return out;
}
