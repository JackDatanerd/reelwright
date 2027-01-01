import { DOCUMENT_LIMITS } from "./document";
import { copyOverlays, withOverlays } from "./broll";
import { copySfx } from "./sfx";
import { CoreError } from "./errors";
import { isPunctuationOnly } from "./lexicon";
import type { Clip, Project } from "./types";

// All operations are pure: they return a new Project and never mutate the input.
// `removed` is always kept in token order, so remove-then-restore gives back
// exactly the same array (no ordering drift).

function tokenIndex(p: Project): Map<string, number> {
  return new Map(p.tokens.map((t, i) => [t.id, i]));
}

function findClip(p: Project, clipId: string): { clip: Clip; at: number } {
  const at = p.sequence.findIndex((c) => c.id === clipId);
  const clip = p.sequence[at];
  if (clip === undefined) throw new CoreError("unknown_clip", `no clip ${clipId}`);
  return { clip, at };
}

function withSequence(p: Project, sequence: Clip[]): Project {
  return { ...p, sequence, version: p.version + 1 };
}

function replaceClip(p: Project, at: number, clip: Clip): Project {
  const sequence = p.sequence.slice();
  sequence[at] = clip;
  return withSequence(p, sequence);
}

export interface CreateClipInput {
  id: string;
  firstTokenId: string;
  lastTokenId: string;
  /** Position in the sequence; defaults to the end. */
  atIndex?: number;
}

/** A clip is a range of one asset's tokens, first..last inclusive. */
export function createClip(p: Project, input: CreateClipInput): Project {
  if (p.sequence.some((c) => c.id === input.id)) throw new CoreError("bad_range", `clip id ${input.id} already exists`);
  const idx = tokenIndex(p);
  const a = idx.get(input.firstTokenId);
  const b = idx.get(input.lastTokenId);
  if (a === undefined) throw new CoreError("unknown_token", `no token ${input.firstTokenId}`);
  if (b === undefined) throw new CoreError("unknown_token", `no token ${input.lastTokenId}`);
  if (a > b) throw new CoreError("bad_range", "first token is after last token");
  const assetId = p.tokens[a]!.assetId;
  for (let i = a; i <= b; i++) {
    if (p.tokens[i]!.assetId !== assetId) throw new CoreError("bad_range", "clip spans more than one asset");
  }
  const clip: Clip = { id: input.id, assetId, firstTokenId: input.firstTokenId, lastTokenId: input.lastTokenId, removed: [] };
  const at = input.atIndex ?? p.sequence.length;
  if (!Number.isInteger(at) || at < 0 || at > p.sequence.length) throw new CoreError("bad_index", `bad index ${at}`);
  const sequence = p.sequence.slice();
  sequence.splice(at, 0, clip);
  return withSequence(p, sequence);
}

function clipRange(p: Project, clip: Clip): [number, number] {
  const idx = tokenIndex(p);
  const a = idx.get(clip.firstTokenId);
  const b = idx.get(clip.lastTokenId);
  if (a === undefined || b === undefined) throw new CoreError("invalid_project", `clip ${clip.id} points at missing tokens`);
  return [a, b];
}

function checkInRange(p: Project, clip: Clip, ids: readonly string[]): void {
  const idx = tokenIndex(p);
  const [a, b] = clipRange(p, clip);
  for (const id of ids) {
    const i = idx.get(id);
    if (i === undefined) throw new CoreError("unknown_token", `no token ${id}`);
    if (i < a || i > b) throw new CoreError("bad_range", `token ${id} is not in clip ${clip.id}`);
  }
}

function sortByToken(p: Project, ids: Iterable<string>): string[] {
  const idx = tokenIndex(p);
  return [...ids].sort((x, y) => idx.get(x)! - idx.get(y)!);
}

/** Cut tokens from one clip only (adds ids to clip.removed). Idempotent. */
export function removeTokens(p: Project, clipId: string, tokenIds: readonly string[]): Project {
  const { clip, at } = findClip(p, clipId);
  checkInRange(p, clip, tokenIds);
  const all = new Set([...clip.removed, ...tokenIds]);
  if (all.size === clip.removed.length) return p; // cutting what is already cut is not an edit
  const removed = sortByToken(p, all);
  return replaceClip(p, at, { ...clip, removed });
}

/**
 * Call after cutting words from a clip. When the cut took the last heard word, the pauses left over go too, so that the
 * line plays nothing instead of dead air. It stays in the script, and bringing the cut back restores all of it. A pause
 * the person asked to keep is left.
 */
