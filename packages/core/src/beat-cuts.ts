// Session 19 (SPEC 13.6): cuts against the beat. Pure. The music starts with the video and does not repeat, so a beat
// time in the track IS a timeline time.
//
// A CUT is a place where the picture and sound jump: two pieces of the timeline that do not play straight through.
// Clips are laid end to end, so a cut can only be moved by making the piece BEFORE it longer or shorter, which moves
// everything after it too. A nudge does that inside the silence after the last word of that piece, and never anywhere
// else; the new end is stored as Clip.cutAt[thatWord] and applied by the time map (see cutBounds there).
import { isNormalSpeed, outputMs, speedAt, unwarp, warp } from "./speed";
import { createTimeMap, cutBounds, cutMark, lastWordIn, MIN_PAUSE_MARK_MS, type TimeMap } from "./timemap";
import type { Project, Token } from "./types";

/** A cut this close to a beat is on it. */
export const BEAT_TOLERANCE_MS = 50;

export interface Cut {
  /** Timeline ms. */
  at: number;
  clipId: string;
  /** What names the cut for a nudge: the last word heard before it, else the pause; null when the piece holds neither. */
  wordId: string | null;
  /**
   * The word a sound on this cut is named by: `wordId`, or, when the piece holds no word (a pause split into its own
   * line), the last word of the sound that runs straight into it from the line before, else the pause itself.
   */
  anchor: string | null;
  /** Source ms where the piece before the cut ends. */
  srcEnd: number;
}

/** Names the cuts of one walk over the timeline. Two pieces of one pause would share it: the first has it. */
function cutNames(p: Project): (clipId: string, from: number, to: number) => string | null {
  const taken = new Set<string>();
  return (clipId, from, to) => {
    const id = cutMark(p, clipId, from, to)?.id;
    if (id === undefined || taken.has(`${clipId} ${id}`)) return null;
    taken.add(`${clipId} ${id}`);
    return id;
  };
}

/** The names of the end of one piece of the timeline, whether or not a cut is there. */
export interface PieceName { index: number; wordId: string | null; anchor: string | null; isCut: boolean }

/**
 * Names every piece end in one walk. The cuts and the sounds that follow them (anchors.ts) both read this, so that they
 * cannot disagree about what a cut is called.
 */
export function pieceNames(tm: TimeMap, p: Project): PieceName[] {
  const out: PieceName[] = [];
  let carried: string | null = null;
  const name = cutNames(p);
  for (let i = 0; i < tm.segments.length; i++) {
    const a = tm.segments[i]!, b = tm.segments[i + 1], prev = tm.segments[i - 1];
    const word = lastWordIn(p, a.clipId, a.srcStart, a.srcEnd)?.id ?? null;
    const runsOn = prev !== undefined && prev.clipId !== a.clipId && prev.assetId === a.assetId && prev.srcEnd === a.srcStart;
    carried = word ?? (runsOn ? carried : null);
    const isCut = b !== undefined && !(a.assetId === b.assetId && a.srcEnd === b.srcStart);
    // Only a real cut takes a pause's name: the end of the video, or a join with no cut, leaves it for the next.
    const wordId = isCut ? name(a.clipId, a.srcStart, a.srcEnd) : cutMark(p, a.clipId, a.srcStart, a.srcEnd)?.id ?? null;
    out.push({ index: i, wordId, anchor: carried ?? wordId, isCut });
  }
  return out;
}

