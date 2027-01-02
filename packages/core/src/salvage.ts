// A saved project that cannot be read, because one value in it is not allowed, still holds all the rest. This takes out
// what is wrong and keeps everything else. It is never done unasked: the person is told what would be lost first, and
// the file as it was is set aside (the API).
import { BRAND_COLOR_KEYS, BRAND_LIMITS, parseBrand } from "./brand";
import { MAX_OVERLAYS, overlayProblems } from "./broll";
import {
  DOCUMENT_LIMITS, DOCUMENT_SCHEMA_VERSION, parseClip, parseDocument, parseMusic, parseOverlay, parsePublish, parseSavedClip, parseSfx, parseTimeline,
  parseToken, scrub, serializeDocument, unknownFields, upgradeDocument, parseTitles } from "./document";
import { PUBLISH_LIMITS } from "./publish";
import { MAX_SFX, sfxProblems } from "./sfx";
import { SAVED_LIMITS } from "./saved";
import { TITLE_LIMITS } from "./titles";
import { cutUnits } from "./text";
import type { Brand, Clip, Overlay, Project, Publish, SavedClip, Sfx, Token, Title } from "./types";
import { clipProblems } from "./validate";

export interface Salvage {
  project: Project;
  /** What had to go, in words for the person. Empty = nothing. */
  lost: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= DOCUMENT_LIMITS.maxIdChars;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
// Every setting a word or a line may carry. Typed, so that a new field cannot be left off and dropped by a repair.
const WORD_EXTRAS = Object.keys({
  conf: true, speaker: true, pin: true, break: true, captionHidden: true, hold: true, estimated: true, emphasis: true, joined: true, keep: true, look: true, inShift: true, outShift: true,
} satisfies Record<Exclude<keyof Token, "id" | "assetId" | "kind" | "start" | "end" | "text">, true>);
const CLIP_EXTRAS = Object.keys({
  label: true, tightened: true, cutAt: true, speed: true, fx: true, spanStart: true, spanEnd: true, reframe: true, wholePicture: true, reframeAt: true, followed: true,
} satisfies Record<Exclude<keyof Clip, "id" | "assetId" | "firstTokenId" | "lastTokenId" | "removed">, true>);
/** Settings made of separate choices: each choice is kept or left out on its own. */
const IN_PARTS = new Set(["fx", "reframeAt"]);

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

/** The post details, field by field: one value that is too long costs only what does not fit. */
function salvagePublish(raw: unknown, lost: string[]): Publish | undefined {
  if (!isRecord(raw)) { lost.push("the title and post text"); return undefined; }
  const text = (v: unknown, limit: number, name: string) => {
    if (typeof v !== "string") { if (v != null) lost.push(`the ${name}`); return ""; }
    if (v.length > limit) lost.push(`the end of the ${name}`);
    return cutUnits(v, limit);
  };
  const title = text(raw.title, PUBLISH_LIMITS.titleChars, "title");
  const caption = text(raw.caption, PUBLISH_LIMITS.postChars, "caption");
  let hashtags: string[] = [];
  if (Array.isArray(raw.hashtags)) {
    hashtags = raw.hashtags.filter((t): t is string => typeof t === "string" && t.length <= PUBLISH_LIMITS.hashtagChars).slice(0, PUBLISH_LIMITS.hashtags);
    if (hashtags.length < raw.hashtags.length) lost.push(many(raw.hashtags.length - hashtags.length, "hashtag"));
  } else if (raw.hashtags != null) lost.push("the hashtags");
  const base = { title, caption, hashtags };
  let cover: unknown;
  if (raw.cover !== undefined) {
    if (typeof parsePublish({ ...base, cover: raw.cover }) === "string") lost.push("the cover");
    else cover = raw.cover;
  }
  if (raw.coverTitle != null && typeof raw.coverTitle !== "boolean") lost.push("the cover title setting");
  const out = parsePublish({ ...base, ...(cover === undefined ? {} : { cover }), ...(raw.coverTitle === true ? { coverTitle: true } : {}) });
  return typeof out === "string" ? undefined : out;
}

/** The brand, value by value: one bad colour or a line too long does not take the rest with it. */
function salvageBrand(raw: unknown, lost: string[]): Brand | undefined {
  if (!isRecord(raw)) { lost.push("part of the brand"); return undefined; }
  let bad = false;
  const fits = (part: object) => typeof parseBrand(part) !== "string";
  const good: Record<string, unknown> = {};
  if (raw.colors !== undefined) {
    if (isRecord(raw.colors)) {
      const colors: Record<string, unknown> = {};
      for (const k of BRAND_COLOR_KEYS) {
        const v = raw.colors[k];
        if (v === undefined) continue;
        if (fits({ colors: { [k]: v } })) colors[k] = v;
        else bad = true;
      }
      good.colors = colors;
    } else bad = true;
  }
  for (const k of ["font", "logo"] as const) {
    if (raw[k] === undefined) continue;
    if (fits({ [k]: raw[k] })) good[k] = raw[k];
    else bad = true;
  }
  if (raw.endCard !== undefined) {
    if (isRecord(raw.endCard)) {
      const { lines, ms } = raw.endCard;
      const kept = (Array.isArray(lines) ? lines : []).filter((l): l is string => typeof l === "string").slice(0, BRAND_LIMITS.lines).map((l) => cutUnits(l, BRAND_LIMITS.lineChars));
      const time = typeof ms === "number" && Number.isFinite(ms) ? Math.min(BRAND_LIMITS.maxMs, Math.max(BRAND_LIMITS.minMs, Math.round(ms))) : BRAND_LIMITS.defaultMs;
      if (!Array.isArray(lines) || lines.length !== kept.length || kept.some((l, i) => l !== lines[i]) || time !== ms) bad = true;
      good.endCard = { lines: kept, ms: time };
    } else bad = true;
  }
  if (bad) lost.push("part of the brand");
  const out = parseBrand(good);
  return typeof out === "string" || !Object.keys(out).length ? undefined : out;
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
      const good: Record<string, unknown> = { id, assetId, kind, start, end, text };
      t = parseToken(good, i);
      if (typeof t !== "string") {
        plainWords++;
        for (const k of WORD_EXTRAS) if (value[k] !== undefined && typeof parseToken({ ...good, [k]: value[k] }, i) !== "string") good[k] = value[k];
        t = parseToken(good, i);
      }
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
  let badLines = 0, plainLines = 0, cutLines = 0, tightLines = 0;
  // Each video's words with their places, worked out once for all its lines.
  const videos = new Map([...byAsset].map(([assetId, mine]) => [assetId, {
    at: mine.map((t) => rawAt.get(t.id)!), // rising
    index: new Map(mine.map((t, i) => [t.id, i])),
  }]));
  const firstAtLeast = (list: readonly number[], n: number) => {
    let lo = 0, hi = list.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (list[m]! < n) lo = m + 1; else hi = m; }
    return lo;
  };
  // An entry that names nothing in the file stood for a cut that cannot now be made.
  const unnamed = (v: unknown) => v != null && (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !rawAt.has(x)));
  for (const value of p.sequence) {
    if (!isRecord(value) || !isId(value.id) || !isId(value.assetId) || clipIds.has(value.id) || sequence.length >= DOCUMENT_LIMITS.maxClips) { badLines++; continue; }
    const assetId = value.assetId;
    const mine = byAsset.get(assetId) ?? [];
    const from = typeof value.firstTokenId === "string" ? rawAt.get(value.firstTokenId) : undefined;
    const to = typeof value.lastTokenId === "string" ? rawAt.get(value.lastTokenId) : undefined;
    const video = videos.get(assetId);
    const first = from === undefined || !video ? 0 : firstAtLeast(video.at, from);
    const past = to === undefined || !video ? 0 : firstAtLeast(video.at, to + 1);
    if (from === undefined || to === undefined || past <= first) { badLines++; continue; }
    const inLine = (id: string) => { const i = video!.index.get(id); return i !== undefined && i >= first && i < past; };
    const gap = (id: string) => inLine(id) && mine[video!.index.get(id)!]!.kind === "gap";
    const only = (v: unknown, allowed: (id: string) => boolean) => [...new Set(list(v).filter((x): x is string => typeof x === "string" && allowed(x)))];
    const base = { id: value.id, assetId, firstTokenId: mine[first]!.id, lastTokenId: mine[past - 1]!.id, removed: only(value.removed, inLine) };
    const check = (candidate: object): Clip | null => {
      const clip = parseClip(candidate, 0);
      if (typeof clip === "string") return null;
      return clipProblems(mine, video!.index, clip).length ? null : clip;
    };
    const extras: Record<string, unknown> = {};
    for (const k of CLIP_EXTRAS) if (value[k] !== undefined) extras[k] = k === "tightened" ? only(value[k], gap) : value[k];
    let clip = check({ ...base, ...extras });
    if (!clip) {
      plainLines++;
      const good: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(extras)) {
        if (check({ ...base, ...good, [k]: v })) good[k] = v;
        else if (IN_PARTS.has(k) && isRecord(v)) {
          for (const [part, choice] of Object.entries(v)) {
            const parts = { ...(good[k] as object | undefined), [part]: choice };
            if (check({ ...base, ...good, [k]: parts })) good[k] = parts;
          }
        }
      }
      clip = check({ ...base, ...good });
    }
    if (!clip) { badLines++; continue; }
    clipIds.add(clip.id);
    sequence.push(clip);
    if (value.removed === null || value.removed === undefined || unnamed(value.removed)) cutLines++;
    if (unnamed(value.tightened)) tightLines++;
  }
  if (badLines) lost.push(many(badLines, "line"));
  if (plainLines) lost.push(`settings on ${many(plainLines, "line")}`);
  if (cutLines) lost.push(`cuts on ${many(cutLines, "line")}`);
  if (tightLines) lost.push(`shortened pauses on ${many(tightLines, "line")}`);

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
  else if (p.overlays != null && !Array.isArray(p.overlays)) lost.push("the B-roll");

  const sfx: Sfx[] = [];
  let badSounds = 0;
  list(p.sfx).forEach((value, i) => {
    const s = parseSfx(value, i);
    if (typeof s === "string" || sfx.length >= MAX_SFX || sfxProblems({ ...project, sfx: [...sfx, s] }).length) badSounds++;
    else sfx.push(s);
  });
  if (sfx.length) project.sfx = sfx;
  if (badSounds) lost.push(`sound effects (${badSounds})`);
  else if (p.sfx != null && !Array.isArray(p.sfx)) lost.push("the sound effects");

  let music = parseMusic(p.music);
  if (typeof music === "string") {
    const m = isRecord(p.music) ? p.music : {};
    music = parseMusic({ assetId: m.assetId, gainDb: m.gainDb, duck: m.duck });
    if (typeof music === "string") { music = null; lost.push("the music"); }
    else lost.push("the saved beat times of the music");
  }
  project.music = music;

  if (p.publish !== undefined) {
    const publish = salvagePublish(p.publish, lost);
    if (publish) project.publish = publish;
  }

  if (p.brand !== undefined) {
    const brand = salvageBrand(p.brand, lost);
    if (brand) project.brand = brand;
  }

  if (p.audio !== undefined) {
    if (isRecord(p.audio) && typeof p.audio.loudness === "boolean" && typeof p.audio.denoise === "boolean") project.audio = { loudness: p.audio.loudness, denoise: p.audio.denoise };
    else lost.push("the sound settings");
  }
  let badTitles = 0;
  const titles: Title[] = [];
  list(p.titles).forEach((value) => {
    const t = parseTitles([value], "titles");
    if (typeof t === "string" || titles.length >= TITLE_LIMITS.max) badTitles++;
    else titles.push(t[0]!);
  });
  if (titles.length) project.titles = titles;
  if (badTitles) lost.push(many(badTitles, "title"));
  else if (p.titles != null && !Array.isArray(p.titles)) lost.push("the titles");

  // Saved clips, one by one. A damaged one costs only itself; the whole video's waiting timeline likewise.
  if (p.saved !== undefined) {
    const raw = isRecord(p.saved) ? p.saved : {};
    const clips: SavedClip[] = [];
    let badClips = 0;
    list(raw.clips).forEach((value, i) => {
      const c = parseSavedClip(value, i);
      if (typeof c === "string" || clips.length >= SAVED_LIMITS.max || clips.some((x) => x.id === c.id)) badClips++;
      else clips.push(c);
    });
    const main = typeof raw.open === "string" && clips.some((c) => c.id === raw.open) ? parseTimeline(raw.main, "saved.main") : null;
    if (badClips) lost.push(many(badClips, "saved clip"));
    else if (!isRecord(p.saved) || !Array.isArray(raw.clips)) lost.push("the saved clips");
    if (typeof main === "string") lost.push("the whole video's timeline");
    const open = main && typeof main !== "string" ? { open: raw.open as string, main } : {};
    // An open clip's entry is empty on purpose; one that is no longer open and holds nothing is gone.
    const kept = clips.filter((c) => c.sequence.length || ("open" in open && c.id === open.open));
    if (kept.length || "open" in open) project.saved = { clips: kept, ...open };
  }

  const named = [...new Set(list(p.excluded).filter(isId))];
  const excluded = named.slice(-DOCUMENT_LIMITS.maxExcluded);
  if (excluded.length) project.excluded = excluded;
  if (p.excluded != null && (!Array.isArray(p.excluded) || !p.excluded.every(isId) || named.length > excluded.length)) lost.push("part of the list of videos left out of the script");

  const parsed = parseDocument(serializeDocument(project));
  return parsed.ok ? { project: parsed.project, lost } : null;
}
