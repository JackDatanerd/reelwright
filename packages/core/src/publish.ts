// Session 26 (SPEC 13.12): what is prepared for a post: a title, the post text, hashtags and a cover frame.
// Nothing here posts anywhere. The person saves the video and posts it in the platform's own app.
// None of it changes the video, which is why "is this export still current?" is asked of renderKey, not of the version.
import { cutUnits } from "./text";
import { parseDocument, serializeDocument } from "./document";
import type { TimeMap } from "./timemap";
import { segmentSource } from "./timemap";
import { framingKeys, type Ratio } from "./ratio";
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
    const tag = cutUnits(raw.replace(/[^\p{L}\p{M}\p{N}_]/gu, ""), PUBLISH_LIMITS.hashtagChars);
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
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
  const s = tm.segments.find((x) => atMs >= x.tlStart && atMs < x.tlEnd) ?? (atMs >= tm.duration ? tm.segments[tm.segments.length - 1] : undefined);
  if (!s) return null;
  const srcMs = Math.round(segmentSource(s, Math.min(atMs, s.tlEnd)));
  return { clipId: s.clipId, assetId: s.assetId, srcMs: Math.max(s.srcStart, Math.min(srcMs, s.srcEnd - 1)), ...(endMs > 0 && atMs >= tm.duration ? { card: true as const } : {}) };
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
  return fingerprint(project, (c) => {
    const keys = framingKeys(c, ratio);
    const { reframe: _r, reframeAt: _a, ...clip } = c;
    return keys ? { ...clip, reframe: { keys } } : clip;
  }, (style) => {
    // Only this shape's caption box: moving another shape's does not change this video.
    const { boxes, ...own } = style as { boxes?: Record<string, unknown>; box?: unknown };
    const box = boxes?.[ratio] ?? own.box;
    return box === undefined ? own : { ...own, box };
  });
}

/** The 9:16 fingerprint as it was before the other shapes' framing was left out; saved post results may carry it. */
export const legacyRenderKey = (project: Project): string => fingerprint(project, (c) => c, (s) => s);

function fingerprint(project: Project, shaped: (c: Clip) => Clip, styled: (s: Record<string, unknown>) => Record<string, unknown>): string {
  const parsed = parseDocument(serializeDocument(project));
  if (!parsed.ok) return "";
  // Section names, "keep this pause" marks and the list of removed videos are notes for editing: none reaches the video.
  const { version: _v, publish: _p, excluded: _x, tokens, sequence, ...rest } = parsed.project;
  const text = stable({
    ...rest,
    captionStyle: styled(rest.captionStyle),
    // The tempo correction reaches the video only through the saved triggers, which are compared.
    ...(rest.music ? { music: (({ tempo: _t, ...music }) => music)(rest.music) } : {}),
    tokens: tokens.map(({ hold: _h, ...t }) => t),
    sequence: sequence.map(({ label: _l, ...c }) => shaped(c)),
  });
  // FNV-1a, twice with different starts. Not for security: only to notice a change.
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
  }
  return `${text.length}-${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}`;
}
