// Session 26 and 26b: what the "Export for posting" screen works out. No React, so it can be tested alone.
import {brandedStyle, blankEndCardMs, endCardMs, 
  PLATFORM_TEXT, readableOn, createTimeMap, deriveCaptions, loudnessCheck, platformText, preflight, lateCuts, suggestCleanup,
  type Check, type ExportLoudness, type Ratio, type PostPlatform, type BrandColors, type Project, type Publish,
} from "@reelwright/core";
import { graphemes } from "@reelwright/renderer";
import { contrastRatio, fontList, captionOptionsOf, resolveTemplate, styleForRatio, zoneById } from "@reelwright/templates";
import { worstBlock } from "@reelwright/renderer";
import { projectMissingLetters } from "./letters";
import { makeMeasure, ownBox, touchesZone } from "./caption-box";

export interface FinishedExport {
  exportId: string;
  docVersion: number;
  loudness: ExportLoudness | null;
  /** What the video was made from (see core renderKey). null = the Worker could not say. */
  renderKey: string | null;
  videoUrl: string;
  durationMs: number | null;
  videoBytes: number | null;
}

/** A download that has brought nothing for this long is dead. */
export const FETCH_STALL_MS = 60_000;

/** A finished video as a file to hand to another app: says how far it is, can be stopped, and never waits for ever. */
export async function fetchVideo(url: string, opts: { signal?: AbortSignal; expectedBytes?: number | null; onProgress?: (fraction: number) => void; stallMs?: number } = {}): Promise<Blob> {
  const stop = new AbortController();
  const cancel = () => stop.abort();
  if (opts.signal?.aborted) cancel();
  opts.signal?.addEventListener("abort", cancel);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const alive = () => { clearTimeout(timer); timer = setTimeout(cancel, opts.stallMs ?? FETCH_STALL_MS); };
  try {
    alive();
    const r = await fetch(url, { signal: stop.signal });
    if (!r.ok) throw new Error(`http_${r.status}`);
    if (!r.body) return await r.blob();
    const total = Number(r.headers.get("content-length")) || opts.expectedBytes || 0;
    const reader = r.body.getReader();
    const parts: BlobPart[] = [];
    let got = 0;
    for (;;) {
      alive();
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.byteLength;
      if (total) opts.onProgress?.(Math.min(1, got / total));
    }
    return new Blob(parts, { type: "video/mp4" });
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", cancel);
  }
}

/** Has the picture or sound changed since this export? A Worker that sends no fingerprint leaves only the version. */
export function exportIsStale(e: { renderKey?: string | null; docVersion: number; ratio?: Ratio | undefined }, keyNow: ((ratio?: Ratio) => string) | undefined, savedVersion: number | null): boolean {
  if (e.renderKey && keyNow) return e.renderKey !== keyNow(e.ratio);
  return savedVersion !== null && e.docVersion < savedVersion;
}

/** The app each choice is posted in, and the few things the screen says differently for it. */
export const APPS: Record<PostPlatform, { tab: string; app: string; coverNote: string; gridCrop: boolean }> = {
  tiktok: { tab: "TikTok", app: "TikTok", gridCrop: true, coverNote: "The shaded parts are usually cut off in a profile grid. TikTok may not accept a separate picture: then pick the same moment there." },
  reels: { tab: "Reels", app: "Instagram", gridCrop: true, coverNote: "The shaded parts are usually cut off in the Instagram profile grid. If Instagram will not take this picture, pick the same moment there." },
  shorts: { tab: "Shorts", app: "YouTube", gridCrop: false, coverNote: "A custom thumbnail for a Short needs YouTube Studio on a computer and a verified account. Without that, pick the same moment in YouTube if it lets you." },
};

/** The checks that depend only on the project: they lay out every caption, so work them out once, not per keystroke. */
export function postProjectChecks(project: Project, platform: PostPlatform): Check[] {
  // The video is 9:16, whatever shape the editor is showing.
  const template = resolveTemplate(brandedStyle(project, styleForRatio(project.captionStyle, "9:16")));
  const zone = zoneById(platform)!;
  const captions = deriveCaptions(project, captionOptionsOf(template));
  const worst = worstBlock(makeMeasure(template), captions, { width: 1080, height: 1920 }, template);
  const left = suggestCleanup(project);
  const timeMap = createTimeMap(project);
  return preflight({
    fillersLeft: left.filter((x) => x.kind === "filler").length,
    pausesLeft: left.filter((x) => x.kind === "pause").length,
    durationMs: timeMap.duration + endCardMs(project),
    lateCuts: lateCuts(project, timeMap),
    blankEndCardMs: blankEndCardMs(project.brand),
    platforms: [{ id: zone.id, label: zone.label, maxSeconds: zone.maxSeconds ?? null, captionsTouch: worst ? touchesZone(zone, ownBox(template), worst, template) : null }],
    captionsCut: worst?.broken === true,
    missingLetters: projectMissingLetters(project, captions, template),
  });
}

type PostDetails = Pick<Publish, "title" | "caption" | "hashtags">;
const check = (id: string, label: string, problem: string | null, fine: string): Check =>
  ({ id, label, status: problem === null ? "pass" : "fail", detail: problem ?? fine });

