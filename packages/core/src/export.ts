import { TITLE_LIMITS, titleSpans, titleStyle, type TitleSpan } from "./titles";
import { normalizeWordLook } from "./word-look";
import type { WordLook } from "./types";
import { MAX_OVERLAYS, brollSpans, type BrollSpan } from "./broll";
import { deriveCaptions } from "./captions";
import { RATIO_SIZE, framingKeys, ratioOfSize, type Ratio } from "./ratio";
import { REFRAME_LIMITS, copyKey, joinKeys, keysInRange, keysProblem, type ReframeKey } from "./reframe";
import type { CaptionOptions } from "./chunker";
import { audioSettings } from "./cleanup";
import { brandedStyle, endCardSpec, parseEndCard, type EndCardSpec } from "./brand";
import { DUCK_TIMING, MAX_DUCK_BLOCKS, MUSIC_BOUNDS, projectDuckBlocks, type Span } from "./music";
import { FX, TRIGGER_LIMIT, fxSpans, type FxSpan } from "./fx";
import { createTimeMap, playsStraightOn, type TimeMap } from "./timemap";
import { MAX_SFX, SFX_GAIN_DB, SFX_MAX_MS, isBuiltinSfx, placeSfx, type BuiltinSfx } from "./sfx";
import { outputMs, speedAt, speedProblem, type SpeedKey } from "./speed";
import { validateProject } from "./validate";
import type { AudioSettings, Project } from "./types";

// Session 8: everything about an export that does not need FFmpeg or a canvas.
//
// The export plan is the project turned into plain numbers: which source spans to play, in order, and which
// captions to draw at which timeline times. It comes from the SAME time map and the SAME derived captions the
// preview uses, so preview and export cannot disagree about timing. The plan is data, not code: it is written to
// storage by the Worker and read by the container, which never sees the project document itself.

export const EXPORT_WIDTH = 1080;
export const EXPORT_HEIGHT = 1920;
export const EXPORT_FPS = 30;

export const EXPORT_LIMITS = {
  /** Longest output we will render. A 10-minute clip may be reused, so this is above the per-clip limit. */
  maxDurationMs: 15 * 60 * 1000,
  /** Each cut makes a segment. The exporter renders them in batches (Session 10). */
  maxSegments: 1500,
  maxCaptions: 20_000,
  maxWordsPerCaption: 100,
  maxPlanBytes: 4_000_000,
} as const;

/** More spans than a saved project can have clips. */
const DOCUMENT_CLIPS = 500;

export interface PlanSegment {
  assetId: string;
  /** Source span in ms. */
  srcStart: number;
  srcEnd: number;
  /** Extra source audio before `srcStart` for the crossfade into this piece (ms, 0 when it plays straight on). Never played as picture. */
  lead: number;
  /** Extra source audio after `srcEnd` for the crossfade out of this piece (ms). */
  tail: number;
  /**
   * Session 22. Speed keys (source ms, percent; speed.ts). Absent = normal. `srcStart`/`srcEnd` stay source times; the piece
   * lasts `outputMs` of them on the timeline, and `lead`/`tail` are output ms.
   */
  speed?: SpeedKey[];
  /**
   * Session 14. The crop path for this piece, in SOURCE ms, from `srcStart` to `srcEnd` (two keys at one time are a jump).
   * Absent = Fit (the letterbox). Pieces of one video that play straight on are joined only when both have a path, or neither.
   */
  crop?: ReframeKey[];
}
export interface PlanCaptionWord { text: string; start: number; end: number; emphasis?: true; look?: WordLook }
export interface PlanCaption { start: number; end: number; words: PlanCaptionWord[] }

