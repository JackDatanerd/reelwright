// A saved project that cannot be read, because one value in it is not allowed, still holds all the rest. This takes out
// what is wrong and keeps everything else. It is never done unasked: the person is told what would be lost first, and
// the file as it was is set aside (the API).
import { parseBrand } from "./brand";
import { MAX_OVERLAYS, overlayProblems } from "./broll";
import {
  DOCUMENT_LIMITS, DOCUMENT_SCHEMA_VERSION, parseClip, parseDocument, parseMusic, parseOverlay, parsePublish, parseSfx,
  parseToken, scrub, serializeDocument, unknownFields, upgradeDocument,
} from "./document";
import { MAX_SFX, sfxProblems } from "./sfx";
import type { Brand, Clip, Overlay, Project, Sfx, Token } from "./types";
import { validateProject } from "./validate";

export interface Salvage {
  project: Project;
  /** What had to go, in words for the person. Empty = nothing. */
  lost: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= DOCUMENT_LIMITS.maxIdChars;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const CLIP_EXTRAS = ["label", "tightened", "cutAt", "speed", "fx", "spanStart", "spanEnd", "reframe", "wholePicture", "reframeAt"] as const;

/**
 * The most words and pauses of one video that can stay, in the order they stand, with none starting before the one kept
 * ahead of it has ended. One wrong time then costs that one word, not everything said after it.
 */
function longestRun(tokens: readonly Token[]): Token[] {
  const tail: number[] = []; // tail[n]: the token that ends the run of length n+1 which ends soonest
  const before: number[] = [];
  tokens.forEach((t, i) => {
    let lo = 0, hi = tail.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (tokens[tail[m]!]!.end <= t.start) lo = m + 1; else hi = m; }
    before[i] = lo ? tail[lo - 1]! : -1;
    // It may also follow a shorter run and end sooner than what ends that length now.
    if (lo === tail.length || t.end < tokens[tail[lo]!]!.end) tail[lo] = i;
  });
  const out: Token[] = [];
  for (let i = tail.length ? tail[tail.length - 1]! : -1; i >= 0; i = before[i]!) out.push(tokens[i]!);
  return out.reverse();
}

/**
 * A line whose id is too long to be saved is given a shorter one, here and wherever it is named. Nothing is lost by it.
 */
function shortenLineIds(p: Record<string, unknown>): Record<string, unknown> {
  const max = DOCUMENT_LIMITS.maxIdChars;
  const used = new Set(list(p.sequence).map((c) => (isRecord(c) ? c.id : undefined)));
  const renamed = new Map<unknown, string>();
  let n = 0;
  for (const c of list(p.sequence)) {
    if (!isRecord(c) || typeof c.id !== "string" || c.id.length <= max || renamed.has(c.id)) continue;
    let id = "";
    do id = `${c.id.slice(0, 80)}-r${++n}`; while (used.has(id));
    used.add(id);
    renamed.set(c.id, id);
  }
  if (!renamed.size) return p;
  const line = (id: unknown) => renamed.get(id) ?? id;
  const named = (v: unknown) => (isRecord(v) && v.clipId !== undefined ? { ...v, clipId: line(v.clipId) } : v);
  const out: Record<string, unknown> = { ...p, sequence: list(p.sequence).map((c) => (isRecord(c) ? { ...c, id: line(c.id) } : c)) };
  if (Array.isArray(p.overlays)) out.overlays = p.overlays.map(named);
  if (Array.isArray(p.sfx)) out.sfx = p.sfx.map((s) => (isRecord(s) ? { ...s, anchor: named(s.anchor) } : s));
  if (isRecord(p.publish) && p.publish.cover !== undefined) out.publish = { ...p.publish, cover: named(p.publish.cover) };
  return out;
}

/**
 * null = nothing can be made of it, or it is from a newer version of the app (which must not be cut down to what this
 * one knows). Never throws.
 */
export function salvageDocument(raw: unknown): Salvage | null {
  try { return salvage(raw); } catch { return null; }
}

