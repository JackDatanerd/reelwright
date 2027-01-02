// Session 21 (SPEC 13.8): B-roll, a second picture over the voice. It is anchored to words of one clip, so cuts,
// reorders and trims move it; the voice and the captions never change. Where it shows on the timeline is derived
// here, once, and the preview and the export plan both read that answer. Pure.
import { DOCUMENT_LIMITS } from "./document";
import { createTimeMap, segmentTimeline, type Segment, type TimeMap } from "./timemap";
import type { Clip, Overlay, Project, Token } from "./types";

/** Per project. Each piece of B-roll is one more video the exporter has open, so this bounds its memory. */
export const MAX_OVERLAYS = 60;

/** One stretch of B-roll on the timeline. Plain numbers, so an export plan can carry it. */
export interface BrollSpan {
  assetId: string;
  /** Timeline ms: shows on [start, end). */
  start: number;
  end: number;
  /** Where in the B-roll video it is at `start` (ms). */
  srcStart: number;
  /** The whole picture with black bars. Absent = fill the frame. */
  fit?: true;
}
export interface OverlaySpan extends BrollSpan { id: string; clipId: string }

export type BrollNote = "unknown_clip" | "unknown_token" | "unknown_overlay" | "taken" | "too_many" | "no_change";
export const BROLL_MESSAGE: Record<BrollNote, string> = {
  unknown_clip: "That line is not in the timeline.",
  unknown_token: "Those words are not in one line. Pick words of a single line.",
  unknown_overlay: "That B-roll is no longer there.",
  taken: "Some of those words already have B-roll. Remove it first.",
  too_many: `A project can hold ${MAX_OVERLAYS} pieces of B-roll.`,
  no_change: "Nothing to change.",
};
export interface BrollResult { project: Project; changed: boolean; note?: BrollNote }
const same = (project: Project, note: BrollNote): BrollResult => ({ project, changed: false, note });

/** The project with this list of B-roll (the field is left out when the list is empty). */
export function withOverlays(p: Project, overlays: readonly Overlay[]): Project {
  const next: Project = { ...p };
  if (overlays.length) next.overlays = [...overlays];
  else delete next.overlays;
  return next;
}
const edited = (p: Project, overlays: readonly Overlay[]): BrollResult => ({ project: { ...withOverlays(p, overlays), version: p.version + 1 }, changed: true });

const indexOfTokens = (p: Project): Map<string, number> => new Map(p.tokens.map((t, i) => [t.id, i]));

/** An id that is not used yet, short enough for a saved document. */
export function freeOverlayId(used: Set<string>, stem = "br"): string {
  let n = 1;
  let id = `${stem.slice(0, 80)}-${n}`;
  while (used.has(id)) id = `${stem.slice(0, 80)}-${++n}`;
  used.add(id);
  return id;
}

/**
 * A piece hung on the token just outside its line: a split left quiet before the line's first word ("lead") or after its
 * last ("tail") with B-roll over it, and no token of the line's own to hold it. It claims none of the line's words.
 */
function edgePiece(o: Overlay, x: number, y: number, a: number, b: number): "lead" | "tail" | null {
  if (x !== y) return null;
  if (x === a - 1 && o.fromStart && (o.pauses === "in" || o.pauses === "both")) return "lead";
  return x === b + 1 && o.toEnd && (o.pauses === "out" || o.pauses === "both") ? "tail" : null;
}

/** Timeline time of a source time in one clip's pieces; a time inside a cut lands on the join. */
const at = (pieces: readonly Segment[], srcMs: number): number => {
  for (const s of pieces) if (s.srcEnd > srcMs) return segmentTimeline(s, Math.max(s.srcStart, srcMs));
  return pieces[pieces.length - 1]!.tlEnd;
};

/**
 * Where each piece of B-roll shows, in timeline order. It runs from its first surviving word to its last; marked
 * `fromStart` / `toEnd` it reaches the line's edge instead, so "swap the whole line" leaves no sliver of the old
 * picture. Two pieces on neighbouring words meet. One whose words are all cut or trimmed away is not listed.
 */