export function cutsOf(tm: TimeMap, p: Project): Cut[] {
  return pieceNames(tm, p).flatMap((n) => {
    if (!n.isCut) return [];
    const a = tm.segments[n.index]!;
    return [{ at: tm.segments[n.index + 1]!.tlStart, clipId: a.clipId, wordId: n.wordId, anchor: n.anchor, srcEnd: a.srcEnd }];
  });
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
  const name = cutNames(p);
  /** The furthest the piece could be nudged to. */
  const hiOf = (clipId: string, from: number, to: number): number | null => {
    const mark = cutMark(p, clipId, from, to);
    return mark ? cutBounds(p, mark).hi : null;
  };
  for (let i = 0; i + 1 < tm.segments.length; i++) {
    const a = tm.segments[i]!, b = tm.segments[i + 1]!;
    if (a.assetId === b.assetId && a.srcEnd === b.srcStart) continue;
    const within = a.clipId === b.clipId;
    out.push({
      clipId: a.clipId,
      wordId: name(a.clipId, a.srcStart, a.srcEnd),
      at: b.tlStart,
      srcStart: a.srcStart,
      srcEnd: a.srcEnd,
      tlStart: a.tlStart,
      ...(within ? { nextStart: b.srcStart } : {}),
      // As cutsOf counts: source that runs straight on is no cut, whatever the speeds either side.
      ...(a.assetId === b.assetId ? { joinsAt: b.srcStart } : {}),
      // A nudge may also run into the next line's own start, and then the time map ends this one there.
      reaches: !within && (clips.get(a.clipId)!.spanEnd !== undefined || clips.get(b.clipId)!.spanStart !== undefined || (a.assetId === b.assetId && b.srcStart >= a.srcEnd && b.srcStart < (hiOf(a.clipId, a.srcStart, a.srcEnd) ?? 0))),
    });
  }
  return out;
}

const withNudge = (p: Project, clipId: string, wordId: string, end: number): Project => ({
  ...p,
  sequence: p.sequence.map((c) => (c.id === clipId ? { ...c, cutAt: { ...c.cutAt, [wordId]: end } } : c)),
});

type Verdict = { end: number; beat: number; moved: number } | { note: Exclude<NudgeNote, "no_room">; } | { note: "no_room"; reason: string };

/** Whether the timeline really has this cut at `at` once the nudge is in: a split half beside it may be re-fitted. */
const lands = (cuts: readonly Nudgeable[], cut: Nudgeable, at: number): boolean => cuts.some((c) => c.clipId === cut.clipId && c.wordId === cut.wordId && c.at === at);

/** How far from the beat a nudge may land: slowed footage skips whole milliseconds, never two in a row. */
const NUDGE_SLACK_MS = 1;

/**
 * Where the piece before `cut` would have to end. `now` is the cut as it stands, after the nudges before it. `holds`
 * refuses an end that would not leave the cut on the beat.
 */
