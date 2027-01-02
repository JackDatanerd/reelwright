import { cleanString } from "./text";
import { MAX_OVERLAYS } from "./broll";
import { TRIGGER_LIMIT } from "./fx";
import { LABEL_MAX, cleanLabel } from "./sections";
import { MUSIC_BOUNDS } from "./music";
import { OTHER_RATIOS, RATIOS, isRatio } from "./ratio";
import { BUILTIN_SFX, LICENCE_MAX, MAX_SFX, cleanLicence, isBuiltinSfx } from "./sfx";
import { parseBrand, isDamagedLogo } from "./brand";
import { SAVED_LIMITS, fitSaved, isSavedId, savedAssetIds } from "./saved";
import { PUBLISH_LIMITS, parseHashtags } from "./publish";
import { TITLE_LIMITS } from "./titles";
import { normalizeWordLook } from "./word-look";
import { CAPTION_SHIFT_MAX_MS } from "./captions";
import { speedProblem, type SpeedKey } from "./speed";
import { copyKey, keysProblem, type ReframeKey } from "./reframe";
import { validateProject } from "./validate";
import { TEMPO_CHOICES, type TempoChoice } from "./beats";
import { MAX_SPEAKER_CHARS, MAX_WORD_CHARS } from "./tokens";
import type { SavedClip, SavedClips, Timeline, AudioSettings, Brand, BrandColors, BrandEndCard, Clip, ClipFx, MusicSettings, Project, Publish, PublishCover, Token, Overlay, Sfx, Title, WordLook } from "./types";

// The saved form of a project (Session 5). One JSON object per project, written by the owner's
// browser through the API with an optimistic version check, so it must be parsed as UNTRUSTED input:
// every field is checked and rebuilt from a whitelist (unknown fields are dropped, not stored).
//
// The wire/stored shape is { schemaVersion, project }. `project.version` is the autosave version.
// Bump DOCUMENT_SCHEMA_VERSION when a saved document's shape changes and add the step to DOCUMENT_UPGRADES. A rule that
// gets stricter needs a step too (one that puts old documents right, here or in `settle`), or projects saved before it can
// no longer be read.
// A limit or a range that gets WIDER needs a new version too (with a step that changes nothing). Code still on the old limit
// would otherwise call the file unreadable, not newer, and offer a repair that strips what it does not allow.

export const DOCUMENT_SCHEMA_VERSION = 1;

export const DOCUMENT_LIMITS = {
  maxTokens: 60_000, // words and pauses; the size cap below is reached first
  maxClips: 500,
  maxRemoved: 60_000,
  maxIdChars: 100,
  maxWordChars: MAX_WORD_CHARS,
  maxTimeMs: 24 * 60 * 60 * 1000,
  maxVersion: 2_000_000_000,
  /** Length of the caption style as JSON, in characters. */
  maxCaptionStyleChars: 10_000,
  /**
   * Serialized size cap in UTF-8 bytes: about 2 hours of speech. The API refuses a larger request body, and the database
   * CHECK is twice this, because jsonb's text form adds a space after every colon and comma.
   */
  maxBytes: 8_000_000,
  /** Videos whose script the person removed. */
  maxExcluded: 200,
  /** Nothing in a real document nests deeper than about 8. */
  maxDepth: 32,
} as const;

export interface ProjectDocument {
  schemaVersion: typeof DOCUMENT_SCHEMA_VERSION;
  project: Project;
}

export type ParseResult = { ok: true; project: Project } | { ok: false; reason: string };

export const serializeDocument = (project: Project): ProjectDocument => ({ schemaVersion: DOCUMENT_SCHEMA_VERSION, project });

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= DOCUMENT_LIMITS.maxIdChars;
const isMs = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= DOCUMENT_LIMITS.maxTimeMs;