export function overlaySpans(p: Project, tm: TimeMap = createTimeMap(p)): OverlaySpan[] {
  if (!p.overlays?.length) return [];
  const idx = indexOfTokens(p);
  const out: OverlaySpan[] = [];
  for (const clip of p.sequence) {
    const mine = p.overlays.filter((o) => o.clipId === clip.id).sort((a, b) => idx.get(a.firstTokenId)! - idx.get(b.firstTokenId)!);
    const pieces = tm.segments.filter((s) => s.clipId === clip.id);
    if (!mine.length || !pieces.length) continue;
    const cut = new Set(clip.removed);
    const a = idx.get(clip.firstTokenId)!;
    const b = idx.get(clip.lastTokenId)!;
    const words: number[] = [];
    for (let i = a; i <= b; i++) if (p.tokens[i]!.kind === "word" && !cut.has(p.tokens[i]!.id)) words.push(i);
    const clipStart = tm.clipStart(clip.id);
    const clipEnd = tm.clipEnd(clip.id);
    let prev: { span: OverlaySpan; lastWord: number } | null = null;
    for (const o of mine) {
      const x = Math.max(a, idx.get(o.firstTokenId)!);
      const y = Math.min(b, idx.get(o.lastTokenId)!);
      const edge = edgePiece(o, idx.get(o.firstTokenId)!, idx.get(o.lastTokenId)!, a, b);
      if (x > y && (edge === null || words.length === 0)) continue;
      let start: number;
      let end: number;
      let firstWord = -1;
      let lastWord = -1;
      // A piece made for pauses (what a split leaves) starts and ends on one, and any word inside it is a cut word of this
      // line. Anything else was put on words: with those cut or trimmed away, it stays hidden.
      const onPausesOnly = () => {
        const from = idx.get(o.firstTokenId)!, to = idx.get(o.lastTokenId)!;
        return p.tokens[from]!.kind === "gap" && p.tokens[to]!.kind === "gap" && p.tokens.slice(from, to + 1).every((t, n) => t.kind === "gap" || (from + n >= a && from + n <= b));
      };
      if (edge !== null) {
        start = edge === "lead" ? clipStart : at(pieces, p.tokens[words[words.length - 1]!]!.end);
        end = edge === "lead" ? at(pieces, p.tokens[words[0]!]!.start) : clipEnd;
      } else if (words.length === 0) {
        // A silent shot: there are no words to hold on to, so the tokens themselves decide. B-roll that sits on words
        // (all of them cut) stays hidden.
        if (!onPausesOnly()) continue;
        start = o.fromStart ? clipStart : at(pieces, p.tokens[x]!.start);
        end = o.toEnd ? clipEnd : at(pieces, p.tokens[y]!.end);
      } else {
        const held = words.map((i, n) => ({ i, n })).filter((w) => w.i >= x && w.i <= y);
        if (held.length) {
          firstWord = held[0]!.n;
          lastWord = held[held.length - 1]!.n;
          // Told to cover its pauses, a piece that starts or ends on one beside its words takes it in.
          const lead = o.pauses === "in" || o.pauses === "both", trail = o.pauses === "out" || o.pauses === "both";
          const from = lead && x < words[firstWord]! && p.tokens[x]!.kind === "gap" ? x : words[firstWord]!;
          const to = trail && y > words[lastWord]! && p.tokens[y]!.kind === "gap" ? y : words[lastWord]!;
          // The quiet under the pause threshold has no token: told to cover its pauses, it runs to the token beside.
          const near = (i: number, on: boolean) => (on && p.tokens[i]?.assetId === clip.assetId ? p.tokens[i] : undefined);
          start = o.fromStart && firstWord === 0 ? clipStart : at(pieces, near(from - 1, lead)?.end ?? p.tokens[from]!.start);
          end = o.toEnd && lastWord === words.length - 1 ? clipEnd : at(pieces, near(to + 1, trail)?.start ?? p.tokens[to]!.end);
        } else {
          // B-roll on pauses only, at an edge of the line (what a split leaves): it covers the lead-in or the tail.
          const pausesOnly = onPausesOnly();
          if ((o.pauses === "in" || o.pauses === "both" || pausesOnly) && o.fromStart && y < words[0]!) { start = clipStart; end = at(pieces, p.tokens[words[0]!]!.start); }
          else if ((o.pauses === "out" || o.pauses === "both" || pausesOnly) && o.toEnd && x > words[words.length - 1]!) { start = at(pieces, p.tokens[words[words.length - 1]!]!.end); end = clipEnd; }
          else continue;
        }
      }
      if (prev && prev.lastWord >= 0 && firstWord >= 0 && firstWord === prev.lastWord + 1) prev.span.end = start;
      if (prev) start = Math.max(start, prev.span.end);
      if (end <= start) continue;
      const span: OverlaySpan = { id: o.id, clipId: clip.id, assetId: o.assetId, start, end, srcStart: o.srcStartMs, ...(o.fit ? { fit: true as const } : {}) };
      out.push(span);
      prev = { span, lastWord };
    }
  }
  return out;
}

