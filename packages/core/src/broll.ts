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
      if (x > y) continue;
      let start: number;
      let end: number;
      let firstWord = -1;
      let lastWord = -1;
      if (words.length === 0) {
        // A silent shot: there are no words to hold on to, so the tokens themselves decide.
        start = o.fromStart ? clipStart : at(pieces, p.tokens[x]!.start);
        end = o.toEnd ? clipEnd : at(pieces, p.tokens[y]!.end);
      } else {
        const held = words.map((i, n) => ({ i, n })).filter((w) => w.i >= x && w.i <= y);
        if (!held.length) continue;
        firstWord = held[0]!.n;
        lastWord = held[held.length - 1]!.n;
        start = o.fromStart && firstWord === 0 ? clipStart : at(pieces, p.tokens[words[firstWord]!]!.start);
        end = o.toEnd && lastWord === words.length - 1 ? clipEnd : at(pieces, p.tokens[words[lastWord]!]!.end);
      }
      if (prev && firstWord >= 0 && firstWord === prev.lastWord + 1) prev.span.end = start;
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

/** Inside what a saved document takes. Past the end of the B-roll video the picture holds its last frame anyway. */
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
 * The B-roll after `clip` was split so that token `k` starts the clip `newId`. What showed stays showing: a piece
 * that ran across the split becomes two, and the second starts in its video where the first stops (`newStart` is
 * where the new clip begins on the timeline). Null = that would be more pieces than a project can hold.
 */
export function splitOverlays(before: Project, clip: Clip, k: number, newId: string, newStart: number): Overlay[] | null {
  const list = before.overlays ?? [];
  const idx = indexOfTokens(before);
  const spans = overlaySpans(before);
  const used = new Set(list.map((o) => o.id));
  const out: Overlay[] = [];
  for (const o of list) {
    if (o.clipId !== clip.id) { out.push(o); continue; }
    const span = spans.find((s) => s.id === o.id);
    // Did it show up to the split, and from it? Then it must still reach the new edge between the two lines.
    const upTo = span !== undefined && span.end >= newStart;
    const from = span !== undefined && span.start <= newStart;
    const later = span ? Math.max(0, newStart - span.start) : 0;
    const marked = (piece: Overlay, fromStart: boolean, toEnd: boolean): Overlay => {
      const { fromStart: _a, toEnd: _b, ...rest } = piece;
      return { ...rest, ...(fromStart ? { fromStart: true as const } : {}), ...(toEnd ? { toEnd: true as const } : {}) };
    };
    if (idx.get(o.lastTokenId)! < k) { out.push(marked(o, o.fromStart === true, span ? upTo : o.toEnd === true)); continue; }
    if (idx.get(o.firstTokenId)! >= k) { out.push(marked({ ...o, clipId: newId, srcStartMs: startWithin(o.srcStartMs + later) }, span ? from : o.fromStart === true, o.toEnd === true)); continue; }
    out.push(marked({ ...o, lastTokenId: before.tokens[k - 1]!.id }, o.fromStart === true, upTo));
    out.push(marked({ ...o, id: freeOverlayId(used, o.id), clipId: newId, firstTokenId: before.tokens[k]!.id, srcStartMs: startWithin(o.srcStartMs + later) }, from, o.toEnd === true));
  }
  return out.length > MAX_OVERLAYS ? null : out;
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

/**
 * For the pacing rule: the voice's pieces with each stretch of B-roll set apart as a picture of its own, so B-roll
 * starting or ending counts as a new shot. `spans` in timeline order.
 */
export function pacingPieces<T extends { clipId: string; tlStart: number; tlEnd: number; centre: number }>(pieces: readonly T[], spans: readonly BrollSpan[]): Array<{ clipId: string; tlStart: number; tlEnd: number; centre: number }> {
  if (!spans.length) return [...pieces];
  const out: Array<{ clipId: string; tlStart: number; tlEnd: number; centre: number }> = [];
  for (const p of pieces) {
    let t = p.tlStart;
    while (t < p.tlEnd) {
      const on = brollAt(spans, t);
      const until = Math.min(p.tlEnd, on ? on.end : (spans.find((s) => s.start > t)?.start ?? p.tlEnd));
      out.push(on ? { clipId: `broll:${on.assetId}:${on.start}`, tlStart: t, tlEnd: until, centre: 5000 } : { clipId: p.clipId, tlStart: t, tlEnd: until, centre: p.centre });
      t = until;
    }
  }
  return out;
}
