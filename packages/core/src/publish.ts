// Session 26 (SPEC 13.12): what is prepared for a post: a title, the post text, hashtags and a cover frame.
// Nothing here posts anywhere. The person saves the video and posts it in the platform's own app.
// None of it changes the video, which is why "is this export still current?" is asked of renderKey, not of the version.
import { cutUnits } from "./text";
import { parseDocument, serializeDocument } from "./document";
import type { TimeMap } from "./timemap";
import { createTimeMap, segmentSource } from "./timemap";
import { framingKeys, type Ratio } from "./ratio";
import { audioSettings } from "./cleanup";
import { EXPORT_FPS, planLayers, planSegments } from "./export";
import type { Clip, Project, Publish, PublishCover } from "./types";

export const PUBLISH_LIMITS = {
  titleChars: 150,
  /** TikTok's posting API documents 2200 UTF-16 units for the post text; the app may allow more. Counted as `.length`. */
  postChars: 2200,
  hashtags: 30,
  hashtagChars: 100,
} as const;

export const POST_PLATFORMS = ["tiktok", "reels", "shorts"] as const;
export type PostPlatform = (typeof POST_PLATFORMS)[number];

/**
 * What each app takes as post text. Checked 2026-12-26 on third-party pages, some quoting the official help;
 * none of it was tried in the apps. TikTok and Instagram: 2200 characters and 5 hashtags. YouTube: a title of 100
 * characters, a description of 5000 BYTES, neither with < or >, and more than 60 hashtags means all are ignored.
 */
export const PLATFORM_TEXT = {
  tiktok: { postChars: 2200, hashtags: 5 },
  reels: { postChars: 2200, hashtags: 5 },
  shorts: { titleChars: 100, descriptionBytes: 5000, hashtags: 60 },
} as const;

export const EMPTY_PUBLISH: Publish = { title: "", caption: "", hashtags: [] };

/** "#Food, street_food  #food" -> ["Food", "street_food"]. Letters, marks, numbers and _ only; first spelling wins. */
export function parseHashtags(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/[\s,#]+/u)) {
    // Variation selectors and the keycap ring are marks, but alone they are what is left of an emoji: invisible.
    const tag = cutUnits(raw.replace(/[\uFE00-\uFE0F\u20E3\u{E0100}-\u{E01EF}]|[^\p{L}\p{M}\p{N}_]/gu, ""), PUBLISH_LIMITS.hashtagChars);
    const key = tag.toLowerCase();
    if (!/[\p{L}\p{N}_]/u.test(tag) || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length === PUBLISH_LIMITS.hashtags) break;
  }
  return out;
}

/** The text to paste into the post: the caption, then the hashtags on their own line. */
export function postText(p: Pick<Publish, "caption" | "hashtags">): string {
  const tags = p.hashtags.map((t) => `#${t}`).join(" ");
  return [p.caption.trim(), tags].filter(Boolean).join("\n\n");
}

export interface PlatformText {
  /** The text to paste: the caption, then as many of the hashtags as the app takes. */
  body: string;
  /** Hashtags from the box that `body` leaves out, because the app takes no more. */
  leftOut: string[];
  /** Hashtags in `body`, counting those typed inside the caption. */
  tags: number;
}