/** The B-roll showing at a timeline time, or null when the voice's own picture shows. `spans` in timeline order. */
export function brollAt<T extends BrollSpan>(spans: readonly T[], t: number): T | null {
  let lo = 0, hi = spans.length - 1, i = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (spans[m]!.start <= t) { i = m; lo = m + 1; } else hi = m - 1; }
  const s = spans[i];
  return s && t < s.end ? s : null;
}

/** One stretch of output frames, within one piece of the voice's picture, that shows B-roll. */
export interface BrollRun {
  assetId: string;
  /** Frames [from, to), counted from the first frame asked about. */
  from: number;
  to: number;
  /** Where in the B-roll video frame `from` is (ms, may be fractional). */
  srcStart: number;
  fit?: true;
}

/** Which of `count` output frames show B-roll. `timeOf(k)` is the timeline time of frame k; each asks `brollAt`, as the preview does. */
export function brollRuns(spans: readonly BrollSpan[], count: number, timeOf: (k: number) => number): BrollRun[] {
  const out: BrollRun[] = [];
  let of: BrollSpan | null = null;
  for (let k = 0; spans.length > 0 && k < count; k++) {
    const t = timeOf(k);
    const s = brollAt(spans, t);
    if (s && s === of) out[out.length - 1]!.to = k + 1;
    else if (s) out.push({ assetId: s.assetId, from: k, to: k + 1, srcStart: s.srcStart + (t - s.start), ...(s.fit ? { fit: true as const } : {}) });
    of = s;
  }
  return out;
}

/** The spans for an export: pieces that carry straight on into each other become one. */
export function brollSpans(p: Project, tm: TimeMap = createTimeMap(p)): BrollSpan[] {
  const out: BrollSpan[] = [];
  for (const { assetId, start, end, srcStart, fit } of overlaySpans(p, tm)) {
    const last = out[out.length - 1];
    if (last && last.assetId === assetId && last.end === start && last.fit === fit && last.srcStart + (last.end - last.start) === srcStart) last.end = end;
    else out.push({ assetId, start, end, srcStart, ...(fit ? { fit } : {}) });
  }
  return out;
}

/** Inside what a saved document takes. Past the end of the B-roll video the voice's own picture comes back. */
const startWithin = (ms: number): number => (Number.isFinite(ms) ? Math.min(DOCUMENT_LIMITS.maxTimeMs, Math.max(0, Math.round(ms))) : 0);

export interface NewOverlay { id: string; clipId: string; firstTokenId: string; lastTokenId: string; assetId: string; srcStartMs?: number }