export function parseToken(raw: unknown, i: number): Token | string {
  if (!isRecord(raw)) return `tokens[${i}] is not an object`;
  const { id, assetId, kind, start, end } = raw;
  if (!isId(id)) return `tokens[${i}].id is invalid`;
  if (!isId(assetId)) return `tokens[${i}].assetId is invalid`;
  if (kind !== "word" && kind !== "gap") return `tokens[${i}].kind is invalid`;
  if (!isMs(start) || !isMs(end)) return `tokens[${i}] has an invalid time`;
  const t: Token = { id, assetId, kind, start, end };
  if (kind === "word") {
    if (typeof raw.text !== "string" || raw.text === "" || [...raw.text].length > DOCUMENT_LIMITS.maxWordChars) return `tokens[${i}].text is invalid`;
    t.text = raw.text;
    if (raw.conf !== undefined) {
      if (typeof raw.conf !== "number" || !(raw.conf >= 0 && raw.conf <= 1)) return `tokens[${i}].conf is invalid`;
      t.conf = raw.conf;
    }
  }
  if (kind === "word" && raw.speaker !== undefined) {
    if (typeof raw.speaker !== "string" || raw.speaker === "" || raw.speaker.length > MAX_SPEAKER_CHARS) return `tokens[${i}].speaker is invalid`;
    t.speaker = raw.speaker;
  }
  if (raw.pin !== undefined) {
    if (typeof raw.pin !== "string" || raw.pin === "" || raw.pin.length > 200) return `tokens[${i}].pin is invalid`;
    t.pin = raw.pin;
  }
  if (raw.break !== undefined) {
    if (raw.break !== "force" && raw.break !== "forbid") return `tokens[${i}].break is invalid`;
    t.break = raw.break;
  }
  if (kind === "word" && raw.keep !== undefined) {
    if (raw.keep !== "person" && raw.keep !== "language") return `tokens[${i}].keep is invalid`;
    t.keep = raw.keep;
  }
  for (const flag of ["captionHidden", "hold", "estimated", "emphasis", "joined"] as const) {
    const v = raw[flag];
    if (v === undefined) continue;
    if (typeof v !== "boolean") return `tokens[${i}].${flag} is invalid`;
    if (v) t[flag] = true;
  }
  if (kind === "word" && raw.look !== undefined) {
    if (!isRecord(raw.look)) return `tokens[${i}].look is invalid`;
    const own = normalizeWordLook(raw.look);
    if (own) t.look = own;
  }
  for (const key of ["inShift", "outShift"] as const) {
    const v = raw[key];
    if (kind !== "word" || v === undefined) continue;
    if (typeof v !== "number" || !Number.isInteger(v) || Math.abs(v) > CAPTION_SHIFT_MAX_MS) return `tokens[${i}].${key} is invalid`;
    if (v !== 0) t[key] = v;
  }
  return t;
}

export function parseClip(raw: unknown, i: number): Clip | string {
  if (!isRecord(raw)) return `sequence[${i}] is not an object`;
  const { id, assetId, firstTokenId, lastTokenId, removed } = raw;
  if (!isId(id) || !isId(assetId) || !isId(firstTokenId) || !isId(lastTokenId)) return `sequence[${i}] has an invalid id`;
  if (!Array.isArray(removed) || removed.length > DOCUMENT_LIMITS.maxRemoved || !removed.every(isId)) return `sequence[${i}].removed is invalid`;
  const clip: Clip = { id, assetId, firstTokenId, lastTokenId, removed: [...(removed as string[])] };
  const { label } = raw;
  if (label !== undefined) {
    if (typeof label !== "string" || label.length > LABEL_MAX) return `sequence[${i}].label is invalid`;
    const clean = cleanLabel(label);
    if (clean) clip.label = clean;
  }
  const { tightened } = raw;
  if (tightened !== undefined) {
    if (!Array.isArray(tightened) || tightened.length > DOCUMENT_LIMITS.maxRemoved || !tightened.every(isId)) return `sequence[${i}].tightened is invalid`;
    if (tightened.length) clip.tightened = [...(tightened as string[])];
  }
  if (raw.speed !== undefined) {
    const bad = speedProblem(raw.speed);
    if (bad !== null) return `sequence[${i}] has ${bad}`;
    clip.speed = (raw.speed as SpeedKey[]).map(({ t, pct }) => ({ t, pct }));
  }
  if (raw.fx !== undefined) {
    const x = raw.fx;
    const when = (v: unknown): v is "beat" | "hit" | undefined => v === undefined || v === "beat" || v === "hit";
    const flag = (v: unknown) => v === undefined || typeof v === "boolean";
    if (!isRecord(x) || !flag(x.punch) || !when(x.punchOn) || !flag(x.whip) || !when(x.shake) || !when(x.flash)) return `sequence[${i}].fx is invalid`;
    const fx = { ...(x.punch ? { punch: true } : {}), ...(x.punchOn && !x.punch ? { punchOn: x.punchOn as "beat" | "hit" } : {}), ...(x.whip ? { whip: true } : {}), ...(x.shake ? { shake: x.shake as "beat" | "hit" } : {}), ...(x.flash ? { flash: x.flash as "beat" | "hit" } : {}) };
    if (Object.keys(fx).length) clip.fx = fx;
  }
  if (raw.cutAt !== undefined) {
    if (!isRecord(raw.cutAt)) return `sequence[${i}].cutAt is invalid`;
    const entries = Object.entries(raw.cutAt);
    if (entries.length > DOCUMENT_LIMITS.maxRemoved || !entries.every(([k, v]) => isId(k) && isMs(v))) return `sequence[${i}].cutAt is invalid`;
    if (entries.length) clip.cutAt = Object.fromEntries(entries) as Record<string, number>;
  }
  for (const key of ["spanStart", "spanEnd"] as const) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) return `sequence[${i}].${key} is invalid`;
    clip[key] = v;
  }
  if (raw.reframe !== undefined) {
    if (!isRecord(raw.reframe)) return `sequence[${i}].reframe is invalid`;
    const bad = keysProblem(raw.reframe.keys);
    if (bad !== null) return `sequence[${i}].reframe has ${bad}`;
    clip.reframe = { keys: (raw.reframe.keys as ReframeKey[]).map(copyKey) };
  }
  if (raw.wholePicture !== undefined) {
    if (raw.wholePicture !== true) return `sequence[${i}].wholePicture is invalid`;
    if (!clip.reframe) clip.wholePicture = true;
  }
  if (raw.followed !== undefined) {
    if (!Array.isArray(raw.followed) || !raw.followed.every(isRatio)) return `sequence[${i}].followed is invalid`;
    const followed = RATIOS.filter((r) => (raw.followed as unknown[]).includes(r));
    if (followed.length) clip.followed = followed;
  }
  if (raw.reframeAt !== undefined) {
    if (!isRecord(raw.reframeAt)) return `sequence[${i}].reframeAt is invalid`;
    for (const ratio of OTHER_RATIOS) {
      const f = raw.reframeAt[ratio];
      if (f === undefined) continue;
      if (f === "fit") { clip.reframeAt = { ...clip.reframeAt, [ratio]: "fit" }; continue; }
      if (!isRecord(f)) return `sequence[${i}].reframeAt is invalid`;
      const bad = keysProblem(f.keys);
      if (bad !== null) return `sequence[${i}].reframeAt has ${bad}`;
      clip.reframeAt = { ...clip.reframeAt, [ratio]: { keys: (f.keys as ReframeKey[]).map(copyKey) } };
    }
  }
  return clip;
}