function judge(p: Project, cut: Nudgeable, words: ReadonlyMap<string, Token>, beats: readonly number[], holds: (end: number, beat: number) => boolean = () => true): Verdict {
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
  let merged = false;
  // The source times the piece may end at: through silence only, never emptying the piece, never into the clip's next
  // piece, and (a pause names its cut only while enough of it is heard, see cutMark) never shortening that pause away.
  const minEnd = Math.max(bounds.lo, cut.srcStart + 1, word.kind === "word" ? 0 : Math.max(word.start, cut.srcStart) + MIN_PAUSE_MARK_MS);
  const maxEnd = cut.nextStart === undefined ? bounds.hi : Math.min(bounds.hi, cut.nextStart - 1);
  const i = nearestIndex(beats, cut.at);
  const other = beats[i]! < cut.at ? i + 1 : i - 1;
  for (const beat of [beats[i]!, beats[other]]) {
    if (beat === undefined) continue;
    const moved = beat - cut.at;
    const guess = speed ? Math.round(unwarp(speed, Math.round(warp(speed, cut.srcEnd)) + moved)) : cut.srcEnd + moved;
    // Slowed footage cannot play every millisecond, so the cut may land NUDGE_SLACK_MS off the beat: still on it.
    const tries = (speed ? [guess, guess - 1, guess + 1, guess - 2, guess + 2] : [guess])
      .map((end) => ({ end, at: cut.tlStart + outputMs(speed, cut.srcStart, end) }))
      .filter((t) => t.end >= minEnd && t.end <= maxEnd && Math.abs(t.at - beat) <= NUDGE_SLACK_MS)
      .sort((a, b) => Math.abs(a.at - beat) - Math.abs(b.at - beat));
    for (const { end, at } of tries) {
      // The cut is gone if the two sides play straight on.
      if (end === cut.joinsAt || !holds(end, at)) { merged = true; continue; }
      return { end, beat: at, moved: at - cut.at };
    }
  }
  const near = beats[i]! - cut.at;
  const no = (rest: string): Verdict => ({ note: "no_room", reason: `The nearest beat is ${Math.abs(near)} ms ${near < 0 ? "earlier" : "later"}. ${rest}` });
  if (merged) return { note: "no_room", reason: "Moving this cut to the beat would run the two pieces into each other, so there would be no cut left. It was left as it is." };
  if (maxEnd < minEnd) return no("There is no silence at this cut to move it through without going into a word, so it was left as it is.");
  // How far the cut can move, as heard (output ms).
  const v = speedAt(clip.speed, cut.srcEnd);
  const heard = (end: number) => Math.round((end - cut.srcEnd) / v);
  // What stops it on each side.
  const behind = minEnd > bounds.lo ? "leaving the piece before it too short to play" : "going into a word";
  const ahead = maxEnd < bounds.hi ? "running into the next part of the line" : bounds.nextWord ? "going into a word" : "running out of video";
  // A cut can sit a few ms outside the silence it may move through (it ends where a cut word starts). It then has no
  // room at all one way, and a move the other way has to be at least big enough to bring it back inside.
  if (maxEnd < cut.srcEnd && near > 0) return no(`This cut cannot move later without ${ahead}.`);
  if (maxEnd < cut.srcEnd && near > heard(maxEnd)) return no(`To stay clear of what follows, this cut can only move between ${-heard(maxEnd)} and ${-heard(minEnd)} ms earlier.`);
  if (minEnd > cut.srcEnd && near < 0) return no(`This cut cannot move earlier without ${behind}.`);
  if (minEnd > cut.srcEnd && near < heard(minEnd)) return no(`To stay clear of what comes before, this cut can only move between ${heard(minEnd)} and ${heard(maxEnd)} ms later.`);
  return no(`This cut can move ${Math.max(0, -heard(minEnd))} ms earlier or ${Math.max(0, heard(maxEnd))} ms later, so it cannot reach a beat without ${near < 0 ? behind : ahead}.`);
}

const wordsOf = (p: Project): Map<string, Token> => new Map(p.tokens.map((t) => [t.id, t]));