/** Put B-roll on the words from `firstTokenId` to `lastTokenId` (either order) of one clip. */
export function addOverlay(p: Project, input: NewOverlay): BrollResult {
  const clip = p.sequence.find((c) => c.id === input.clipId);
  if (!clip) return same(p, "unknown_clip");
  const idx = indexOfTokens(p);
  const a = idx.get(clip.firstTokenId)!;
  const b = idx.get(clip.lastTokenId)!;
  let x = idx.get(input.firstTokenId);
  let y = idx.get(input.lastTokenId);
  if (x === undefined || y === undefined || x < a || x > b || y < a || y > b) return same(p, "unknown_token");
  if (x > y) [x, y] = [y, x];
  const word = (i: number) => p.tokens[i]!.kind === "word" && !clip.removed.includes(p.tokens[i]!.id);
  let fromStart = true;
  let toEnd = true;
  for (let i = a; i < x; i++) if (word(i)) fromStart = false;
  for (let i = y + 1; i <= b; i++) if (word(i)) toEnd = false;
  const list = p.overlays ?? [];
  if (list.some((o) => o.clipId === clip.id && idx.get(o.firstTokenId)! <= y! && idx.get(o.lastTokenId)! >= x!)) return same(p, "taken");
  if (list.length >= MAX_OVERLAYS || list.some((o) => o.id === input.id)) return same(p, "too_many");
  return edited(p, [...list, { id: input.id, clipId: clip.id, firstTokenId: p.tokens[x]!.id, lastTokenId: p.tokens[y]!.id, assetId: input.assetId, srcStartMs: startWithin(input.srcStartMs ?? 0), ...(fromStart ? { fromStart: true as const } : {}), ...(toEnd ? { toEnd: true as const } : {}) }]);
}

/** "Swap clip": the whole line gets this picture instead of its own, replacing any B-roll on it. The voice stays. */
export function swapClip(p: Project, clipId: string, assetId: string, id: string): BrollResult {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (!clip) return same(p, "unknown_clip");
  const cleared = withOverlays(p, (p.overlays ?? []).filter((o) => o.clipId !== clipId));
  const r = addOverlay(cleared, { id, clipId, firstTokenId: clip.firstTokenId, lastTokenId: clip.lastTokenId, assetId });
  return r.changed ? r : same(p, r.note!);
}

export function removeOverlay(p: Project, id: string): BrollResult {
  const list = p.overlays ?? [];
  if (!list.some((o) => o.id === id)) return same(p, "unknown_overlay");
  return edited(p, list.filter((o) => o.id !== id));
}

export function updateOverlay(p: Project, id: string, change: { srcStartMs?: number; fit?: boolean }): BrollResult {
  const list = p.overlays ?? [];
  const old = list.find((o) => o.id === id);
  if (!old) return same(p, "unknown_overlay");
  const next: Overlay = { ...old };
  if (change.srcStartMs !== undefined && Number.isFinite(change.srcStartMs)) next.srcStartMs = startWithin(change.srcStartMs);
  if (change.fit !== undefined) { if (change.fit) next.fit = true; else delete next.fit; }
  if (next.srcStartMs === old.srcStartMs && next.fit === old.fit) return same(p, "no_change");
  return edited(p, list.map((o) => (o === old ? next : o)));
}

/**
 * The B-roll after `clip` was split (giving `after`) so that token `k` starts the clip `newId`. What showed stays
 * showing and nothing else starts to: a piece that ran across the split becomes two, and the second starts in its video
 * where the first stops. A half can be covered without holding any of the piece's words (it shows over a pause); that
 * half's piece is put on the pause itself. Null = that would be more pieces than a project can hold.
 */
