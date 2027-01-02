import { outputMs } from "./speed";
import { removeTokens } from "./clips";
import { CoreError } from "./errors";
import { normWord } from "./lexicon";
import { TIGHT_PAUSE_MS, quietStretches } from "./quiet";
import { createTimeMap, type Segment, type TimeMap } from "./timemap";
import type { AudioEvent } from "./transcriber";
import type { AudioSettings, Clip, Project, Token } from "./types";

// Session 10 (SPEC 6): suggestions are DERIVED and nothing changes until the person applies them. Applying adds
// ids to clip.removed (fillers) or clip.tightened (pauses), so every removal can be taken back.

/** um, uh, er, erm and their drawn-out spellings. Words that are only sometimes fillers ("like") are never proposed. */
const ENGLISH_FILLER = /^(u+m+|u+h+m*|e+r+m+|e+r)$/;
/** SPEC 6: to be filled from real recordings only. */
export const SWAHILI_FILLERS: ReadonlySet<string> = new Set<string>();

export function isFiller(text: string): boolean {
  if (/^[^\p{L}]*\p{Lu}{2}/u.test(text)) return false; // "ER" is an emergency room
  const w = normWord(text);
  return ENGLISH_FILLER.test(w) || SWAHILI_FILLERS.has(w);
}

/** Fillers in English and Swahili, but ordinary words elsewhere: German "er" (he) and "um", Portuguese "um" (a), Dutch "eer". */
const REAL_WORD_ELSEWHERE = /^(um|er|e{2,}r)$/;

/**
 * Keep the words that only sound like fillers, by the language the transcriber reported. An unknown language changes
 * nothing. "uh", "uhm" and "erm" are still offered everywhere.
 */
export function protectRealWords(tokens: readonly Token[], language: string | null): Token[] {
  const code = (language ?? "").toLowerCase().split(/[-_]/)[0]!;
  if (["", "en", "eng", "sw", "swa"].includes(code)) return [...tokens];
  return tokens.map((t) => (t.kind === "word" && t.keep === undefined && REAL_WORD_ELSEWHERE.test(normWord(t.text ?? "")) ? { ...t, keep: "language" } : t));
}

/** A pause suggestion must save at least this much to be worth showing. */
const MIN_SAVING_MS = 50;

export interface CleanupSuggestion {
  id: string;
  kind: "filler" | "pause";
  clipId: string;
  tokenIds: string[];
  /** The filler word; empty for a pause. */
  text: string;
  /** Source time where it starts. */
  srcMs: number;
  /** How long it plays now, and how long it would play afterwards. */
  fromMs: number;
  toMs: number;
  /** The times were guessed (pasted or hand-added words): never cut without being asked for by name. */
  estimated?: true;
}

const rangeOfClip = (p: Project, clip: Clip): Token[] => {
  const a = p.tokens.findIndex((t) => t.id === clip.firstTokenId);
  const b = p.tokens.findIndex((t) => t.id === clip.lastTokenId);
  return p.tokens.slice(a, b + 1);
};

/** How long (output ms, so after the clip's speed) a source span of one clip is played. */
export function playedMs(tm: TimeMap, clipId: string, from: number, to: number): number {
  return playedIn(tm.segments.filter((s) => s.clipId === clipId), from, to);
}

const playedIn = (segments: readonly Segment[], from: number, to: number): number =>
  segments.reduce((n, s) => (s.srcEnd <= from || s.srcStart >= to ? n : n + Math.max(0, outputMs(s.speed, Math.max(from, s.srcStart), Math.min(to, s.srcEnd)))), 0);

/** The pieces of each clip, for asking about hundreds of moments without walking the whole timeline for each. */
function byClipOf(tm: TimeMap): (clipId: string) => readonly Segment[] {
  const map = new Map<string, Segment[]>();
  for (const s of tm.segments) {
    const list = map.get(s.clipId);
    if (list) list.push(s);
    else map.set(s.clipId, [s]);
  }
  return (clipId) => map.get(clipId) ?? [];
}

function fillers(p: Project, tm: TimeMap): CleanupSuggestion[] {
  const of = byClipOf(tm);
  return p.sequence.flatMap((clip) => {
    const cut = new Set(clip.removed);
    return rangeOfClip(p, clip)
      .filter((t) => t.kind === "word" && !cut.has(t.id) && t.keep === undefined && isFiller(t.text ?? ""))
      .map((t) => ({ id: `f:${clip.id}:${t.id}`, kind: "filler" as const, clipId: clip.id, tokenIds: [t.id], text: t.text ?? "", srcMs: t.start, fromMs: playedIn(of(clip.id), t.start, t.end), toMs: 0, ...(t.estimated ? { estimated: true as const } : {}) }));
  });
}

