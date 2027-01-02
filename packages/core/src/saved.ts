// Saved clips: several short videos kept in one project, made from the same recording.
//
// The words, caption style, brand, music and sound settings belong to the project and are shared. Each saved clip has
// its own lines, B-roll, sound effects and post text. ONE timeline is on screen at a time: the project's sequence,
// overlays, sfx and publish ARE that timeline, so every editing function works on it unchanged. While a saved clip is
// open, the whole video's timeline waits in `saved.main` and the open clip's own entry is empty (nothing is held
// twice, so nothing can be out of date). A stored timeline is fitted to the words whenever it is read: words removed
// from the script take their lines with them and never make the project unreadable.
import { overlayProblems } from "./broll";
import { takenClipIds } from "./clips";
import { sfxProblems } from "./sfx";
import { createTimeMap } from "./timemap";
import { clipProblems } from "./validate";
import type { EditResult } from "./caption-edit";
import type { Clip, Overlay, Project, SavedClip, SavedClips, Sfx, Timeline, Token } from "./types";

export const SAVED_LIMITS = { max: 30, maxName: 80 } as const;
/** Short, and safe to put in a database column and a file name. */
export const isSavedId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(v);

export const SAVED_MESSAGE = {
  unknown: "That saved clip is no longer there.",
  full: `A project holds at most ${SAVED_LIMITS.max} saved clips. Remove one first.`,
  words_gone: "The words of that clip are no longer in the script.",
  empty: "There is nothing on the timeline to save.",
  exists: "This stretch is already saved.",
} as const;

export function timelineOf(p: Project): Timeline {
  return { sequence: p.sequence, ...(p.titles ? { titles: p.titles } : {}), ...(p.overlays ? { overlays: p.overlays } : {}), ...(p.sfx ? { sfx: p.sfx } : {}), ...(p.publish ? { publish: p.publish } : {}) };
}

export function withTimeline(p: Project, t: Timeline): Project {
  const next: Project = { ...p, sequence: t.sequence };
  if (t.overlays?.length) next.overlays = t.overlays; else delete next.overlays;
  if (t.sfx?.length) next.sfx = t.sfx; else delete next.sfx;
  if (t.publish) next.publish = t.publish; else delete next.publish;
  if (t.titles?.length) next.titles = t.titles; else delete next.titles;
  return next;
}

/** A stored timeline cut down to what the words still allow. Returns `t` itself when nothing had to change. */
export function fitTimeline(tokens: readonly Token[], index: ReadonlyMap<string, number>, t: Timeline): Timeline {
  let changed = false;
  const sequence: Clip[] = [];
  const ids = new Set<string>();
  for (const c of t.sequence) {
    let clip = c;
    if (ids.has(clip.id)) { changed = true; continue; }
    if (clipProblems(tokens, index, clip).length) {
      changed = true;
      const a = index.get(clip.firstTokenId), b = index.get(clip.lastTokenId);
      if (a === undefined || b === undefined) continue;
      const inside = (id: string) => { const i = index.get(id); return i !== undefined && i >= a && i <= b; };
      const { spanStart: _s, spanEnd: _e, cutAt: _c, tightened, ...rest } = clip;
      clip = { ...rest, removed: clip.removed.filter(inside) };
      const kept = tightened?.filter((id) => inside(id) && tokens[index.get(id)!]!.kind === "gap");
      if (kept?.length) clip.tightened = kept;
      if (clipProblems(tokens, index, clip).length) continue;
    }
    ids.add(clip.id);
    sequence.push(clip);
  }
  const base = { tokens: tokens as Token[], sequence } as Project;
  const overlays: Overlay[] = [];
  for (const o of t.overlays ?? []) {
    if (overlayProblems({ ...base, overlays: [...overlays, o] }, index).length) changed = true;
    else overlays.push(o);
  }
  const sfx: Sfx[] = [];
  for (const s of t.sfx ?? []) {
    if ((s.anchor.on === "cut" && !ids.has(s.anchor.clipId)) || sfxProblems({ ...base, sfx: [...sfx, s] }).length) changed = true;
    else sfx.push(s);
  }
  let publish = t.publish;
  if (publish?.cover && !ids.has(publish.cover.clipId)) {
    changed = true;
    const { cover: _c, ...rest } = publish;
    publish = rest;
  }
  if (!changed) return t;
  return { sequence, ...(t.titles ? { titles: t.titles } : {}), ...(overlays.length ? { overlays } : {}), ...(sfx.length ? { sfx } : {}), ...(publish ? { publish } : {}) };
}

const indexOf = (p: Project) => new Map(p.tokens.map((t, i) => [t.id, i]));