export function splitOverlays(before: Project, after: Project, clip: Clip, k: number, newId: string): Overlay[] | null {
  const list = before.overlays ?? [];
  const idx = indexOfTokens(before);
  const spans = overlaySpans(before);
  const tm = createTimeMap(after);
  const newStart = tm.clipStart(newId);
  const used = new Set(list.map((o) => o.id));
  const cut = new Set(clip.removed);
  const a = idx.get(clip.firstTokenId)!, b = idx.get(clip.lastTokenId)!;
  const heard = (i: number) => before.tokens[i]!.kind === "word" && !cut.has(before.tokens[i]!.id);
  const pause = (i: number) => before.tokens[i]!.kind === "gap";
  const positions = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, n) => from + n);
  const out: Overlay[] = [];
  /** Pieces that showed nothing: they give way if a piece that did show needs their pause. */
  const unshown = new Set<Overlay>();
  /** Pauses that now carry a piece of their own. */
  const onPause = new Set<number>();
  for (const o of list) {
    if (o.clipId !== clip.id) { out.push(o); continue; }
    const span = spans.find((s) => s.id === o.id);
    const x = idx.get(o.firstTokenId)!, y = idx.get(o.lastTokenId)!;
    // A lead-in stays with the first half, a tail goes with the second.
    const was = edgePiece(o, x, y, a, b);
    if (was !== null) { out.push(was === "tail" ? { ...o, clipId: newId } : o); continue; }
    const later = span ? Math.max(0, newStart - span.start) : 0;
    let first = true;
    for (const second of [false, true]) {
      const [from, to] = second ? [k, b] : [a, k - 1];
      // The part of the piece's words (and hidden words beyond the clip's edges) that falls to this half.
      const lo = second ? Math.max(x, k) : x, hi = second ? y : Math.min(y, k - 1);
      const id = second ? newId : clip.id;
      // Timeline times in the two projects can differ by a rounded millisecond at another speed.
      const shows = span !== undefined && (second ? span.end > newStart + 1 : span.start < newStart - 1);
      const words = positions(from, to).filter(heard);
      let anchor: [number, number] | null = lo <= hi ? [lo, hi] : null;
      let asTail = false, asLead = false;
      let srcStartMs = second ? startWithin(o.srcStartMs + later) : o.srcStartMs;
      // A mark at the split only for a piece that showed there.
      let fromStart = second ? (span ? shows && span.start <= newStart + 1 : lo === x && o.fromStart === true) : o.fromStart === true;
      let toEnd = second ? o.toEnd === true : (span ? span.end >= newStart - 1 && (shows || span.start < newStart) : hi === y && o.toEnd === true);
      // A silent half of B-roll that sits on no word keeps its own stretch of pauses: there is no word to go by.
      const silent = shows && !words.length && !positions(Math.max(a, x), Math.min(b, y)).some(heard) ? positions(lo, hi).filter(pause) : [];
      if (silent.length) {
        anchor = [silent[0]!, silent[silent.length - 1]!];
      } else if (shows && !positions(Math.max(lo, from), Math.min(hi, to)).some(heard)) {
        // Covered, but on none of its words: hang the piece on a pause of this half. Where the piece has tokens here, it is
        // the lead-in or the tail according to where they are; where it has none, it reaches in from the other half.
        const tail = lo <= hi ? words.length > 0 && lo > words[words.length - 1]! : !second;
        const region = !words.length ? positions(from, to) : tail ? positions(words[words.length - 1]! + 1, to) : positions(from, words[0]! - 1);
        // A pause at the edge of another piece's range is free to take: that piece goes by its words.
        const taken = (i: number) => list.some((p) => {
          if (p === o || p.clipId !== clip.id || !spans.some((s) => s.id === p.id)) return false;
          const held = positions(Math.max(a, idx.get(p.firstTokenId)!), Math.min(b, idx.get(p.lastTokenId)!)).filter(heard);
          return held.length ? held[0]! <= i && held[held.length - 1]! >= i : idx.get(p.firstTokenId)! <= i && idx.get(p.lastTokenId)! >= i;
        });
        let free = region.filter((i) => pause(i) && !taken(i));
        // No pause beyond the words (the quiet there is too short to be one): hang it on a cut word, marked as the tail or
        // the lead-in. A lead-in only for a piece that showed from the split to this half's first word.
        const reachesWord = () => span.start <= newStart + 1 && span.end >= (tm.toTimeline(id, before.tokens[words[0]!]!.start, "start") ?? Infinity) - 1;
        const marked = !free.length && words.length > 0 && (tail || (second && reachesWord()));
        if (marked) free = region.filter((i) => !taken(i));
        const at = free.find((i) => i >= lo && i <= hi) ?? free[0];
        if (at !== undefined) {
          anchor = [at, at];
          if (marked) { if (tail) asTail = true; else asLead = true; }
          onPause.add(at);
          fromStart = span.start <= (second ? newStart : tm.clipStart(id)) + 1;
          toEnd = span.end >= (second ? tm.clipEnd(id) : newStart) - 1;
        } else if (words.length) {
          // Nothing of this half to hang it on: it goes on the token across the split (see edgePiece).
          const wordStart = tm.toTimeline(id, before.tokens[words[0]!]!.start, "start");
          const wordEnd = tm.toTimeline(id, before.tokens[words[words.length - 1]!]!.end, "end");
          if (second && span.start <= newStart + 1 && wordStart !== null && span.end >= wordStart - 1) {
            anchor = [k - 1, k - 1];
            asLead = true; fromStart = true; toEnd = false;
          } else if (!second && wordEnd !== null && span.start <= wordEnd + 1 && span.end >= newStart - 1) {
            anchor = [k, k];
            asTail = true; fromStart = false; toEnd = true;
            srcStartMs = startWithin(o.srcStartMs + Math.max(0, wordEnd - span.start));
          }
        }
      } else if (!shows && anchor && pause(anchor[0]) && pause(anchor[1]) && !positions(anchor[0], anchor[1]).some(heard)) {
        anchor = null; // it showed nothing here, and a pause that ends up at the edge of a line would start showing it
      }
      if (!anchor) continue;
      const own = positions(Math.max(anchor[0], from), Math.min(anchor[1], to)).filter(heard);
      const edge = (i: number, side: "start" | "end") => tm.toTimeline(id, before.tokens[i]![side], side);
      if (!second && toEnd && own.length && !(o.toEnd === true && y < k)) {
        const end = edge(own[own.length - 1]!, "end");
        // Both times are the new project's, so no rounding lies between them: a millisecond short is a real gap.
        if (end !== null && end >= newStart) toEnd = false;
      }
      if (second && fromStart && own.length && !(o.fromStart === true && x >= k)) {
        const start = edge(own[0]!, "start");
        if (start !== null && start <= newStart) fromStart = false;
      }
      const { fromStart: _a, toEnd: _b, ...rest } = o;
      const piece: Overlay = {
        ...rest,
        id: first ? o.id : freeOverlayId(used, o.id),
        clipId: id,
        firstTokenId: before.tokens[anchor[0]]!.id,
        lastTokenId: before.tokens[anchor[1]]!.id,
        srcStartMs,
        ...(fromStart ? { fromStart: true as const } : {}),
        ...(toEnd ? { toEnd: true as const } : {}),
        ...(asTail ? { pauses: "out" as const } : asLead ? { pauses: "in" as const } : {}),
      };
      if (!span) unshown.add(piece);
      out.push(piece);
      first = false;
    }
  }
  // Another piece whose range ran over such a pause gives it up: it starts or ends on the token past it.
  for (const at of onPause) {
    const own = out.find((p) => p.clipId !== undefined && idx.get(p.firstTokenId) === at && idx.get(p.lastTokenId) === at);
    for (let n = 0; own && n < out.length; n++) {
      const p = out[n]!;
      const from = idx.get(p.firstTokenId)!, to = idx.get(p.lastTokenId)!;
      if (p === own || p.clipId !== own.clipId || from > at || to < at || from === to) continue;
      const rest = positions(from, at - 1).some(heard) || to === at ? { ...p, lastTokenId: before.tokens[at - 1]!.id } : { ...p, firstTokenId: before.tokens[at + 1]!.id };
      if (unshown.delete(p)) unshown.add(rest);
      out[n] = rest;
    }
  }
  const meets = (p: Overlay, q: Overlay) => p.clipId === q.clipId && idx.get(p.firstTokenId)! <= idx.get(q.lastTokenId)! && idx.get(p.lastTokenId)! >= idx.get(q.firstTokenId)!;
  const kept = out.filter((p) => !unshown.has(p) || !out.some((q) => !unshown.has(q) && meets(p, q)));
  return kept.length > MAX_OVERLAYS ? null : kept;
}