function salvage(raw: unknown): Salvage | null {
  if (unknownFields(raw).length) return null;
  const input = upgradeDocument(scrub(raw, 0));
  if (!isRecord(input) || input.schemaVersion !== DOCUMENT_SCHEMA_VERSION || !isRecord(input.project)) return null;
  const p = shortenLineIds(input.project);
  if (!Array.isArray(p.tokens) || !Array.isArray(p.sequence)) return null;
  const lost: string[] = [];

  // Words and pauses. Each video's are gathered together, so a mixed-up order between videos costs nothing.
  const byAsset = new Map<string, Token[]>();
  const rawAt = new Map<string, number>(); // where each id stood, to shorten a line whose end word is gone
  let badWords = 0, plainWords = 0, kept = 0;
  p.tokens.forEach((value, i) => {
    if (isRecord(value) && isId(value.id) && !rawAt.has(value.id)) rawAt.set(value.id, i);
    let t = parseToken(value, i);
    if (typeof t === "string" && isRecord(value)) {
      const { id, assetId, kind, start, end, text } = value;
      t = parseToken({ id, assetId, kind, start, end, text }, i);
      if (typeof t !== "string") plainWords++;
    }
    const mine = typeof t === "string" ? undefined : byAsset.get(t.assetId) ?? [];
    if (typeof t === "string" || !mine || rawAt.get(t.id) !== i || t.end < t.start) { badWords++; return; }
    mine.push(t);
    byAsset.set(t.assetId, mine);
  });
  for (const [assetId, all] of byAsset) {
    const run = longestRun(all).slice(0, DOCUMENT_LIMITS.maxTokens - kept);
    badWords += all.length - run.length;
    kept += run.length;
    byAsset.set(assetId, run);
  }
  const tokens = [...byAsset.values()].flat();
  if (tokens.length === 0 && p.tokens.length > 0) return null;
  if (badWords) lost.push(many(badWords, "word or pause", "words or pauses"));
  if (plainWords) lost.push(`caption settings on ${many(plainWords, "word")}`);
  const index = new Map(tokens.map((t, i) => [t.id, i]));

  // Lines: first what a line cannot do without, then each setting that is allowed.
  const sequence: Clip[] = [];
  const clipIds = new Set<string>();
  let badLines = 0, plainLines = 0;
  for (const value of p.sequence) {
    if (!isRecord(value) || !isId(value.id) || !isId(value.assetId) || clipIds.has(value.id) || sequence.length >= DOCUMENT_LIMITS.maxClips) { badLines++; continue; }
    const assetId = value.assetId;
    const mine = byAsset.get(assetId) ?? [];
    const from = typeof value.firstTokenId === "string" ? rawAt.get(value.firstTokenId) : undefined;
    const to = typeof value.lastTokenId === "string" ? rawAt.get(value.lastTokenId) : undefined;
    const inRange = from === undefined || to === undefined ? [] : mine.filter((t) => rawAt.get(t.id)! >= from && rawAt.get(t.id)! <= to);
    if (inRange.length === 0) { badLines++; continue; }
    const ids = new Set(inRange.map((t) => t.id));
    const gaps = new Set(inRange.filter((t) => t.kind === "gap").map((t) => t.id));
    const only = (v: unknown, allowed: ReadonlySet<string>) => [...new Set(list(v).filter((x): x is string => typeof x === "string" && allowed.has(x)))];
    const base = { id: value.id, assetId, firstTokenId: inRange[0]!.id, lastTokenId: inRange[inRange.length - 1]!.id, removed: only(value.removed, ids) };
    const check = (candidate: object): Clip | null => {
      const clip = parseClip(candidate, 0);
      if (typeof clip === "string") return null;
      return validateProject({ tokens: mine, sequence: [clip], music: null, captionStyle: {}, version: 0 }).length ? null : clip;
    };
    const extras: Record<string, unknown> = {};
    for (const k of CLIP_EXTRAS) if (value[k] !== undefined) extras[k] = k === "tightened" ? only(value[k], gaps) : value[k];
    let clip = check({ ...base, ...extras });
    if (!clip) {
      plainLines++;
      const good: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(extras)) if (check({ ...base, ...good, [k]: v })) good[k] = v;
      clip = check({ ...base, ...good });
    }
    if (!clip) { badLines++; continue; }
    clipIds.add(clip.id);
    sequence.push(clip);
  }
  if (badLines) lost.push(many(badLines, "line"));
  if (plainLines) lost.push(`settings on ${many(plainLines, "line")}`);

  let captionStyle: Record<string, unknown> = {};
  if (isRecord(p.captionStyle) && JSON.stringify(p.captionStyle).length <= DOCUMENT_LIMITS.maxCaptionStyleChars) captionStyle = p.captionStyle;
  else lost.push("the caption style");
  const version = typeof p.version === "number" && Number.isInteger(p.version) && p.version >= 0 && p.version <= DOCUMENT_LIMITS.maxVersion ? p.version : 0;
  const project: Project = { tokens, sequence, music: null, captionStyle, version };

  const overlays: Overlay[] = [];
  let badOverlays = 0;
  list(p.overlays).forEach((value, i) => {
    const o = parseOverlay(value, i);
    if (typeof o === "string" || overlays.length >= MAX_OVERLAYS || overlayProblems({ ...project, overlays: [...overlays, o] }, index).length) badOverlays++;
    else overlays.push(o);
  });
  if (overlays.length) project.overlays = overlays;
  if (badOverlays) lost.push(`B-roll (${badOverlays})`);

  const sfx: Sfx[] = [];
  let badSounds = 0;
  list(p.sfx).forEach((value, i) => {
    const s = parseSfx(value, i);
    if (typeof s === "string" || sfx.length >= MAX_SFX || sfxProblems({ ...project, sfx: [...sfx, s] }).length) badSounds++;
    else sfx.push(s);
  });
  if (sfx.length) project.sfx = sfx;
  if (badSounds) lost.push(`sound effects (${badSounds})`);

  let music = parseMusic(p.music);
  if (typeof music === "string") {
    const m = isRecord(p.music) ? p.music : {};
    music = parseMusic({ assetId: m.assetId, gainDb: m.gainDb, duck: m.duck });
    if (typeof music === "string") { music = null; lost.push("the music"); }
    else lost.push("the saved beat times of the music");
  }
  project.music = music;

  if (p.publish !== undefined) {
    let publish = parsePublish(p.publish);
    if (typeof publish === "string" && isRecord(p.publish)) {
      const { cover: _c, ...rest } = p.publish;
      publish = parsePublish(rest);
      if (typeof publish !== "string") lost.push("the cover");
    }
    if (typeof publish === "string") lost.push("the title and post text");
    else project.publish = publish;
  }

  if (p.brand !== undefined) {
    const brand: Record<string, unknown> = {};
    let bad = !isRecord(p.brand);
    for (const [k, v] of Object.entries(isRecord(p.brand) ? p.brand : {})) {
      if (typeof parseBrand({ [k]: v }) === "string") bad = true;
      else brand[k] = v;
    }
    const parsed = parseBrand(brand) as Brand;
    if (Object.keys(parsed).length) project.brand = parsed;
    if (bad) lost.push("part of the brand");
  }

  if (p.audio !== undefined) {
    if (isRecord(p.audio) && typeof p.audio.loudness === "boolean" && typeof p.audio.denoise === "boolean") project.audio = { loudness: p.audio.loudness, denoise: p.audio.denoise };
    else lost.push("the sound settings");
  }
  const excluded = [...new Set(list(p.excluded).filter(isId))].slice(-DOCUMENT_LIMITS.maxExcluded);
  if (excluded.length) project.excluded = excluded;

  const parsed = parseDocument(serializeDocument(project));
  return parsed.ok ? { project: parsed.project, lost } : null;
}