const entryOf = (id: string, name: string, t: Timeline): SavedClip => ({ id, name, ...t });
const timelineIn = (e: SavedClip): Timeline => { const { id: _i, name: _n, ...t } = e; return t; };

function withSaved(p: Project, saved: SavedClips): Project {
  const next: Project = { ...p, saved };
  if (!saved.clips.length && saved.open === undefined) delete next.saved;
  return next;
}

/** The whole video's timeline, whichever clip is on screen. */
export const mainTimeline = (p: Project): Timeline => (p.saved?.open !== undefined && p.saved.main ? fitTimeline(p.tokens, indexOf(p), p.saved.main) : timelineOf(p));

/** Every stored timeline fitted to the words, after words were taken out. Empty clips go; the open one stays. */
export function fitSaved(p: Project): Project {
  if (!p.saved) return p;
  const index = indexOf(p);
  const { open, main } = p.saved;
  const clips = p.saved.clips.flatMap((e) => {
    if (e.id === open) return [e];
    const was = timelineIn(e);
    const now = fitTimeline(p.tokens, index, was);
    return now === was ? [e] : now.sequence.length ? [entryOf(e.id, e.name, now)] : [];
  });
  return withSaved(p, { clips, ...(open !== undefined ? { open, main: fitTimeline(p.tokens, index, main ?? { sequence: [] }) } : {}) });
}

/** The timeline of one saved clip, live if it is the one on screen. */
export function savedTimeline(p: Project, id: string): Timeline | null {
  const e = p.saved?.clips.find((x) => x.id === id);
  if (!e) return null;
  return p.saved!.open === id ? timelineOf(p) : fitTimeline(p.tokens, indexOf(p), timelineIn(e));
}

/** The project as one saved clip would render it: for measuring and for export. Null when there is nothing to show. */
export function viewSaved(p: Project, id: string): Project | null {
  const t = savedTimeline(p, id);
  if (!t || !t.sequence.length) return null;
  const { saved: _s, ...rest } = p;
  return withTimeline(rest, t);
}

export const savedDurationMs = (p: Project, id: string): number => {
  const v = viewSaved(p, id);
  return v ? createTimeMap(v).duration : 0;
};

/** The saved clip that is exactly this one stretch, if any. */
export function savedStretch(p: Project, firstTokenId: string, lastTokenId: string): string | null {
  for (const e of p.saved?.clips ?? []) {
    const s = p.saved!.open === e.id ? p.sequence : e.sequence;
    if (s.length === 1 && s[0]!.firstTokenId === firstTokenId && s[0]!.lastTokenId === lastTokenId) return e.id;
  }
  return null;
}

const cleanName = (name: string, fallback: string) => name.replace(/\s+/g, " ").trim().slice(0, SAVED_LIMITS.maxName).replace(/[\ud800-\udbff]$/, "") || fallback;

/** A copy with line ids of its own: two timelines never share one, so an edit can never be carried to the wrong line. */
function withOwnIds(p: Project, t: Timeline): Timeline {
  const used = takenClipIds(p);
  const renamed = new Map<string, string>();
  let n = 1;
  const sequence = t.sequence.map((c) => {
    while (used.has(`kept-${n}`)) n++;
    const id = `kept-${n}`;
    used.add(id);
    renamed.set(c.id, id);
    return { ...c, id };
  });
  const line = (id: string) => renamed.get(id) ?? id;
  const overlays = t.overlays?.map((o) => ({ ...o, clipId: line(o.clipId) }));
  const sfx = t.sfx?.map((s) => (s.anchor.on === "cut" ? { ...s, anchor: { ...s.anchor, clipId: line(s.anchor.clipId) } } : s));
  const publish = t.publish?.cover ? { ...t.publish, cover: { ...t.publish.cover, clipId: line(t.publish.cover.clipId) } } : t.publish;
  return { sequence, ...(t.titles ? { titles: t.titles } : {}), ...(overlays ? { overlays } : {}), ...(sfx ? { sfx } : {}), ...(publish ? { publish } : {}) };
}

function add(p: Project, entry: SavedClip): EditResult {
  const clips = p.saved?.clips ?? [];
  if (clips.length >= SAVED_LIMITS.max) return { project: p, changed: false, reason: SAVED_MESSAGE.full };
  if (!isSavedId(entry.id) || clips.some((e) => e.id === entry.id)) return { project: p, changed: false, reason: SAVED_MESSAGE.exists };
  return { project: withSaved({ ...p, version: p.version + 1 }, { ...p.saved, clips: [...clips, entry] }), changed: true };
}

/** Keep a copy of what is on the timeline now. */
export function saveCurrent(p: Project, id: string, name: string): EditResult {
  if (!p.sequence.length) return { project: p, changed: false, reason: SAVED_MESSAGE.empty };
  return add(p, entryOf(id, cleanName(name, `Clip ${(p.saved?.clips.length ?? 0) + 1}`), withOwnIds(p, timelineOf(p))));
}