function pauses(p: Project): CleanupSuggestion[] {
  const found = p.sequence.flatMap((clip) => {
    const tight = new Set(clip.tightened);
    return quietStretches(rangeOfClip(p, clip), new Set(clip.removed), clip.spanStart, clip.spanEnd)
      .filter((q) => q.gapIds.length > 0 && !q.gapIds.some((id) => tight.has(id)))
      .map((q) => ({ clipId: clip.id, q }));
  });
  if (found.length === 0) return [];
  const byClip = new Map<string, string[]>();
  for (const f of found) {
    const ids = byClip.get(f.clipId);
    if (ids) ids.push(...f.q.gapIds);
    else byClip.set(f.clipId, [...f.q.gapIds]);
  }
  const all = [...byClip].reduce((acc, [clipId, ids]) => tightenPauses(acc, clipId, ids), p);
  const before = byClipOf(createTimeMap(p));
  const after = byClipOf(createTimeMap(all));
  const at = new Map(p.tokens.map((t, i) => [t.id, i]));
  // A pause is only as well known as the words around it.
  const guessed = (gapIds: readonly string[]) => gapIds.some((id) => p.tokens[at.get(id)! - 1]?.estimated === true || p.tokens[at.get(id)! + 1]?.estimated === true);
  return found.flatMap(({ clipId, q }) => {
    const fromMs = playedIn(before(clipId), q.from, q.to);
    const toMs = playedIn(after(clipId), q.from, q.to);
    if (fromMs - toMs < MIN_SAVING_MS) return [];
    return [{ id: `p:${clipId}:${q.gapIds[0]}`, kind: "pause" as const, clipId, tokenIds: q.gapIds, text: "", srcMs: q.from, fromMs, toMs, ...(guessed(q.gapIds) ? { estimated: true as const } : {}) }];
  });
}

/**
 * Fillers and long pauses, in script order. Pauses are worked out as if the fillers NOT in `keep` were already cut,
 * so the silence around a removed "um" counts as one pause.
 */
export function suggestCleanup(p: Project, keep: ReadonlySet<string> = new Set()): CleanupSuggestion[] {
  const f = fillers(p, createTimeMap(p));
  const base = applyCleanup(p, f.filter((s) => !keep.has(s.id)));
  const clipAt = new Map(p.sequence.map((c, i) => [c.id, i]));
  return [...f, ...pauses(base)].sort((a, b) => clipAt.get(a.clipId)! - clipAt.get(b.clipId)! || a.srcMs - b.srcMs);
}

const pickKeys = (s: CleanupSuggestion): string[] => s.tokenIds.map((id) => `${s.clipId}:${id}`);

/**
 * What the person said about a suggestion is remembered per word and pause, not per suggestion: cutting or keeping a filler
 * splits and joins the pauses around it, and a pause they declined must stay declined.
 */
export function pickSuggestion(picked: ReadonlyMap<string, boolean>, s: CleanupSuggestion, on: boolean): Map<string, boolean> {
  const next = new Map(picked);
  for (const key of pickKeys(s)) next.set(key, on);
  return next;
}

/** Ticked unless any part of it was declined. A guessed time is ticked only when all of it was asked for. */
export function suggestionTicked(picked: ReadonlyMap<string, boolean>, s: CleanupSuggestion): boolean {
  const said = pickKeys(s).map((key) => picked.get(key));
  return !said.includes(false) && (!s.estimated || said.every((v) => v === true));
}

/** The suggestions the person unticked, in whole or in part. */
export const declinedSuggestions = (picked: ReadonlyMap<string, boolean>, list: readonly CleanupSuggestion[]): CleanupSuggestion[] =>
  list.filter((s) => pickKeys(s).some((key) => picked.get(key) === false));

/**
 * Remember what was declined in the project itself, so that it is not offered again and the draft leaves it alone: a
 * filler is marked as staying, a pause is held. A pause some line has already shortened is left as it is.
 */
export function keepDeclined(p: Project, declined: readonly CleanupSuggestion[]): Project {
  const shortened = new Set(p.sequence.flatMap((c) => c.tightened ?? []));
  const words = new Set(declined.filter((s) => s.kind === "filler").flatMap((s) => s.tokenIds));
  const gaps = new Set(declined.filter((s) => s.kind === "pause").flatMap((s) => s.tokenIds).filter((id) => !shortened.has(id)));
  let changed = false;
  const tokens = p.tokens.map((t): Token => {
    if (words.has(t.id) && t.keep === undefined) { changed = true; return { ...t, keep: "person" }; }
    if (gaps.has(t.id) && t.kind === "gap" && t.hold !== true) { changed = true; return { ...t, hold: true }; }
    return t;
  });
  return changed ? { ...p, tokens, version: p.version + 1 } : p;
}

/** How many fillers the person has chosen to keep. */
export const keptFillers = (p: Project): number => p.tokens.filter((t) => t.keep === "person").length;

/** Offer the fillers the person kept once more. Words kept because of their language stay kept. */
export function offerKeptFillers(p: Project): Project {
  if (keptFillers(p) === 0) return p;
  const tokens = p.tokens.map((t) => {
    if (t.keep !== "person") return t;
    const { keep: _old, ...rest } = t;
    return rest;
  });
  return { ...p, tokens, version: p.version + 1 };
}