/** Move one cut, named by its clip and the word before it, onto the nearer of the two beats around it that it can reach. */
export function nudgeCut(p: Project, clipId: string, wordId: string | null, beats: readonly number[]): Nudge {
  const same = (note: Exclude<NudgeNote, "no_room">): Nudge => ({ project: p, changed: false, note, reason: NUDGE_TEXT[note] });
  const cut = nudgeables(p).find((c) => c.clipId === clipId && c.wordId === wordId);
  if (!cut) return same("no_cut");
  const v = judge(p, cut, wordsOf(p), beats, (end, beat) => lands(nudgeables(withNudge(p, clipId, cut.wordId!, end)), cut, beat));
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
  // `onlyGains`: leave a cut alone unless moving it puts more cuts on a beat than before the move.
  const run = (skipped: ReadonlySet<string>, onlyGains: boolean): BeatPlan => {
    let cur = p;
    // The cuts of `cur`: a nudge lengthens or shortens one piece, so every later cut moves by that much.
    let now = cuts.map((c) => ({ ...c }));
    const suggestions: BeatSuggestion[] = [];
    for (let k = 0; k < now.length; k++) {
      const c = now[k]!;
      if (c.wordId === null) continue;
      const v = judge(cur, c, words, beats, c.reaches ? (end, beat) => lands(nudgeables(withNudge(cur, c.clipId, c.wordId!, end)), c, beat) : undefined);
      if ("note" in v) continue;
      const id = `${c.clipId}:${c.wordId}`;
      const chosen = !skipped.has(id);
      const next = withNudge(cur, c.clipId, c.wordId, v.end);
      if (onlyGains) {
        const count = (times: readonly number[]) => times.filter((t) => onBeat(beats, t)).length;
        const delta = v.beat - c.at;
        const then = c.reaches ? nudgeables(next).map((x) => x.at) : now.map((x, j) => (j >= k ? x.at + delta : x.at));
        if (count(then) <= count(now.map((x) => x.at))) continue;
      }
      if (chosen) {
        if (c.reaches) {
          // The neighbour is re-fitted, so read the cuts again (judge has checked this one lands).
          cur = next; now = nudgeables(next);
          k = now.findIndex((x) => x.clipId === c.clipId && x.wordId === c.wordId);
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
  // Moving every cut in turn is usually best, but one move can push later cuts off their beats; then moving only the
  // cuts that gain does better.
  const every = run(new Set(), false), gains = run(new Set(), true);
  const onlyGains = gains.after.onBeat > every.after.onBeat;
  const all = onlyGains ? gains : every;
  if (all.after.onBeat <= before.onBeat) return { suggestions: [], project: p, before, after: before };
  return skip.size === 0 ? all : run(skip, onlyGains);
}

export type LoopUnit = "beat" | "four";

/** A track that repeats under the video: where in it the video starts, and how long one pass is. */
export interface Repeat { startMs: number; loopMs: number }

/** The first and last beat of the pass of the track that beat `i` is in. */
function passOf(beats: readonly number[], i: number, repeat: Repeat | null): [number, number] {
  if (!repeat || repeat.loopMs < 1000) return [0, beats.length - 1];
  const of = (t: number) => Math.floor((t + repeat.startMs) / repeat.loopMs);
  let first = i, last = i;
  while (first > 0 && of(beats[first - 1]!) === of(beats[i]!)) first--;
  while (last + 1 < beats.length && of(beats[last + 1]!) === of(beats[i]!)) last++;
  return [first, last];
}

/**
 * The number beat `i` has for counting bars. On a track that repeats, the count starts over with the music: a beat has
 * the number of the same beat of the first pass, found from the end of its pass (the first may begin part way in).
 */
export function barIndex(beats: readonly number[], i: number, repeat: Repeat | null = null): number {
  const [first, last] = passOf(beats, i, repeat);
  return first === 0 ? i : passOf(beats, 0, repeat)[1] - (last - i);
}

/**
 * The stretch Loop beat repeats around `ms`: the beat, or the bar of four. `bar` is the index (0 to 3) of the first beat
 * that starts a bar. The beats before it, and those left over where a repeating track starts again, are a short bar of
 * their own. The last beat of the track is included, lasting as long as the one before it.
 */
export function loopRange(beats: readonly number[], ms: number, unit: LoopUnit, durationMs: number, bar = 0, repeat: Repeat | null = null): { start: number; end: number } | null {
  if (beats.length < 2) return null;
  let i = 0;
  while (i + 1 < beats.length && beats[i + 1]! <= ms) i++;
  let from = i, to = i + 1;
  if (unit === "four") {
    const [first, last] = passOf(beats, i, repeat);
    const v = barIndex(beats, i, repeat);
    const shift = ((bar % 4) + 4) % 4;
    const down = i - (v - (Math.floor((v - shift) / 4) * 4 + shift));
    from = Math.max(first, down);
    to = Math.min(last + 1, down + 4);
  }
  const start = beats[from]!;
  // The last beat of the track has no beat after it: it lasts as long as the one before.
  const end = Math.min(durationMs, beats[to] ?? beats[beats.length - 1]! * 2 - beats[beats.length - 2]!);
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
