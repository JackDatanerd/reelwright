// Session 26: what the "Export for TikTok" screen works out. No React, so it can be tested alone.
import {
  PUBLISH_LIMITS, createTimeMap, deriveCaptions, loudnessCheck, postText, preflight, suggestCleanup,
  type Check, type ExportLoudness, type Project, type Publish,
} from "@reelwright/core";
import { captionOptionsOf, resolveTemplate, styleForRatio, zoneById } from "@reelwright/templates";
import { worstBlock } from "@reelwright/renderer";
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

/** Has the picture or sound changed since this export? A Worker that sends no fingerprint leaves only the version. */
export function exportIsStale(e: { renderKey?: string | null; docVersion: number }, keyNow: (() => string) | undefined, savedVersion: number | null): boolean {
  if (e.renderKey && keyNow) return e.renderKey !== keyNow();
  return savedVersion !== null && e.docVersion < savedVersion;
}

/** The checks that depend only on the project: they lay out every caption, so work them out once, not per keystroke. */
export function tiktokProjectChecks(project: Project): Check[] {
  // The video is 9:16, whatever shape the editor is showing.
  const template = resolveTemplate(styleForRatio(project.captionStyle, "9:16"));
  const zone = zoneById("tiktok")!;
  const worst = worstBlock(makeMeasure(template), deriveCaptions(project, captionOptionsOf(template)), { width: 1080, height: 1920 }, template);
  const left = suggestCleanup(project);
  return preflight({
    fillersLeft: left.filter((x) => x.kind === "filler").length,
    pausesLeft: left.filter((x) => x.kind === "pause").length,
    durationMs: createTimeMap(project).duration,
    platforms: [{ id: zone.id, label: zone.label, maxSeconds: zone.maxSeconds ?? null, captionsTouch: worst ? touchesZone(zone, ownBox(template), worst, template) : null }],
  });
}

/** The whole list before posting: the video and the post text, the project's checks, the sound. */
export function tiktokChecks(i: { fromProject: readonly Check[]; publish: Pick<Publish, "caption" | "hashtags">; video: "none" | "current" | "stale"; loudness: ExportLoudness | null }): Check[] {
  const video: Check = i.video === "current"
    ? { id: "video", label: "Video exported", status: "pass", detail: "The finished video matches the project." }
    : i.video === "stale"
      ? { id: "video", label: "Video exported", status: "fail", detail: "The video was made before your latest changes. Export again." }
      : { id: "video", label: "Video exported", status: "fail", detail: "Export the video first." };
  const length = postText(i.publish).length;
  const text: Check = length === 0
    ? { id: "text", label: "Post text", status: "fail", detail: "No caption or hashtags yet." }
    : length > PUBLISH_LIMITS.postChars
      ? { id: "text", label: "Post text", status: "fail", detail: `${length - PUBLISH_LIMITS.postChars} characters over ${PUBLISH_LIMITS.postChars}.` }
      : { id: "text", label: "Post text", status: "pass", detail: `${length} of ${PUBLISH_LIMITS.postChars} characters.` };
  return [video, text, ...i.fromProject, loudnessCheck(i.video === "current" ? i.loudness : null)];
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

const COVER = { size: 104, minSize: 40, maxLines: 4, width: 920, top: 300 } as const;

/** The title in the upper part of the cover, inside the middle 3:4 that profile grids show. Canvas is 1080x1920. */
export function drawCoverTitle(ctx: CanvasRenderingContext2D, title: string, family: string, weight: number): void {
  let size: number = COVER.size;
  let lines: string[] = [];
  for (;;) {
    ctx.font = `${weight} ${size}px "${family}", sans-serif`;
    lines = wrapTitle((s) => ctx.measureText(s).width, title, COVER.width);
    const fits = lines.length <= COVER.maxLines && lines.every((l) => ctx.measureText(l).width <= COVER.width);
    if (fits || size <= COVER.minSize) break;
    size -= 8;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.round(size / 6);
  ctx.strokeStyle = "#000";
  ctx.fillStyle = "#fff";
  lines.slice(0, COVER.maxLines).forEach((l, i) => {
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