/** The B-roll after a clip was copied: the copy gets its own (as many as still fit). */
export function copyOverlays(p: Project, clipId: string, newId: string): Overlay[] {
  const list = p.overlays ?? [];
  const used = new Set(list.map((o) => o.id));
  const copies = list.filter((o) => o.clipId === clipId).slice(0, MAX_OVERLAYS - list.length).map((o) => ({ ...o, id: freeOverlayId(used, o.id), clipId: newId }));
  return [...list, ...copies];
}

/** What is wrong with the B-roll of a project; `index` is the position of each token. */
export function overlayProblems(p: Project, index: ReadonlyMap<string, number>): string[] {
  const list: readonly Overlay[] = p.overlays ?? [];
  const issues: string[] = [];
  if (list.length > MAX_OVERLAYS) issues.push("too much B-roll");
  const ids = new Set<string>();
  const taken: Array<{ clipId: string; x: number; y: number }> = [];
  for (const o of list) {
    if (ids.has(o.id)) issues.push(`duplicate B-roll id ${o.id}`);
    ids.add(o.id);
    const clip = p.sequence.find((c) => c.id === o.clipId);
    if (!clip) { issues.push(`B-roll ${o.id}: unknown clip`); continue; }
    const x = index.get(o.firstTokenId);
    const y = index.get(o.lastTokenId);
    const ofClip = (i: number | undefined): i is number => i !== undefined && (p.tokens[i] as Token).assetId === clip.assetId;
    if (!ofClip(x) || !ofClip(y) || x > y) { issues.push(`B-roll ${o.id}: its words are not in the clip's video`); continue; }
    if (!Number.isInteger(o.srcStartMs) || o.srcStartMs < 0) issues.push(`B-roll ${o.id}: bad start time`);
    if (taken.some((t) => t.clipId === o.clipId && t.x <= y && t.y >= x)) issues.push(`B-roll ${o.id}: overlaps other B-roll`);
    taken.push({ clipId: o.clipId, x, y });
  }
  return issues;
}