/**
 * Keep one stretch of one video as a clip of its own, without touching the timeline on screen. Cuts, framing, speed and
 * effects the whole video already has inside it come along; the hook becomes its post title.
 */
export function saveStretch(p: Project, o: { id: string; name: string; hook?: string; assetId: string; firstTokenId: string; lastTokenId: string }, open: (base: Project) => EditResult): EditResult {
  if (savedStretch(p, o.firstTokenId, o.lastTokenId)) return { project: p, changed: false, reason: SAVED_MESSAGE.exists };
  const base = withTimeline(p, mainTimeline(p));
  const alone = base.sequence.length === 1 && base.sequence[0]!.firstTokenId === o.firstTokenId && base.sequence[0]!.lastTokenId === o.lastTokenId;
  const made = alone ? null : open(base);
  if (made && !made.changed) return { project: p, changed: false, reason: made.reason ?? SAVED_MESSAGE.words_gone };
  const source = made ? made.project : base;
  const title = (o.hook ?? "").trim().slice(0, 150);
  const timeline = withOwnIds(p, { sequence: source.sequence, ...(title ? { publish: { title, caption: "", hashtags: [] } } : {}) });
  return add(p, entryOf(o.id, cleanName(o.name, `Clip ${(p.saved?.clips.length ?? 0) + 1}`), timeline));
}

/** What is on screen goes back where it belongs, ready for another timeline to come on. */
function stash(p: Project): { main: Timeline; clips: SavedClip[] } {
  const now = timelineOf(p);
  const { open, main, clips } = p.saved!;
  return open === undefined ? { main: now, clips } : { main: main ?? { sequence: [] }, clips: clips.map((e) => (e.id === open ? entryOf(e.id, e.name, now) : e)) };
}

/** Put a saved clip on the timeline. Every editing tool then works on it. */
export function openSaved(p: Project, id: string): EditResult {
  if (!p.saved?.clips.some((e) => e.id === id)) return { project: p, changed: false, reason: SAVED_MESSAGE.unknown };
  if (p.saved.open === id) return { project: p, changed: false, reason: "already on the timeline" };
  const target = savedTimeline(p, id)!;
  if (!target.sequence.length) return { project: p, changed: false, reason: SAVED_MESSAGE.words_gone };
  const { main, clips } = stash(p);
  const next = withTimeline({ ...p, version: p.version + 1 }, target);
  return { project: withSaved(next, { clips: clips.map((e) => (e.id === id ? entryOf(e.id, e.name, { sequence: [] }) : e)), open: id, main }), changed: true };
}

/** Back to the whole video; the open clip keeps what was done to it. */
export function closeSaved(p: Project): EditResult {
  if (p.saved?.open === undefined) return { project: p, changed: false, reason: "the whole video is already on the timeline" };
  const { main, clips } = stash(p);
  const next = withTimeline({ ...p, version: p.version + 1 }, fitTimeline(p.tokens, indexOf(p), main));
  return { project: withSaved(next, { clips }), changed: true };
}

export function removeSaved(p: Project, id: string): EditResult {
  if (!p.saved?.clips.some((e) => e.id === id)) return { project: p, changed: false, reason: SAVED_MESSAGE.unknown };
  const base = p.saved.open === id ? closeSaved(p).project : p;
  return { project: withSaved({ ...base, version: p.version + 1 }, { ...base.saved!, clips: base.saved!.clips.filter((e) => e.id !== id) }), changed: true };
}

export function renameSaved(p: Project, id: string, name: string): EditResult {
  const e = p.saved?.clips.find((x) => x.id === id);
  const next = e ? cleanName(name, e.name) : "";
  if (!e || next === e.name) return { project: p, changed: false, reason: e ? "no change" : SAVED_MESSAGE.unknown };
  return { project: withSaved({ ...p, version: p.version + 1 }, { ...p.saved!, clips: p.saved!.clips.map((x) => (x.id === id ? { ...x, name: next } : x)) }), changed: true };
}

/** The assets the stored timelines name (the one on screen is counted by the caller). */
export function savedAssetIds(p: Project): string[] {
  const stored: Timeline[] = [...(p.saved?.clips ?? []), ...(p.saved?.main ? [p.saved.main] : [])];
  return stored.flatMap((t) => [...t.sequence.map((c) => c.assetId), ...(t.overlays ?? []).map((o) => o.assetId), ...(t.sfx ?? []).flatMap((s) => (s.assetId ? [s.assetId] : [])), ...(t.publish?.cover ? [t.publish.cover.assetId] : [])]);
}