export function parseOverlay(raw: unknown, i: number): Overlay | string {
  if (!isRecord(raw)) return `overlays[${i}] is not an object`;
  const { id, clipId, firstTokenId, lastTokenId, assetId, srcStartMs, fit, fromStart, toEnd, pauses } = raw;
  if (!isId(id) || !isId(clipId) || !isId(firstTokenId) || !isId(lastTokenId) || !isId(assetId)) return `overlays[${i}] has an invalid id`;
  const flag = (v: unknown) => v === undefined || typeof v === "boolean";
  if (!isMs(srcStartMs) || !flag(fit) || !flag(fromStart) || !flag(toEnd) || !(pauses === undefined || pauses === "in" || pauses === "out" || pauses === "both")) return `overlays[${i}] is invalid`;
  return { id, clipId, firstTokenId, lastTokenId, assetId, srcStartMs, ...(fromStart ? { fromStart: true as const } : {}), ...(toEnd ? { toEnd: true as const } : {}), ...(pauses ? { pauses: pauses as "in" | "out" | "both" } : {}), ...(fit ? { fit: true as const } : {}) };
}

/** Session 23. Ranges are checked by validateProject; here the shape, so that nothing unknown is stored. */
export function parseSfx(raw: unknown, i: number): Sfx | string {
  if (!isRecord(raw)) return `sfx[${i}] is not an object`;
  const { id, builtin, assetId, licence, hitMs, gainDb, anchor } = raw;
  if (!isId(id) || !isMs(hitMs) || typeof gainDb !== "number" || !isRecord(anchor)) return `sfx[${i}] is invalid`;
  let at: Sfx["anchor"];
  if (anchor.on === "start") at = { on: "start" };
  else if (anchor.on === "beat" && isMs(anchor.atMs)) at = { on: "beat", atMs: anchor.atMs };
  else if (anchor.on === "cut" && isId(anchor.clipId) && isId(anchor.wordId)) at = { on: "cut", clipId: anchor.clipId, wordId: anchor.wordId };
  else return `sfx[${i}].anchor is invalid`;
  if (builtin !== undefined && assetId === undefined && isBuiltinSfx(builtin)) return { id, builtin, hitMs, anchor: at, gainDb };
  if (builtin !== undefined || !isId(assetId)) return `sfx[${i}] has no valid sound`;
  if (typeof licence !== "string" || licence.length > 2 * LICENCE_MAX || !cleanLicence(licence)) return `sfx[${i}].licence is invalid`;
  return { id, assetId, licence: cleanLicence(licence), hitMs, anchor: at, gainDb };
}

/** Session 26. */
export function parsePublish(raw: unknown): Publish | string {
  if (!isRecord(raw)) return "publish is invalid";
  const { title, caption, hashtags, cover, coverTitle } = raw;
  if (typeof title !== "string" || title.length > PUBLISH_LIMITS.titleChars) return "publish.title is invalid";
  if (typeof caption !== "string" || caption.length > PUBLISH_LIMITS.postChars) return "publish.caption is invalid";
  if (!Array.isArray(hashtags) || hashtags.length > PUBLISH_LIMITS.hashtags || !hashtags.every((t) => typeof t === "string" && t.length <= PUBLISH_LIMITS.hashtagChars)) return "publish.hashtags is invalid";
  const out: Publish = { title, caption, hashtags: parseHashtags((hashtags as string[]).join(" ")) };
  if (cover !== undefined) {
    if (!isRecord(cover) || !isId(cover.clipId) || !isId(cover.assetId) || !isMs(cover.srcMs)) return "publish.cover is invalid";
    if (cover.card !== undefined && typeof cover.card !== "boolean") return "publish.cover is invalid";
    out.cover = { clipId: cover.clipId, assetId: cover.assetId, srcMs: cover.srcMs, ...(cover.card ? { card: true as const } : {}) };
  }
  if (coverTitle !== undefined) {
    if (typeof coverTitle !== "boolean") return "publish.coverTitle is invalid";
    if (coverTitle) out.coverTitle = true;
  }
  return out;
}