export function silenceWordless(before: Project, after: Project, clipId: string): Project {
  if (before === after) return after;
  const heard = (p: Project): boolean => {
    const { clip } = findClip(p, clipId);
    const [a, b] = clipRange(p, clip);
    const cut = new Set(clip.removed);
    return p.tokens.slice(a, b + 1).some((t) => t.kind === "word" && !cut.has(t.id) && !isPunctuationOnly(t.text ?? ""));
  };
  if (!heard(before) || heard(after)) return after;
  const [a, b] = clipRange(after, findClip(after, clipId).clip);
  const rest = after.tokens.slice(a, b + 1).filter((t) => t.hold !== true).map((t) => t.id);
  const done = removeTokens(after, clipId, rest);
  return done === after ? after : { ...done, version: after.version };
}

/** Bring cut tokens back. Idempotent; ids that were not cut are ignored. */
export function restoreTokens(p: Project, clipId: string, tokenIds: readonly string[]): Project {
  const { clip, at } = findClip(p, clipId);
  checkInRange(p, clip, tokenIds);
  const drop = new Set(tokenIds);
  const removed = clip.removed.filter((id) => !drop.has(id));
  if (removed.length === clip.removed.length) return p;
  return replaceClip(p, at, { ...clip, removed });
}

/**
 * Every clip id something still points to: the lines themselves, and the sounds, B-roll and cover left behind by a line
 * that was removed. A new line must take none of them, or it would inherit what the old one had.
 */
export function takenClipIds(p: Project): Set<string> {
  const used = new Set(p.sequence.map((c) => c.id));
  for (const s of p.sfx ?? []) if (s.anchor.on === "cut") used.add(s.anchor.clipId);
  for (const o of p.overlays ?? []) used.add(o.clipId);
  if (p.publish?.cover) used.add(p.publish.cover.clipId);
  // A line id is never shared between the timeline on screen and a stored one.
  for (const t of [...(p.saved?.clips ?? []), ...(p.saved?.main ? [p.saved.main] : [])]) {
    for (const c of t.sequence) used.add(c.id);
    for (const s of t.sfx ?? []) if (s.anchor.on === "cut") used.add(s.anchor.clipId);
    for (const o of t.overlays ?? []) used.add(o.clipId);
  }
  return used;
}

/** Reuse a line: a second, independent clip of the same range. Starts with the same cuts. */
export function duplicateClip(p: Project, clipId: string, newId: string, atIndex?: number): Project {
  const { clip, at } = findClip(p, clipId);
  if (p.sequence.length >= DOCUMENT_LIMITS.maxClips) throw new CoreError("too_many_clips", `a project can hold ${DOCUMENT_LIMITS.maxClips} lines`);
  if (p.sequence.some((c) => c.id === newId)) throw new CoreError("bad_range", `clip id ${newId} already exists`);
  const to = atIndex ?? at + 1;
  if (!Number.isInteger(to) || to < 0 || to > p.sequence.length) throw new CoreError("bad_index", `bad index ${to}`);
  const sequence = p.sequence.slice();
  sequence.splice(to, 0, { ...clip, id: newId, removed: clip.removed.slice(), ...(clip.tightened ? { tightened: clip.tightened.slice() } : {}), ...(clip.cutAt ? { cutAt: { ...clip.cutAt } } : {}), ...(clip.fx ? { fx: { ...clip.fx } } : {}), ...(clip.speed ? { speed: clip.speed.map((k) => ({ ...k })) } : {}), ...(clip.reframe ? { reframe: { keys: clip.reframe.keys.map((k) => ({ ...k })) } } : {}), ...(clip.reframeAt ? { reframeAt: structuredClone(clip.reframeAt) } : {}) });
  return copySfx(p, withSequence(withOverlays(p, copyOverlays(p, clipId, newId)), sequence), clipId, newId);
}

/** Reorder: move a clip so it ends up at toIndex in the new sequence. */
export function moveClip(p: Project, clipId: string, toIndex: number): Project {
  const { clip, at } = findClip(p, clipId);
  if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= p.sequence.length) throw new CoreError("bad_index", `bad index ${toIndex}`);
  const sequence = p.sequence.slice();
  sequence.splice(at, 1);
  sequence.splice(toIndex, 0, clip);
  return withSequence(p, sequence);
}

/** Take a clip out of the sequence. Tokens and other clips are untouched. */
export function deleteClip(p: Project, clipId: string): Project {
  const { at } = findClip(p, clipId);
  const sequence = p.sequence.slice();
  sequence.splice(at, 1);
  return withSequence(withOverlays(p, (p.overlays ?? []).filter((o) => o.clipId !== clipId)), sequence);
}