/** The post text for one app. The saved hashtags are not changed: another app may take more of them. */
export function platformText(platform: PostPlatform, p: Pick<Publish, "caption" | "hashtags">): PlatformText {
  const inCaption = p.caption.match(/(?<![\p{L}\p{M}\p{N}_])#[\p{L}\p{M}\p{N}_]+/gu) ?? [];
  const used = new Set(inCaption.map((t) => t.slice(1).toLowerCase()));
  const extra = p.hashtags.filter((t) => !used.has(t.toLowerCase())); // one already in the caption is not written twice
  // YouTube's limit is not a cap to cut at: past it every tag is ignored, so it is a check instead.
  const room = platform === "shorts" ? extra.length : Math.max(0, PLATFORM_TEXT[platform].hashtags - inCaption.length);
  const kept = extra.slice(0, room);
  return { body: postText({ caption: p.caption, hashtags: kept }), leftOut: extra.slice(room), tags: inCaption.length + kept.length };
}

const isEmpty = (p: Publish): boolean => !p.title && !p.caption && p.hashtags.length === 0 && !p.cover && !p.coverTitle;

/** What one edit may change; `undefined` takes the cover or the title-on-cover away. */
export type PublishChange = Partial<Pick<Publish, "title" | "caption" | "hashtags">> & { cover?: PublishCover | undefined; coverTitle?: true | undefined };

/** One edit: cuts to the limits, and returns the same object when nothing changes. Empty means the field is removed. */
export function setPublish(project: Project, change: PublishChange): Project {
  const now = project.publish ?? EMPTY_PUBLISH;
  const merged = { ...now, ...change };
  const next: Publish = {
    title: cutUnits(merged.title, PUBLISH_LIMITS.titleChars),
    caption: cutUnits(merged.caption, PUBLISH_LIMITS.postChars),
    hashtags: parseHashtags(merged.hashtags.join(" ")),
    ...(merged.cover ? { cover: merged.cover } : {}),
    ...(merged.coverTitle ? { coverTitle: true as const } : {}),
  };
  if (JSON.stringify(next) === JSON.stringify(now)) return project;
  const out: Project = { ...project, version: project.version + 1 };
  if (isEmpty(next)) delete out.publish;
  else out.publish = next;
  return out;
}

/**
 * The cover as a source moment, so that edits move it with the words around it. A frame of the end card (`endMs` long,
 * after the video) is marked `card`, and keeps the video's last moment in case the end card is taken away.
 * null = `atMs` is outside the video.
 */
export function coverAt(tm: TimeMap, atMs: number, endMs = 0): PublishCover | null {
  // A paused player can be anywhere inside a frame: the moment kept is the start of the frame on screen.
  const frame = Math.floor((atMs * EXPORT_FPS) / 1000 + 1e-6);
  const videoFrames = Math.round((tm.duration * EXPORT_FPS) / 1000);
  const inCard = endMs > 0 && frame >= videoFrames;
  const at = inCard ? tm.duration : Math.min((frame * 1000) / EXPORT_FPS, Math.max(0, tm.duration - 1));
  const s = atMs < 0 ? undefined : (tm.segments.find((x) => at >= x.tlStart && at < x.tlEnd) ?? (at >= tm.duration ? tm.segments[tm.segments.length - 1] : undefined));
  if (!s) return null;
  const srcMs = Math.round(segmentSource(s, Math.min(at, s.tlEnd)));
  return { clipId: s.clipId, assetId: s.assetId, srcMs: Math.max(s.srcStart, Math.min(srcMs, s.srcEnd - 1)), ...(inCard ? { card: true as const } : {}) };
}

/** Where the chosen cover is in the video now; null = that moment has been cut. */
export function coverTime(tm: TimeMap, cover: PublishCover, endMs = 0): number | null {
  if (cover.card && endMs > 0) return tm.duration + Math.min(500, endMs / 2); // well inside the card
  // The same line first; after a split the line has a new id, so any line that still shows that moment will do.
  const has = (s: TimeMap["segments"][number]) => s.assetId === cover.assetId && cover.srcMs >= s.srcStart && cover.srcMs < s.srcEnd;
  const s = tm.segments.find((x) => x.clipId === cover.clipId && has(x)) ?? tm.segments.find(has);
  return s ? tm.toTimeline(s.clipId, cover.srcMs, "start") : null;
}

/** Object keys in a fixed order, so that equal content gives equal text. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (typeof v === "object" && v !== null) {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * A fingerprint of everything in a project that can change the exported video of one shape: all of it except the
 * autosave version, the post details, editing notes and the other shapes' framing. Both sides go through the document
 * parser first, so the Worker's saved snapshot and the browser's project agree. "" = not a valid project.
 */
export function renderKey(project: Project, ratio: Ratio = "9:16"): string {
  return fingerprint(project, ratio);
}

/** The 9:16 fingerprint by the previous release's rule: results saved, and exports made, before this one carry it. */
export const legacyRenderKey = (project: Project): string => previousFingerprint(project, "9:16");

const record = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * The caption style as it draws ONE shape: that shape's box only, and settings that say the default left out.
 * (templates' `styleForRatio` and `normalizeCaptionStyle` say the same; core does not depend on templates.)
 */
function styleShown(raw: unknown, ratio: Ratio): Record<string, unknown> {
  const { boxes, brand: _stale, ...style } = record(raw);
  const own = ratio === "9:16" ? undefined : record(boxes)[ratio];
  if (own !== undefined) style.box = own;
  if (style.templateId === "subtitle") delete style.templateId; // templates' DEFAULT_TEMPLATE_ID
  if (style.highlight === true) delete style.highlight;
  if (style.popStress === false) delete style.popStress;
  return style;
}

/** The logo is on the end card only, so without a card it changes nothing. */
function brandShown(brand: Project["brand"]): Project["brand"] {
  if (!brand) return undefined;
  const { logo, endCard, ...rest } = brand;
  // Lines count by position (an empty headline keeps its place), so only empty ones at the END say nothing.
  const lines = endCard?.lines.map((l) => l.trim()) ?? [];
  while (lines.at(-1) === "") lines.pop();
  const shown = { ...rest, ...(endCard ? { endCard: { ms: endCard.ms, lines }, ...(logo ? { logo } : {}) } : {}) };
  return Object.keys(shown).length ? shown : undefined;
}

/** The settings both rules compare the same way. */
const lookOf = (project: Project, ratio: Ratio) => ({ captionStyle: styleShown(project.captionStyle, ratio), brand: brandShown(project.brand), audio: audioSettings(project) });

/**
 * What the exported video is made of: the pieces, effects and sounds as the export cuts and mixes them (the same code
 * builds the plan), and each line's words. So an edit that reaches the video changes the key, and one that does not (a
 * cut word's spelling, a sound whose cut is gone, the bar line the beat grid shows) leaves it.
 */
function fingerprint(project: Project, ratio: Ratio): string {
  const parsed = parseDocument(serializeDocument(project));
  if (!parsed.ok) return "";
  const p = parsed.project;
  const tm = createTimeMap(p);
  // Everything not named here is compared as it is saved, so a new setting counts until it is known not to.
  const { version: _v, publish: _p, excluded: _x, saved: _k, tokens, sequence, captionStyle: _c, brand: _b, audio: _a, overlays: _o, sfx: _s, music: _m, ...rest } = p;
  const index = new Map(tokens.map((t, i) => [t.id, i]));
  // Captions are made from each line's words. A word that is cut or hidden shows nothing, but where it was still
  // decides where captions break and pause.
  const lines = sequence.map((c) => {
    const cut = new Set(c.removed);
    return tokens.slice(index.get(c.firstTokenId)!, index.get(c.lastTokenId)! + 1).map(({ hold: _h, ...t }) =>
      cut.has(t.id) || t.captionHidden === true || t.kind !== "word"
        ? { kind: t.kind, start: t.start, end: t.end, break: t.break, joined: t.joined, shown: false }
        : t);
  });
  return hash(stable({
    ...rest,
    ...lookOf(p, ratio),
    lines,
    segments: planSegments(p, tm, ratio),
    ...planLayers(p, tm),
  }));
}

/** The previous rule, kept only to recognise what it saved. */
function previousFingerprint(project: Project, ratio: Ratio): string {
  const shaped = (c: Clip): Clip => {
    const keys = framingKeys(c, ratio);
    const { reframe: _r, reframeAt: _a, wholePicture: _w, followed: _f, ...clip } = c;
    return keys ? { ...clip, reframe: { keys } } : clip;
  };
  const parsed = parseDocument(serializeDocument(project));
  if (!parsed.ok) return "";
  const { version: _v, publish: _p, excluded: _x, saved: _k, tokens, sequence, captionStyle: _c, brand: _b, ...rest } = parsed.project;
  return hash(stable({
    ...rest,
    ...lookOf(parsed.project, ratio),
    ...(rest.music ? { music: (({ tempo: _t, ...music }) => music)(rest.music) } : {}),
    tokens: tokens.map(({ hold: _h, ...t }) => t),
    sequence: sequence.map(({ label: _l, ...c }) => shaped(c)),
  }));
}

function hash(text: string): string {
  // FNV-1a, twice with different starts. Not for security: only to notice a change.
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
  }
  return `${text.length}-${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}`;
}