/** Session 13. Absent or null means no music. */
export function parseMusic(raw: unknown): MusicSettings | null | string {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) return "music is invalid";
  const { assetId, gainDb, duck } = raw;
  if (!isId(assetId)) return "music.assetId is invalid";
  const inRange = (v: unknown, [lo, hi]: readonly [number, number]): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
  if (!inRange(gainDb, MUSIC_BOUNDS.gainDb)) return "music.gainDb is invalid";
  if (!isRecord(duck) || typeof duck.on !== "boolean" || !inRange(duck.amountDb, MUSIC_BOUNDS.duckAmountDb)) return "music.duck is invalid";
  const out: MusicSettings = { assetId, gainDb, duck: { on: duck.on, amountDb: duck.amountDb } };
  if (raw.triggers !== undefined) {
    const t = raw.triggers;
    const times = (v: unknown): v is number[] => Array.isArray(v) && v.length <= TRIGGER_LIMIT && v.every((x, i) => isMs(x) && (i === 0 || x > (v[i - 1] as number)));
    if (!isRecord(t) || !times(t.beats) || !times(t.hits)) return "music.triggers is invalid";
    out.triggers = { beats: [...t.beats], hits: [...t.hits] };
  }
  if (raw.tempo !== undefined) {
    if (!(TEMPO_CHOICES as readonly unknown[]).includes(raw.tempo)) return "music.tempo is invalid";
    out.tempo = raw.tempo as TempoChoice;
  }
  if (raw.startMs !== undefined) {
    if (!inRange(raw.startMs, MUSIC_BOUNDS.startMs)) return "music.startMs is invalid";
    if (raw.startMs > 0) out.startMs = raw.startMs;
  }
  if (raw.loop !== undefined) {
    if (raw.loop !== true) return "music.loop is invalid";
    out.loop = true;
  }
  if (raw.bar !== undefined) {
    if (raw.bar !== 1 && raw.bar !== 2 && raw.bar !== 3) return "music.bar is invalid";
    out.bar = raw.bar;
  }
  return out;
}

/** UTF-8 bytes of the project as it is saved. */
export const documentBytes = (project: Project): number => new TextEncoder().encode(JSON.stringify(serializeDocument(project))).length;

/** One step per old schema version: takes a document of that version and returns it in the next one's shape. */
export type DocumentUpgrades = Readonly<Record<number, (doc: Record<string, unknown>) => Record<string, unknown>>>;
export const DOCUMENT_UPGRADES: DocumentUpgrades = {};

/**
 * Put right what an earlier version of a rule let through, in a document of the current shape.
 * A logo whose image is damaged was once saved: it cannot be drawn, and it must not keep the whole project shut.
 */
function settle(doc: unknown): unknown {
  if (!isRecord(doc) || !isRecord(doc.project) || !isRecord(doc.project.brand)) return doc;
  const { logo, ...brand } = doc.project.brand;
  if (!isDamagedLogo(logo)) return doc;
  return { ...doc, project: { ...doc.project, brand } };
}

/** An older document brought up to date. Anything else, or a version with no step, comes back as it was. */
export function upgradeDocument(input: unknown, upgrades: DocumentUpgrades = DOCUMENT_UPGRADES, target: number = DOCUMENT_SCHEMA_VERSION): unknown {
  let doc = input;
  while (isRecord(doc) && typeof doc.schemaVersion === "number" && doc.schemaVersion < target) {
    const version = doc.schemaVersion;
    const step = upgrades[version];
    if (!step) break;
    try { doc = { ...step(doc), schemaVersion: version + 1 }; } catch { return input; }
  }
  return settle(doc);
}

const TOO_DEEP = Symbol("too deep");

/** A copy with every string made storable. Stops at maxDepth, so hostile nesting cannot overflow the stack. */
export function scrub(v: unknown, depth: number): unknown {
  if (typeof v === "string") return cleanString(v);
  if (typeof v !== "object" || v === null) return v;
  if (depth >= DOCUMENT_LIMITS.maxDepth) throw TOO_DEEP;
  if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [cleanString(k), scrub(x, depth + 1)]));
}