export interface ExportPlan {
  planVersion: 1;
  /** One of the three output shapes (ratio.ts). */
  width: number;
  height: number;
  fps: typeof EXPORT_FPS;
  /** Timeline length in ms: the sum of the segments. */
  durationMs: number;
  segments: PlanSegment[];
  /** Timeline ms, in order, never overlapping. Words are as transcribed; the template's case and punctuation are applied when drawing. */
  captions: PlanCaption[];
  /** The saved caption style, as stored in the project (the template is resolved from it where it is drawn). */
  captionStyle: Record<string, unknown>;
  /** Sound processing. Absent in plans written before Session 10: none. */
  audio?: AudioSettings;
  /**
   * Session 13. Absent = no music. `blocks` are the stretches of speech on the timeline (already joined across short
   * pauses), worked out here from the project so the container needs no project to duck the music.
   */
  music?: PlanMusic;
  /** Session 20. The effects, one span per clip (see fx.ts). Absent = none. */
  fx?: FxSpan[];
  /** Session 21. B-roll over the voice's picture, in timeline order, never overlapping (see broll.ts). Absent = none. */
  broll?: BrollSpan[];
  /** Session 23. Sound effects, mixed in after the music and before loudness (see sfx.ts). Absent = none. */
  sfx?: PlanSfx[];
  /** Text on screen, drawn over the captions, each with its own style. Absent = none. */
  titles?: TitleSpan[];
  /** Session 27. Shown after the last frame of the video; `durationMs` does not include it. Absent = none. */
  endCard?: EndCardSpec;
}
export interface PlanSfx {
  /** Exactly one of the two. */
  builtin?: BuiltinSfx;
  assetId?: string;
  /** Timeline ms of the mark; the sound's hit point lands on it. */
  atMs: number;
  /** The mark is a cut: the exporter uses the frame that cut really falls on. */
  cut?: true;
  hitMs: number;
  gainDb: number;
}
export interface PlanMusic {
  assetId: string;
  gainDb: number;
  duck: { on: boolean; amountDb: number };
  blocks: Span[];
  /** Where in the track the video starts; absent = its beginning. */
  startMs?: number;
  /** Repeat the track until the video ends. */
  loop?: true;
}

export type ExportPlanError = "empty" | "too_long" | "too_many_segments" | "too_many_crop_keys" | "too_many_captions" | "invalid_project";
export type BuildPlanResult = { ok: true; plan: ExportPlan } | { ok: false; error: ExportPlanError };

/** The pieces of video the export cuts, in order, each with its crop. Also what `renderKey` compares. */
export function planSegments(project: Project, tm: TimeMap, ratio: Ratio): PlanSegment[] {
  // Neighbouring pieces of the same asset that touch (a removed word of zero length) play straight through: one input, not two.
  const segments: PlanSegment[] = [];
  for (const s of tm.segments) {
    if (s.srcEnd <= s.srcStart) continue;
    const clip = project.sequence.find((c) => c.id === s.clipId);
    const keys = clip ? framingKeys(clip, ratio) : undefined;
    const crop = keys ? keysInRange(keys, s.srcStart, s.srcEnd) : undefined;
    const last = segments[segments.length - 1];
    if (last && playsStraightOn(last, s) && (last.crop === undefined) === (crop === undefined)) {
      last.srcEnd = s.srcEnd;
      last.tail = s.tail;
      if (last.crop && crop) last.crop = joinKeys(last.crop, crop);
    } else segments.push({ assetId: s.assetId, srcStart: s.srcStart, srcEnd: s.srcEnd, lead: s.lead, tail: s.tail, ...(s.speed ? { speed: s.speed.map((k) => ({ ...k })) } : {}), ...(crop ? { crop } : {}) });
  }
  return segments;
}