/** The spans as they are really seen: one ends where its video runs out. `durationOf` = null when not known. */
export function seenBroll<T extends BrollSpan>(spans: readonly T[], durationOf: (assetId: string) => number | null): T[] {
  return spans.flatMap((s) => {
    const length = durationOf(s.assetId);
    const end = length === null ? s.end : Math.min(s.end, s.start + Math.max(0, length - s.srcStart));
    return end > s.start ? [{ ...s, end }] : [];
  });
}

/**
 * For the pacing rule: the voice's pieces with each stretch of B-roll set apart as a picture of its own, so B-roll
 * starting or ending counts as a new shot. `spans` in timeline order.
 */
export function pacingPieces<T extends { clipId: string; tlStart: number; tlEnd: number; centre: number }>(pieces: readonly T[], spans: readonly BrollSpan[]): Array<T | { clipId: string; tlStart: number; tlEnd: number; centre: number }> {
  if (!spans.length) return [...pieces];
  const out: Array<T | { clipId: string; tlStart: number; tlEnd: number; centre: number }> = [];
  for (const p of pieces) {
    let t = p.tlStart;
    while (t < p.tlEnd) {
      const on = brollAt(spans, t);
      const until = Math.min(p.tlEnd, on ? on.end : (spans.find((s) => s.start > t)?.start ?? p.tlEnd));
      out.push(on ? { clipId: `broll:${on.assetId}:${on.start}`, tlStart: t, tlEnd: until, centre: 5000 } : { ...p, tlStart: t, tlEnd: until });
      t = until;
    }
  }
  return out;
}