// A field added to one of these types must be added to its list here, or the build fails.
type Keys<T> = Record<keyof Required<T>, true>;
type Part<K extends keyof Project> = NonNullable<Project[K]>;
const PROJECT_KEYS: Keys<Project> = { tokens: true, sequence: true, music: true, captionStyle: true, version: true, audio: true, overlays: true, sfx: true, publish: true, brand: true, excluded: true, saved: true, titles: true };
const TOKEN_KEYS: Keys<Token> = { id: true, assetId: true, kind: true, start: true, end: true, text: true, conf: true, emphasis: true, break: true, joined: true, pin: true, captionHidden: true, estimated: true, hold: true, keep: true, speaker: true, look: true, inShift: true, outShift: true };
// Fields that no longer mean anything. A page still sending one is old, not new: drop it without a word.
const RETIRED_TOKEN_KEYS = { timingFlag: true };
const CLIP_KEYS: Keys<Clip> = { id: true, assetId: true, firstTokenId: true, lastTokenId: true, removed: true, tightened: true, spanStart: true, spanEnd: true, cutAt: true, label: true, reframe: true, wholePicture: true, reframeAt: true, followed: true, speed: true, fx: true };
const FX_KEYS: Keys<ClipFx> = { punch: true, punchOn: true, whip: true, shake: true, flash: true };
const SPEED_KEYS: Keys<SpeedKey> = { t: true, pct: true };
const REFRAME_KEYS: Keys<NonNullable<Clip["reframe"]>> = { keys: true };
const REFRAME_KEY_KEYS: Keys<ReframeKey> = { t: true, x: true, y: true, z: true };
const MUSIC_KEYS: Keys<MusicSettings> = { assetId: true, gainDb: true, duck: true, triggers: true, tempo: true, startMs: true, loop: true, bar: true };
const DUCK_KEYS: Keys<MusicSettings["duck"]> = { on: true, amountDb: true };
const TRIGGER_KEYS: Keys<NonNullable<MusicSettings["triggers"]>> = { beats: true, hits: true };
const AUDIO_KEYS: Keys<Part<"audio">> = { loudness: true, denoise: true };
const OVERLAY_KEYS: Keys<Overlay> = { id: true, clipId: true, firstTokenId: true, lastTokenId: true, assetId: true, srcStartMs: true, fromStart: true, toEnd: true, pauses: true, fit: true };
const SFX_KEYS: Keys<Sfx> = { id: true, builtin: true, assetId: true, licence: true, hitMs: true, anchor: true, gainDb: true };
// Every field of every kind of anchor.
type EachKey<T> = T extends unknown ? keyof T : never;
const ANCHOR_KEYS: Record<EachKey<Sfx["anchor"]>, true> = { on: true, clipId: true, wordId: true, atMs: true };
const PUBLISH_KEYS: Keys<Publish> = { title: true, caption: true, hashtags: true, cover: true, coverTitle: true };
const COVER_KEYS: Keys<PublishCover> = { clipId: true, assetId: true, srcMs: true, card: true };
const SAVED_KEYS: Keys<SavedClips> = { clips: true, open: true, main: true };
const TIMELINE_KEYS: Keys<Timeline> = { sequence: true, overlays: true, sfx: true, publish: true, titles: true };
const TITLE_KEYS: Keys<Title> = { id: true, text: true, start: true, duration: true, style: true };
const LOOK_KEYS: Keys<WordLook> = { color: true, bg: true, scale: true, bold: true, italic: true, underline: true };
const SAVED_CLIP_KEYS: Keys<SavedClip> = { ...TIMELINE_KEYS, id: true, name: true };
const BRAND_KEYS: Keys<Brand> = { colors: true, font: true, logo: true, endCard: true };
const COLOR_KEYS: Keys<BrandColors> = { text: true, accent: true, outline: true, panel: true };
const END_CARD_KEYS: Keys<BrandEndCard> = { lines: true, ms: true };

/**
 * Names of fields and choices in a document that this code does not know, and so would drop or refuse. That happens
 * when the document comes from a newer version of the app, and it must not be written back without them.
 * The caption style is stored as it is, so nothing inside it can be lost.
 */