/** The checks of the words: one for TikTok and Reels, the title and the description for Shorts. */
export function postTextChecks(platform: PostPlatform, publish: PostDetails): Check[] {
  const { body, leftOut, tags } = platformText(platform, publish);
  if (platform === "shorts") {
    const limit = PLATFORM_TEXT.shorts;
    const title = publish.title.trim();
    const bytes = new TextEncoder().encode(body).length;
    return [
      check("title", "Title",
        !title ? "YouTube asks for a title."
          : title.length > limit.titleChars ? `${title.length - limit.titleChars} characters over ${limit.titleChars}.`
            : /[<>]/.test(title) ? "YouTube does not take < or > in a title." : null,
        `${title.length} of ${limit.titleChars} characters.`),
      check("text", "Description",
        /[<>]/.test(body) ? "YouTube does not take < or > in a description."
          : bytes > limit.descriptionBytes ? `${bytes - limit.descriptionBytes} bytes over ${limit.descriptionBytes}.`
            : tags > limit.hashtags ? `More than ${limit.hashtags} hashtags: YouTube then ignores all of them.` : null,
        body ? `${bytes} of ${limit.descriptionBytes} bytes.` : "None. YouTube does not require one."),
    ];
  }
  const limit = PLATFORM_TEXT[platform];
  return [check("text", "Post text",
    !body ? "No caption or hashtags yet."
      : body.length > limit.postChars ? `${body.length - limit.postChars} characters over ${limit.postChars}.`
        : tags > limit.hashtags ? `The caption itself has more than ${limit.hashtags} hashtags.` : null,
    `${body.length} of ${limit.postChars} characters.${leftOut.length ? ` ${leftOut.length} hashtag${leftOut.length === 1 ? " is" : "s are"} left out.` : ""}`)];
}

/** The whole list before posting: the video and the words, the project's checks, the sound. */
export function postChecks(i: { platform: PostPlatform; fromProject: readonly Check[]; publish: PostDetails; video: "none" | "current" | "stale"; loudness: ExportLoudness | null }): Check[] {
  const video = check("video", "Video exported",
    i.video === "current" ? null : i.video === "stale" ? "The video was made before your latest changes. Export again." : "Export the video first.",
    "The finished video matches the project.");
  return [video, ...postTextChecks(i.platform, i.publish), ...i.fromProject, loudnessCheck(i.video === "current" ? i.loudness : null)];
}

/** Lines of a cover title: as many words as fit on each. A single word wider than the line stays on its own. */
export function wrapTitle(measure: (s: string) => number, title: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of title.trim().split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && measure(next) > maxWidth) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** A word wider than the line is broken between characters (text written without spaces is one long "word"). */
export function breakWords(measure: (s: string) => number, title: string, maxWidth: number): string {
  return title.trim().split(/\s+/).filter(Boolean).map((word) => {
    if (measure(word) <= maxWidth) return word;
    const pieces: string[] = [""];
    for (const ch of graphemes(word)) { // never a letter from its vowel signs, or an emoji apart
      const last = pieces[pieces.length - 1]!;
      if (last && measure(last + ch) > maxWidth) pieces.push(ch); else pieces[pieces.length - 1] = last + ch;
    }
    return pieces.join(" ");
  }).join(" ");
}

/** `breakAt`: below this size the text is big enough to read on two lines, so a long word is broken rather than shrunk. */
const COVER = { size: 104, breakAt: 64, minSize: 40, maxLines: 4, width: 920, top: 300 } as const;

/** The title in the upper part of the cover, inside the middle 3:4 that profile grids show. Canvas is 1080x1920. */
export function drawCoverTitle(ctx: CanvasRenderingContext2D, title: string, family: string, weight: number, colors?: BrandColors): void {
  let size: number = COVER.size;
  let lines: string[] = [];
  for (;;) {
    ctx.font = `${weight} ${size}px ${fontList(family)}, sans-serif`;
    const measure = (s: string) => ctx.measureText(s).width;
    lines = wrapTitle(measure, size <= COVER.breakAt ? breakWords(measure, title, COVER.width) : title, COVER.width);
    const fits = lines.length <= COVER.maxLines && lines.every((l) => ctx.measureText(l).width <= COVER.width);
    if (fits || size <= COVER.minSize) break;
    size -= 8;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.round(size / 6);
  // The brand's colours, as on the captions. A text colour with no outline of its own gets whichever it reads on.
  const fill = colors?.text ?? (colors?.outline ? readableOn(colors.outline) : "#ffffff");
  // An outline the letters do not stand out from gives way, so the title can always be read.
  const outline = colors?.outline && contrastRatio(fill, colors.outline) >= 3 ? colors.outline : readableOn(fill);
  ctx.strokeStyle = outline;
  ctx.fillStyle = fill;
  // Too long even at the smallest size: say that there is more, rather than stopping mid-sentence.
  if (lines.length > COVER.maxLines) {
    let last = lines[COVER.maxLines - 1]!;
    while (last && ctx.measureText(`${last}…`).width > COVER.width) last = graphemes(last).slice(0, -1).join("");
    lines = [...lines.slice(0, COVER.maxLines - 1), `${last.trimEnd()}…`];
  }
  lines.forEach((l, i) => {
    const y = COVER.top + i * size * 1.15;
    ctx.strokeText(l, 540, y, COVER.width);
    ctx.fillText(l, 540, y, COVER.width);
  });
}

/** Whether this browser can hand an MP4 to another app (mostly phones). */
export function canShareVideo(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function" || typeof navigator.canShare !== "function") return false;
  try { return navigator.canShare({ files: [new File([new Uint8Array(1)], "a.mp4", { type: "video/mp4" })] }); } catch { return false; }
}