export function applyCleanup(p: Project, chosen: readonly CleanupSuggestion[]): Project {
  // One edit per clip and kind: a long video has hundreds of suggestions, and each edit walks the whole transcript.
  const group = (kind: CleanupSuggestion["kind"]) => {
    const by = new Map<string, string[]>();
    for (const s of chosen) {
      if (s.kind !== kind) continue;
      const ids = by.get(s.clipId) ?? [];
      ids.push(...s.tokenIds);
      by.set(s.clipId, ids);
    }
    return [...by];
  };
  const cut = group("filler").reduce((acc, [clipId, ids]) => removeTokens(acc, clipId, ids), p);
  return group("pause").reduce((acc, [clipId, ids]) => tightenPauses(acc, clipId, ids), cut);
}

function withClip(p: Project, clipId: string, change: (c: Clip) => Set<string>): Project {
  const at = p.sequence.findIndex((c) => c.id === clipId);
  const clip = p.sequence[at];
  if (!clip) throw new CoreError("unknown_clip", `no clip ${clipId}`);
  const ids = change(clip);
  const tightened = rangeOfClip(p, clip).filter((t) => ids.has(t.id)).map((t) => t.id); // token order, so undoing by hand gives the same array
  const { tightened: _old, ...rest } = clip;
  const sequence = p.sequence.slice();
  sequence[at] = tightened.length ? { ...rest, tightened } : rest;
  return { ...p, sequence, version: p.version + 1 };
}

export function tightenPauses(p: Project, clipId: string, gapIds: readonly string[]): Project {
  return withClip(p, clipId, (c) => {
    const gaps = new Set(rangeOfClip(p, c).filter((t) => t.kind === "gap").map((t) => t.id));
    if (!gapIds.every((id) => gaps.has(id))) throw new CoreError("bad_range", "only pauses of this clip can be shortened");
    return new Set([...(c.tightened ?? []), ...gapIds]);
  });
}

/** Give the silence around one pause its full length again. Returns `p` itself when it was not shortened. */
export function restorePause(p: Project, clipId: string, gapId: string): Project {
  const clip = p.sequence.find((c) => c.id === clipId);
  if (!clip?.tightened) return p;
  const q = quietStretches(rangeOfClip(p, clip), new Set(clip.removed), clip.spanStart, clip.spanEnd).find((s) => s.gapIds.includes(gapId));
  const drop = new Set(q?.gapIds ?? [gapId]);
  if (!clip.tightened.some((id) => drop.has(id))) return p;
  return withClip(p, clipId, (c) => new Set((c.tightened ?? []).filter((id) => !drop.has(id))));
}

/** Hold a pause (silence removal skips it), or let go of it. */
export function setHold(p: Project, gapId: string, hold: boolean): Project {
  const at = p.tokens.findIndex((t) => t.id === gapId);
  const token = p.tokens[at];
  if (!token || token.kind !== "gap") throw new CoreError("unknown_token", `no pause ${gapId}`);
  if ((token.hold === true) === hold) return p;
  const { hold: _old, ...rest } = token;
  const tokens = p.tokens.slice();
  tokens[at] = hold ? { ...rest, hold: true } : rest;
  return { ...p, tokens, version: p.version + 1 };
}

/** Noises nobody means to keep, as the transcriber may tag them. Anything else tagged stays held. */
const INCIDENTAL_SOUND = /^(coughs?|coughing|(clears?|clearing) (his |her |their )?throat|throat[ -]?clear(s|ing)?|sniffs?|sniffing|sniffles?|lip[ -]?smacks?|(lip )?smacking|inhales?|inhaling|exhales?|exhaling|breath|breaths|breathing|breathes|swallows?|swallowing|gulps?|background (noise|music|chatter|sounds?)|noise|static|footsteps|typing|keyboard (typing|clicking|sounds?)|mouse clicks?|mouse clicking)$/;
const incidental = (text: string): boolean => INCIDENTAL_SOUND.test(text.toLowerCase().replace(/[()[\]*.]/g, "").trim());

/** A laugh or a demonstrated sound is not a word, so it looks like a pause. Hold the pauses that contain one. */
export function holdSoundPauses(tokens: readonly Token[], events: readonly AudioEvent[]): Token[] {
  const meant = events.filter((e) => !incidental(e.text));
  return tokens.map((t) => (t.kind === "gap" && meant.some((e) => Math.min(t.end, e.endMs) - Math.max(t.start, e.startMs) >= 100) ? { ...t, hold: true } : t));
}

/** Long pauses in the video that clean-up leaves alone because they are held. */
export function heldPauses(p: Project): number {
  const held = new Set<string>();
  for (const clip of p.sequence) {
    const cut = new Set(clip.removed);
    for (const t of rangeOfClip(p, clip)) if (t.kind === "gap" && t.hold === true && !cut.has(t.id) && t.end - t.start > TIGHT_PAUSE_MS) held.add(t.id);
  }
  return held.size;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = { loudness: true, denoise: false };
export const audioSettings = (p: Project): AudioSettings => p.audio ?? DEFAULT_AUDIO_SETTINGS;

export function setAudioSettings(p: Project, next: AudioSettings): Project {
  const now = audioSettings(p);
  if (now.loudness === next.loudness && now.denoise === next.denoise) return p;
  return { ...p, audio: { loudness: next.loudness, denoise: next.denoise }, version: p.version + 1 };
}