export function unknownFields(raw: unknown): string[] {
  const input = upgradeDocument(raw);
  const out = new Set<string>();
  const add = (name: string) => { if (out.size < 20) out.add(name.slice(0, 80)); };
  const look = (v: unknown, known: object, prefix: string): Record<string, unknown> => {
    if (!isRecord(v)) return {};
    for (const k of Object.keys(v)) if (!Object.hasOwn(known, k)) add(prefix + k.slice(0, 40));
    return v;
  };
  const each = (v: unknown, f: (x: unknown) => void) => { if (Array.isArray(v)) v.forEach(f); };
  /** A word for a choice that is not on the list. Anything that is not a string is simply invalid, not newer. */
  const choice = (v: unknown, known: readonly string[], name: string) => { if (typeof v === "string" && !known.includes(v)) add(`${name}=${v.slice(0, 40)}`); };
  const keyList = (v: unknown, prefix: string) => {
    if (!isRecord(v)) return;
    each(look(v, REFRAME_KEYS, prefix).keys, (k) => look(k, REFRAME_KEY_KEYS, `${prefix}keys.`));
  };

  if (!isRecord(input)) return [];
  if (typeof input.schemaVersion === "number" && input.schemaVersion > DOCUMENT_SCHEMA_VERSION) add("schemaVersion");
  look(input, { schemaVersion: true, project: true }, "document.");
  if (!isRecord(input.project)) return [...out];
  const p = look(input.project, PROJECT_KEYS, "");
  each(p.tokens, (raw) => {
    const t = look(raw, { ...TOKEN_KEYS, ...RETIRED_TOKEN_KEYS }, "tokens.");
    choice(t.kind, ["word", "gap"], "tokens.kind");
    look(t.look, LOOK_KEYS, "tokens.look.");
    choice(t.break, ["force", "forbid"], "tokens.break");
  });
  const music = look(p.music, MUSIC_KEYS, "music.");
  look(music.duck, DUCK_KEYS, "music.duck.");
  look(music.triggers, TRIGGER_KEYS, "music.triggers.");
  choice(music.tempo, TEMPO_CHOICES, "music.tempo");
  look(p.audio, AUDIO_KEYS, "audio.");
  const timeline = (t: Record<string, unknown>) => {
    each(t.sequence, (raw) => {
      const c = look(raw, CLIP_KEYS, "sequence.");
      const fx = look(c.fx, FX_KEYS, "sequence.fx.");
      // A word where there is only "on" or "off" today, or a named framing, is a choice this code does not have yet.
      choice(fx.punch, [], "sequence.fx.punch");
      choice(fx.punchOn, ["beat", "hit"], "sequence.fx.punchOn");
      choice(fx.whip, [], "sequence.fx.whip");
      choice(c.reframe, [], "sequence.reframe");
      choice(fx.shake, ["beat", "hit"], "sequence.fx.shake");
      choice(fx.flash, ["beat", "hit"], "sequence.fx.flash");
      each(c.speed, (k) => look(k, SPEED_KEYS, "sequence.speed."));
      each(c.followed, (r) => choice(r, RATIOS, "sequence.followed"));
      keyList(c.reframe, "sequence.reframe.");
      if (isRecord(c.reframeAt)) for (const framing of Object.values(look(c.reframeAt, Object.fromEntries(OTHER_RATIOS.map((r) => [r, true])), "sequence.reframeAt."))) {
        choice(framing, ["fit"], "sequence.reframeAt");
        keyList(framing, "sequence.reframeAt.");
      }
    });
    each(t.overlays, (raw) => {
      const o = look(raw, OVERLAY_KEYS, "overlays.");
      choice(o.fit, [], "overlays.fit");
    });
    each(t.sfx, (raw) => {
      const x = look(raw, SFX_KEYS, "sfx.");
      choice(x.builtin, BUILTIN_SFX, "sfx.builtin");
      choice(look(x.anchor, ANCHOR_KEYS, "sfx.anchor.").on, ["cut", "beat", "start"], "sfx.anchor.on");
    });
    look(look(t.publish, PUBLISH_KEYS, "publish.").cover, COVER_KEYS, "publish.cover.");
    each(t.titles, (raw) => look(raw, TITLE_KEYS, "titles."));
  };
  timeline(p);
  const saved = look(p.saved, SAVED_KEYS, "saved.");
  each(saved.clips, (raw) => timeline(look(raw, SAVED_CLIP_KEYS, "saved.clips.")));
  timeline(look(saved.main, TIMELINE_KEYS, "saved.main."));
  const brand = look(p.brand, BRAND_KEYS, "brand.");
  look(brand.colors, COLOR_KEYS, "brand.colors.");
  look(brand.endCard, END_CARD_KEYS, "brand.endCard.");
  return [...out];
}

/** One stored timeline, checked field by field. Whether it fits the words is fitTimeline's business, not an error. */
export function parseTimeline(raw: unknown, name: string): Timeline | string {
  if (!isRecord(raw)) return `${name} is not an object`;
  if (!Array.isArray(raw.sequence) || raw.sequence.length > DOCUMENT_LIMITS.maxClips) return `${name}.sequence is invalid`;
  const sequence: Clip[] = [];
  for (let i = 0; i < raw.sequence.length; i++) {
    const c = parseClip(raw.sequence[i], i);
    if (typeof c === "string") return `${name}.${c}`;
    sequence.push(c);
  }
  const out: Timeline = { sequence };
  if (raw.overlays !== undefined) {
    if (!Array.isArray(raw.overlays) || raw.overlays.length > MAX_OVERLAYS) return `${name}.overlays are invalid`;
    const overlays: Overlay[] = [];
    for (let i = 0; i < raw.overlays.length; i++) {
      const o = parseOverlay(raw.overlays[i], i);
      if (typeof o === "string") return `${name}.${o}`;
      overlays.push(o);
    }
    if (overlays.length) out.overlays = overlays;
  }
  if (raw.sfx !== undefined) {
    if (!Array.isArray(raw.sfx) || raw.sfx.length > MAX_SFX) return `${name}.sfx are invalid`;
    const sfx: Sfx[] = [];
    for (let i = 0; i < raw.sfx.length; i++) {
      const x = parseSfx(raw.sfx[i], i);
      if (typeof x === "string") return `${name}.${x}`;
      sfx.push(x);
    }
    if (sfx.length) out.sfx = sfx;
  }
  if (raw.publish !== undefined) {
    const publish = parsePublish(raw.publish);
    if (typeof publish === "string") return `${name}.${publish}`;
    out.publish = publish;
  }
  if (raw.titles !== undefined) {
    const titles = parseTitles(raw.titles, `${name}.titles`);
    if (typeof titles === "string") return titles;
    if (titles.length) out.titles = titles;
  }
  return out;
}