/** Everything laid over or under the pieces: effects, B-roll, sounds and music, as they really play. */
export function planLayers(project: Project, tm: TimeMap): { fx: FxSpan[]; broll: BrollSpan[]; sfx: PlanSfx[]; music: ExportPlan["music"] } {
  const sfx: PlanSfx[] = placeSfx(project, tm).placed.map(({ sfx: s, atMs, cut }) => ({
    ...(s.builtin ? { builtin: s.builtin } : { assetId: s.assetId! }),
    atMs, hitMs: s.hitMs, gainDb: s.gainDb, ...(cut ? { cut: true as const } : {}),
  }));
  const m = project.music;
  return {
    fx: fxSpans(project, tm),
    broll: brollSpans(project, tm),
    sfx,
    music: m ? { assetId: m.assetId, gainDb: m.gainDb, duck: { ...m.duck }, blocks: projectDuckBlocks(project), ...(m.startMs ? { startMs: m.startMs } : {}), ...(m.loop ? { loop: true as const } : {}) } : undefined,
  };
}

/**
 * The plan for a project. `captionOptions` must be the template's limits (what the preview passes to
 * `deriveCaptions`), otherwise the exported captions would break in different places than the preview.
 */
export function buildExportPlan(project: Project, captionOptions?: CaptionOptions, ratio: Ratio = "9:16"): BuildPlanResult {
  if (validateProject(project).length > 0) return { ok: false, error: "invalid_project" };
  const tm = createTimeMap(project);
  if (tm.segments.length === 0 || tm.duration <= 0) return { ok: false, error: "empty" };
  if (tm.duration > EXPORT_LIMITS.maxDurationMs) return { ok: false, error: "too_long" };

  const segments = planSegments(project, tm, ratio);
  if (segments.reduce((n, s) => n + (s.crop?.length ?? 0), 0) > REFRAME_LIMITS.maxPlanKeys) return { ok: false, error: "too_many_crop_keys" };
  if (segments.length === 0) return { ok: false, error: "empty" };
  if (segments.length > EXPORT_LIMITS.maxSegments) return { ok: false, error: "too_many_segments" };

  const derived = deriveCaptions(project, captionOptions);
  if (derived.length > EXPORT_LIMITS.maxCaptions) return { ok: false, error: "too_many_captions" };
  const captions: PlanCaption[] = derived.map((c) => ({
    start: c.start,
    end: c.end,
    words: c.words.map((w) => ({ text: w.text, start: w.start, end: w.end, ...(w.emphasis ? { emphasis: true as const } : {}), ...(w.look ? { look: w.look } : {}) })),
  }));
  const { fx, broll, sfx, music } = planLayers(project, tm);

  const endCard = endCardSpec(project.brand);
  const captionStyle = JSON.parse(JSON.stringify(brandedStyle(project))) as Record<string, unknown>;
  const titles = titleSpans(project.titles, tm.duration).map((t) => ({ ...t, style: titleStyle(t, captionStyle) }));

  return {
    ok: true,
    plan: {
      planVersion: 1,
      width: RATIO_SIZE[ratio].width,
      height: RATIO_SIZE[ratio].height,
      fps: EXPORT_FPS,
      durationMs: tm.duration,
      segments,
      captions,
      captionStyle,
      ...(titles.length ? { titles } : {}),
      audio: { ...audioSettings(project) },
      ...(fx.length ? { fx } : {}),
      ...(broll.length ? { broll } : {}),
      ...(sfx.length ? { sfx } : {}),
      ...(endCard ? { endCard } : {}),
      ...(music ? { music } : {}),
    },
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isMs = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= EXPORT_LIMITS.maxDurationMs * 100;

const isFade = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 50;

export type ParsePlanResult = { ok: true; plan: ExportPlan } | { ok: false; reason: string };

function parsePlanTitles(raw: unknown, total: number): TitleSpan[] | string {
  if (!Array.isArray(raw) || raw.length > TITLE_LIMITS.max) return "titles are invalid";
  const out: TitleSpan[] = [];
  for (let i = 0; i < raw.length; i++) {
    const t: unknown = raw[i];
    if (!isRecord(t) || !isMs(t.start) || !isMs(t.end) || t.end <= t.start || t.end > total || !isRecord(t.style) || !Array.isArray(t.words) || t.words.length === 0 || t.words.length > TITLE_LIMITS.maxText) return `titles[${i}] is invalid`;
    const words: TitleSpan["words"] = [];
    for (const w of t.words as unknown[]) {
      if (!isRecord(w) || typeof w.text !== "string" || [...w.text].length > 100) return `titles[${i}] has an invalid word`;
      words.push({ text: w.text, ...(w.newLine === true ? { newLine: true as const } : {}) });
    }
    const style = JSON.stringify(t.style);
    if (style.length > 2 * TITLE_LIMITS.maxStyleChars) return `titles[${i}].style is too large`;
    out.push({ start: t.start, end: t.end, words, style: JSON.parse(style) as Record<string, unknown> });
  }
  return out;
}

/**
 * Check and rebuild a plan read back from storage. The container treats the plan as untrusted input too:
 * it decides how many frames to draw and which spans to cut, so bad numbers must not reach FFmpeg.
 */
export function parseExportPlan(input: unknown): ParsePlanResult {
  const bad = (reason: string): ParsePlanResult => ({ ok: false, reason });
  if (!isRecord(input)) return bad("plan is not an object");
  if (input.planVersion !== 1) return bad("unsupported plan version");
  const ratio = ratioOfSize(input.width, input.height);
  if (ratio === null || input.fps !== EXPORT_FPS) return bad("unsupported frame size or rate");
  if (!Array.isArray(input.segments) || input.segments.length === 0 || input.segments.length > EXPORT_LIMITS.maxSegments) return bad("segments are invalid");
  if (!Array.isArray(input.captions) || input.captions.length > EXPORT_LIMITS.maxCaptions) return bad("captions are invalid");
  if (!isRecord(input.captionStyle)) return bad("captionStyle is invalid");

  const segments: PlanSegment[] = [];
  let total = 0;
  let cropKeys = 0;
  const bad_ = bad;
  for (let i = 0; i < input.segments.length; i++) {
    const s: unknown = input.segments[i];
    if (!isRecord(s) || typeof s.assetId !== "string" || s.assetId.length < 1 || s.assetId.length > 100) return bad(`segments[${i}] is invalid`);
    if (!isMs(s.srcStart) || !isMs(s.srcEnd) || s.srcEnd <= s.srcStart) return bad(`segments[${i}] has an invalid span`);
    // Plans written before Session 9 have no crossfade fields: they mean 0.
    const lead = s.lead === undefined ? 0 : s.lead;
    const tail = s.tail === undefined ? 0 : s.tail;
    if (!isFade(lead) || !isFade(tail)) return bad(`segments[${i}] has an invalid crossfade`);
    let speed: SpeedKey[] | undefined;
    if (s.speed !== undefined) {
      const why = speedProblem(s.speed);
      if (why !== null) return bad(`segments[${i}] has ${why}`);
      speed = (s.speed as SpeedKey[]).map(({ t, pct }) => ({ t, pct }));
    }
    if (Math.floor(lead * speedAt(speed, s.srcStart)) > s.srcStart) return bad(`segments[${i}] crossfades from before the start of the file`);
    let crop: ReframeKey[] | undefined;
    if (s.crop !== undefined) {
      const bad = keysProblem(s.crop, true, REFRAME_LIMITS.maxPlanKeys);
      if (bad !== null) return bad_(`segments[${i}].crop has ${bad}`);
      crop = (s.crop as ReframeKey[]).map(copyKey);
      if (crop[0]!.t < s.srcStart || crop[crop.length - 1]!.t > s.srcEnd) return bad_(`segments[${i}].crop reaches outside its span`);
      cropKeys += crop.length;
      if (cropKeys > REFRAME_LIMITS.maxPlanKeys) return bad_("too many crop keys");
    }
    segments.push({ assetId: s.assetId, srcStart: s.srcStart, srcEnd: s.srcEnd, lead, tail, ...(speed ? { speed } : {}), ...(crop ? { crop } : {}) });
    total += outputMs(speed, s.srcStart, s.srcEnd);
  }
  if (total > EXPORT_LIMITS.maxDurationMs) return bad("timeline is too long");
  if (input.durationMs !== total) return bad("durationMs does not match the segments");

  const captions: PlanCaption[] = [];
  let prevEnd = 0;
  for (let i = 0; i < input.captions.length; i++) {
    const c: unknown = input.captions[i];
    if (!isRecord(c) || !isMs(c.start) || !isMs(c.end) || c.end < c.start || !Array.isArray(c.words)) return bad(`captions[${i}] is invalid`);
    if (c.start < prevEnd) return bad(`captions[${i}] overlaps the one before`);
    if (c.end > total) return bad(`captions[${i}] ends after the video`);
    if (c.words.length === 0 || c.words.length > EXPORT_LIMITS.maxWordsPerCaption) return bad(`captions[${i}] has a bad word count`);
    const words: PlanCaptionWord[] = [];
    for (let k = 0; k < c.words.length; k++) {
      const w: unknown = c.words[k];
      if (!isRecord(w) || typeof w.text !== "string" || [...w.text].length > 100 || !isMs(w.start) || !isMs(w.end) || w.end < w.start) return bad(`captions[${i}].words[${k}] is invalid`);
      const look = normalizeWordLook(w.look);
      words.push({ text: w.text, start: w.start, end: w.end, ...(w.emphasis === true ? { emphasis: true as const } : {}), ...(look ? { look } : {}) });
    }
    captions.push({ start: c.start, end: c.end, words });
    prevEnd = c.end;
  }
  const plan: ExportPlan = {
    planVersion: 1, ...RATIO_SIZE[ratio], fps: EXPORT_FPS, durationMs: total, segments, captions,
    captionStyle: JSON.parse(JSON.stringify(input.captionStyle)) as Record<string, unknown>,
  };
  if (input.titles !== undefined) {
    const titles = parsePlanTitles(input.titles, total);
    if (typeof titles === "string") return bad(titles);
    plan.titles = titles;
  }
  if (input.fx !== undefined) {
    const fx = parsePlanFx(input.fx, total);
    if (typeof fx === "string") return bad(fx);
    plan.fx = fx;
  }
  if (input.broll !== undefined) {
    const broll = parsePlanBroll(input.broll, total);
    if (typeof broll === "string") return bad(broll);
    plan.broll = broll;
  }
  const a = input.audio;
  if (a !== undefined) {
    if (!isRecord(a) || typeof a.loudness !== "boolean" || typeof a.denoise !== "boolean") return bad("audio is invalid");
    plan.audio = { loudness: a.loudness, denoise: a.denoise };
  }
  if (input.music !== undefined) {
    const m = parsePlanMusic(input.music, total);
    if (typeof m === "string") return bad(m);
    if (segments.some((s) => s.assetId === m.assetId)) return bad("music is also used as a clip");
    if (plan.broll?.some((s) => s.assetId === m.assetId)) return bad("music is also used as a picture");
    plan.music = m;
  }
  if (input.endCard !== undefined) {
    const card = parseEndCard(input.endCard);
    if (!card) return bad("endCard is invalid");
    plan.endCard = card;
  }
  if (input.sfx !== undefined) {
    const sfx = parsePlanSfx(input.sfx, total);
    if (typeof sfx === "string") return bad(sfx);
    if (sfx.some((s) => s.assetId !== undefined && (segments.some((x) => x.assetId === s.assetId) || plan.broll?.some((x) => x.assetId === s.assetId)))) return bad("a sound effect is also used as a picture");
    plan.sfx = sfx;
  }
  return { ok: true, plan };
}

function parsePlanFx(raw: unknown, total: number): FxSpan[] | string {
  if (!Array.isArray(raw) || raw.length > DOCUMENT_CLIPS) return "fx is invalid";
  const out: FxSpan[] = [];
  let prevEnd = 0;
  let triggers = 0;
  for (let i = 0; i < raw.length; i++) {
    const s: unknown = raw[i];
    if (!isRecord(s) || !isMs(s.start) || !isMs(s.end) || s.end < s.start || s.start < prevEnd || s.end > total) return `fx[${i}] is invalid`;
    const span: FxSpan = { start: s.start, end: s.end };
    if (s.punch === true) span.punch = true;
    if (s.whip === true) span.whip = true;
    for (const key of ["punches", "shake", "flash"] as const) {
      const v = s[key];
      if (v === undefined) continue;
      if (!Array.isArray(v) || (triggers += v.length) > 3 * TRIGGER_LIMIT || !v.every((t, k) => isMs(t) && t >= (s.start as number) && t < (s.end as number) && (k === 0 || t > (v[k - 1] as number)))) return `fx[${i}].${key} is invalid`;
      span[key] = [...(v as number[])];
    }
    for (const [key, lasts] of [["punchFrom", FX.punchMs], ["shakeFrom", FX.shakeMs], ["flashFrom", FX.flashMs]] as const) {
      const v = s[key];
      if (v === undefined) continue;
      if (!isMs(v) || v >= (s.start as number) || (s.start as number) - v >= lasts) return `fx[${i}].${key} is invalid`;
      span[key] = v;
    }
    out.push(span);
    prevEnd = s.end;
  }
  return out;
}

function parsePlanBroll(raw: unknown, total: number): BrollSpan[] | string {
  if (!Array.isArray(raw) || raw.length > MAX_OVERLAYS) return "broll is invalid";
  const out: BrollSpan[] = [];
  let prevEnd = 0;
  for (let i = 0; i < raw.length; i++) {
    const s: unknown = raw[i];
    if (!isRecord(s) || typeof s.assetId !== "string" || s.assetId.length < 1 || s.assetId.length > 100) return `broll[${i}] is invalid`;
    if (!isMs(s.start) || !isMs(s.end) || !isMs(s.srcStart) || s.end <= s.start || s.start < prevEnd || s.end > total) return `broll[${i}] has an invalid span`;
    if (s.fit !== undefined && typeof s.fit !== "boolean") return `broll[${i}] is invalid`;
    out.push({ assetId: s.assetId, start: s.start, end: s.end, srcStart: s.srcStart, ...(s.fit ? { fit: true as const } : {}) });
    prevEnd = s.end;
  }
  return out;
}

function parsePlanSfx(raw: unknown, total: number): PlanSfx[] | string {
  if (!Array.isArray(raw) || raw.length > MAX_SFX) return "sfx is invalid";
  const out: PlanSfx[] = [];
  for (let i = 0; i < raw.length; i++) {
    const s: unknown = raw[i];
    if (!isRecord(s)) return `sfx[${i}] is invalid`;
    const { builtin, assetId, atMs, cut, hitMs, gainDb } = s;
    const uploaded = builtin === undefined && typeof assetId === "string" && assetId.length >= 1 && assetId.length <= 100;
    if (!uploaded && !(isBuiltinSfx(builtin) && assetId === undefined)) return `sfx[${i}] has no valid sound`;
    if (!isMs(atMs) || atMs > total || !isMs(hitMs) || hitMs > SFX_MAX_MS) return `sfx[${i}] has an invalid time`;
    if (typeof gainDb !== "number" || !Number.isInteger(gainDb) || gainDb < SFX_GAIN_DB[0] || gainDb > SFX_GAIN_DB[1]) return `sfx[${i}].gainDb is invalid`;
    if (cut !== undefined && cut !== true) return `sfx[${i}] is invalid`;
    out.push({ ...(uploaded ? { assetId: assetId as string } : { builtin: builtin as BuiltinSfx }), atMs, hitMs, gainDb, ...(cut ? { cut: true as const } : {}) });
  }
  return out;
}

function parsePlanMusic(raw: unknown, total: number): PlanMusic | string {
  if (!isRecord(raw)) return "music is invalid";
  const { assetId, gainDb, duck, blocks } = raw;
  if (typeof assetId !== "string" || assetId.length < 1 || assetId.length > 100) return "music.assetId is invalid";
  const inRange = (v: unknown, [lo, hi]: readonly [number, number]): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
  if (!inRange(gainDb, MUSIC_BOUNDS.gainDb)) return "music.gainDb is invalid";
  if (!isRecord(duck) || typeof duck.on !== "boolean" || !inRange(duck.amountDb, MUSIC_BOUNDS.duckAmountDb)) return "music.duck is invalid";
  if (!Array.isArray(blocks) || blocks.length > MAX_DUCK_BLOCKS) return "music.blocks is invalid";
  const out: Span[] = [];
  let prevEnd = -DUCK_TIMING.mergeGapMs;
  for (let i = 0; i < blocks.length; i++) {
    const b: unknown = blocks[i];
    if (!isRecord(b) || !isMs(b.start) || !isMs(b.end) || b.end <= b.start || b.end > total) return `music.blocks[${i}] is invalid`;
    // Blocks come joined across pauses shorter than mergeGapMs; closer ones would let two ramps overlap.
    if (b.start - prevEnd < DUCK_TIMING.mergeGapMs) return `music.blocks[${i}] is too close to the one before`;
    out.push({ start: b.start, end: b.end });
    prevEnd = b.end;
  }
  const { startMs, loop } = raw;
  if (startMs !== undefined && !inRange(startMs, MUSIC_BOUNDS.startMs)) return "music.startMs is invalid";
  if (loop !== undefined && loop !== true) return "music.loop is invalid";
  return { assetId, gainDb, duck: { on: duck.on, amountDb: duck.amountDb }, blocks: out, ...(startMs ? { startMs } : {}), ...(loop ? { loop: true as const } : {}) };
}

/** The asset ids of uploaded sound effects in a plan. */
export const planSfxAssetIds = (plan: ExportPlan): string[] => [...new Set((plan.sfx ?? []).flatMap((s) => (s.assetId ? [s.assetId] : [])))];

/** The asset ids a plan reads, in first-use order. Sound files (music, effects) come last. */
export function planAssetIds(plan: ExportPlan): string[] {
  return [...new Set([...plan.segments.map((s) => s.assetId), ...(plan.broll ?? []).map((s) => s.assetId), ...(plan.music ? [plan.music.assetId] : []), ...planSfxAssetIds(plan)])];
}

// ---- Frame schedule: shared by the exporter and its tests ----

/** Number of frames the output has: the last frame starts before the end. */
export const frameCount = (durationMs: number, fps: number = EXPORT_FPS): number => Math.ceil((durationMs * fps) / 1000);
/** Timeline time (ms, may be fractional) at which frame `k` is shown. */
export const frameTimeMs = (k: number, fps: number = EXPORT_FPS): number => (k * 1000) / fps;

/**
 * A video has whole frames, a segment does not: a 1010 ms span is 30.3 frames. So each segment ENDS on the frame
 * nearest to where the plan ends it (the running position is rounded, not each length), and has at least one frame.
 * A cut is then never more than half a frame from its planned time however many cuts came before it, so the cuts in
 * the file stay with the music. A single segment can be up to one frame longer or shorter than its source span.
 * The caption layer is drawn at the plan time that each output frame really shows.
 */
export interface FrameSchedule {
  /** Frames in the whole output. */
  frames: number;
  /** Frames of each plan segment, in order. */
  segmentFrames: number[];
  /** First output frame of each plan segment. */
  segmentFirstFrame: number[];
  /** The plan (timeline) time, in ms, that output frame `k` shows. */
  planTimeMs(k: number): number;
}

export function frameSchedule(plan: { fps: number; segments: ReadonlyArray<Pick<PlanSegment, "srcStart" | "srcEnd" | "speed">> }): FrameSchedule {
  const fps = plan.fps;
  const segmentFrames: number[] = [];
  const segmentFirstFrame: number[] = [];
  const planStart: number[] = [];
  let f = 0;
  let t = 0;
  plan.segments.forEach((s) => {
    segmentFirstFrame.push(f);
    planStart.push(t);
    t += outputMs(s.speed, s.srcStart, s.srcEnd);
    const n = Math.max(1, Math.round((t * fps) / 1000) - f);
    segmentFrames.push(n);
    f += n;
  });
  return {
    frames: f,
    segmentFrames,
    segmentFirstFrame,
    planTimeMs(k) {
      let lo = 0;
      let hi = segmentFirstFrame.length - 1;
      let j = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (segmentFirstFrame[mid]! <= k) { j = mid; lo = mid + 1; } else hi = mid - 1;
      }
      return planStart[j]! + ((k - segmentFirstFrame[j]!) * 1000) / fps;
    },
  };
}

/**
 * Where a sound effect's mark falls in the finished file (ms). A beat is a music time, and the music runs in the file's
 * own time. A cut is wherever that cut really is: the first frame of its segment.
 */
export function sfxMarkMs(plan: { fps: number; segments: ReadonlyArray<Pick<PlanSegment, "srcStart" | "srcEnd" | "speed">> }, sched: FrameSchedule, s: Pick<PlanSfx, "atMs" | "cut">): number {
  if (!s.cut) return s.atMs;
  let t = 0;
  for (let i = 0; i < plan.segments.length; i++) {
    if (t === s.atMs) return (sched.segmentFirstFrame[i]! * 1000) / plan.fps;
    const seg = plan.segments[i]!;
    t += outputMs(seg.speed, seg.srcStart, seg.srcEnd);
  }
  return s.atMs;
}

// ---- SRT and VTT ----

/** Turns the words of one caption into the words to show (the template's case and punctuation). "" means not shown. */
export type TextOf = (words: readonly string[]) => string[];

const clean = (s: string): string => s.replace(/\s+/gu, " ").trim();

function cues(captions: readonly PlanCaption[], textOf: TextOf): Array<{ start: number; end: number; text: string }> {
  const out: Array<{ start: number; end: number; text: string }> = [];
  for (const c of captions) {
    const text = clean(textOf(c.words.map((w) => w.text)).filter((w) => w !== "").join(" "));
    if (text === "") continue;
    // A cue needs some length to be shown at all; a zero-length caption (zero-length words) gets one millisecond.
    out.push({ start: c.start, end: Math.max(c.end, c.start + 1), text });
  }
  // Never let a one-millisecond cue run into the next.
  for (let i = 0; i + 1 < out.length; i++) if (out[i]!.end > out[i + 1]!.start) out[i]!.end = Math.max(out[i]!.start, out[i + 1]!.start);
  return out.filter((c) => c.end > c.start);
}

function stamp(ms: number, sep: "," | "."): string {
  const t = Math.max(0, Math.round(ms));
  const h = Math.floor(t / 3_600_000);
  const m = Math.floor((t % 3_600_000) / 60_000);
  const s = Math.floor((t % 60_000) / 1000);
  const f = t % 1000;
  const p = (n: number, w: number) => String(n).padStart(w, "0");
  return `${p(h, 2)}:${p(m, 2)}:${p(s, 2)}${sep}${p(f, 3)}`;
}

/** SubRip. Times are the captions' timeline times, exactly as the burned-in captions use them. */
export function toSrt(captions: readonly PlanCaption[], textOf: TextOf): string {
  const body = cues(captions, textOf)
    .map((c, i) => `${i + 1}\n${stamp(c.start, ",")} --> ${stamp(c.end, ",")}\n${c.text.replace(/-->/g, "->")}\n`)
    .join("\n");
  return body;
}

/** WebVTT. Text is escaped (& < >) because VTT cue text can carry markup. */
export function toVtt(captions: readonly PlanCaption[], textOf: TextOf): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const body = cues(captions, textOf)
    .map((c) => `${stamp(c.start, ".")} --> ${stamp(c.end, ".")}\n${esc(c.text)}\n`)
    .join("\n");
  return `WEBVTT\n\n${body}`;
}