export function parseTitles(raw: unknown, name: string): Title[] | string {
  if (!Array.isArray(raw) || raw.length > TITLE_LIMITS.max) return `${name} are invalid or too many`;
  const out: Title[] = [];
  for (let i = 0; i < raw.length; i++) {
    const t: unknown = raw[i];
    if (!isRecord(t) || !isId(t.id) || typeof t.text !== "string" || [...t.text].length > TITLE_LIMITS.maxText || !isMs(t.start) || !isMs(t.duration) || t.duration < TITLE_LIMITS.minMs || !isRecord(t.style)) return `${name}[${i}] is invalid`;
    const style = JSON.stringify(t.style);
    if (style.length > TITLE_LIMITS.maxStyleChars) return `${name}[${i}].style is too large`;
    out.push({ id: t.id, text: t.text, start: t.start, duration: t.duration, style: JSON.parse(style) as Record<string, unknown> });
  }
  return out;
}

export function parseSavedClip(raw: unknown, i: number): SavedClip | string {
  const name = `saved.clips[${i}]`;
  if (!isRecord(raw) || !isSavedId(raw.id) || typeof raw.name !== "string" || raw.name.length > SAVED_LIMITS.maxName) return `${name} is invalid`;
  const t = parseTimeline(raw, name);
  return typeof t === "string" ? t : { id: raw.id, name: raw.name, ...t };
}

function parseSaved(raw: unknown): SavedClips | string {
  if (!isRecord(raw) || !Array.isArray(raw.clips) || raw.clips.length > SAVED_LIMITS.max) return "saved is invalid";
  const clips: SavedClip[] = [];
  for (let i = 0; i < raw.clips.length; i++) {
    const c = parseSavedClip(raw.clips[i], i);
    if (typeof c === "string") return c;
    if (clips.some((x) => x.id === c.id)) return "saved.clips repeat an id";
    clips.push(c);
  }
  if (raw.open === undefined) return raw.main === undefined ? { clips } : "saved.main without an open clip";
  if (!clips.some((c) => c.id === raw.open)) return "saved.open names no clip";
  const main = parseTimeline(raw.main, "saved.main");
  return typeof main === "string" ? main : { clips, open: raw.open as string, main };
}

/** Why this project cannot be saved, or null. The very check the server runs. */
export function saveProblem(project: Project): string | null {
  const r = parseDocument(serializeDocument(project));
  return r.ok ? null : r.reason;
}

/**
 * Check and rebuild a saved document from untrusted JSON. Never throws. `maxBytes` is for opening a copy of unsaved
 * edits that outgrew a project, so that it can be cut down; what is saved is always held to the limit.
 */
export function parseDocument(raw: unknown, maxBytes: number = DOCUMENT_LIMITS.maxBytes): ParseResult {
  const bad = (reason: string): ParseResult => ({ ok: false, reason });
  let input: unknown;
  try { input = scrub(raw, 0); } catch { return bad("document is nested too deeply"); }
  input = upgradeDocument(input);
  if (!isRecord(input)) return bad("document is not an object");
  if (input.schemaVersion !== DOCUMENT_SCHEMA_VERSION) return bad("unsupported_schema");
  const p = input.project;
  if (!isRecord(p)) return bad("project is missing");
  if (typeof p.version !== "number" || !Number.isInteger(p.version) || p.version < 0 || p.version > DOCUMENT_LIMITS.maxVersion) return bad("version is invalid");
  if (!Array.isArray(p.tokens) || p.tokens.length > DOCUMENT_LIMITS.maxTokens) return bad("tokens are invalid or too many");
  if (!Array.isArray(p.sequence) || p.sequence.length > DOCUMENT_LIMITS.maxClips) return bad("sequence is invalid or too long");
  if (!isRecord(p.captionStyle) || JSON.stringify(p.captionStyle).length > DOCUMENT_LIMITS.maxCaptionStyleChars) return bad("captionStyle is invalid");

  const tokens: Token[] = [];
  for (let i = 0; i < p.tokens.length; i++) {
    const t = parseToken(p.tokens[i], i);
    if (typeof t === "string") return bad(t);
    tokens.push(t);
  }
  const sequence: Clip[] = [];
  for (let i = 0; i < p.sequence.length; i++) {
    const c = parseClip(p.sequence[i], i);
    if (typeof c === "string") return bad(c);
    sequence.push(c);
  }
  const overlays: Overlay[] = [];
  if (p.overlays !== undefined) {
    if (!Array.isArray(p.overlays) || p.overlays.length > MAX_OVERLAYS) return bad("overlays are invalid or too many");
    for (let i = 0; i < p.overlays.length; i++) {
      const o = parseOverlay(p.overlays[i], i);
      if (typeof o === "string") return bad(o);
      overlays.push(o);
    }
  }
  const sfx: Sfx[] = [];
  if (p.sfx !== undefined) {
    if (!Array.isArray(p.sfx) || p.sfx.length > MAX_SFX) return bad("sfx are invalid or too many");
    for (let i = 0; i < p.sfx.length; i++) {
      const x = parseSfx(p.sfx[i], i);
      if (typeof x === "string") return bad(x);
      sfx.push(x);
    }
  }
  const music = parseMusic(p.music);
  if (typeof music === "string") return bad(music);
  const project: Project = { tokens, sequence, music, captionStyle: JSON.parse(JSON.stringify(p.captionStyle)) as Record<string, unknown>, version: p.version };
  if (overlays.length) project.overlays = overlays;
  if (sfx.length) project.sfx = sfx;
  if (p.publish !== undefined) {
    const publish = parsePublish(p.publish);
    if (typeof publish === "string") return bad(publish);
    project.publish = publish;
  }
  if (p.titles !== undefined) {
    const titles = parseTitles(p.titles, "titles");
    if (typeof titles === "string") return bad(titles);
    if (titles.length) project.titles = titles;
  }
  if (p.brand !== undefined) {
    const brand = parseBrand(p.brand);
    if (typeof brand === "string") return bad(brand);
    if (Object.keys(brand).length) project.brand = brand;
  }
  if (p.audio !== undefined) {
    if (!isRecord(p.audio) || typeof p.audio.loudness !== "boolean" || typeof p.audio.denoise !== "boolean") return bad("audio is invalid");
    project.audio = { loudness: p.audio.loudness, denoise: p.audio.denoise };
  }
  if (p.excluded !== undefined) {
    if (!Array.isArray(p.excluded) || p.excluded.length > DOCUMENT_LIMITS.maxExcluded || !p.excluded.every(isId)) return bad("excluded is invalid");
    if (p.excluded.length) project.excluded = [...new Set(p.excluded)];
  }
  if (p.saved !== undefined) {
    const saved = parseSaved(p.saved);
    if (typeof saved === "string") return bad(saved);
    if (saved.clips.length || saved.open !== undefined) project.saved = fitSaved({ ...project, saved }).saved!;
    if (project.saved === undefined) delete project.saved;
  }
  const issues = validateProject(project);
  if (issues.length > 0) return bad(`inconsistent project: ${issues[0]}`);
  if (documentBytes(project) > maxBytes) return bad("document_too_big");
  return { ok: true, project };
}

/** Whether a save of this project would be accepted: the size limit is on its compact JSON. */
export const fitsDocument = (p: Project): boolean =>
  p.tokens.length <= DOCUMENT_LIMITS.maxTokens && p.sequence.length <= DOCUMENT_LIMITS.maxClips && documentBytes(p) <= DOCUMENT_LIMITS.maxBytes;

/** Whether an edit would take a project that can be saved past what a save accepts. */
export const overfills = (before: Project, after: Project): boolean => !fitsDocument(after) && fitsDocument(before);

/** The files each kind of slot names: pictures and words take videos; music and sound effects take sound files. */
export function documentAssetUse(p: Project): { picture: string[]; music: string | null; sfx: string[] } {
  // The project's own timeline, every stored clip, and the whole video's while a clip is open.
  const timelines = [p, ...(p.saved?.clips ?? []), ...(p.saved?.main ? [p.saved.main] : [])];
  const picture = [...p.tokens.map((t) => t.assetId), ...timelines.flatMap((t) => [...t.sequence.map((c) => c.assetId), ...(t.overlays ?? []).map((o) => o.assetId), ...(t.publish?.cover ? [t.publish.cover.assetId] : [])])];
  const sfx = timelines.flatMap((t) => (t.sfx ?? []).flatMap((s) => (s.assetId ? [s.assetId] : [])));
  return { picture: [...new Set(picture)], music: p.music?.assetId ?? null, sfx: [...new Set(sfx)] };
}

/**
 * The asset ids a project refers to. The API checks each belongs to the project's owner.
 * The database reads the same places (document_asset_ids, Section 1 migration): a new one must be added there too.
 */
export function documentAssetIds(p: Project): string[] {
  return [...new Set([...p.tokens.map((t) => t.assetId), ...p.sequence.map((c) => c.assetId), ...(p.overlays ?? []).map((o) => o.assetId), ...(p.music ? [p.music.assetId] : []), ...(p.publish?.cover ? [p.publish.cover.assetId] : []), ...(p.sfx ?? []).flatMap((s) => (s.assetId ? [s.assetId] : [])), ...savedAssetIds(p)])];
}
