// Session 8: wording and small helpers for the export panel (no React, so they can be tested alone).

import { COMMON_TEXT } from "./common-errors";

export type ExportStatus = "queued" | "running" | "done" | "failed";
export interface ExportView {
  id: string;
  status: ExportStatus;
  attempts: number;
  error: string | null;
  docVersion: number;
  /** Session 17. Absent from a Worker that predates it: that is 9:16. */
  ratio?: string;
  /** What this export is: a Hook lab opening (Session 24), "clip:<id>" for a saved clip, or null/absent for the timeline as it is. */
  opening?: string | null;
  durationMs: number | null;
  videoBytes: number | null;
  /** How far a running render is, when the renderer has said. */
  progress?: number | null;
  createdAt: string;
  finishedAt: string | null;
  /** Its files were cleared: a failed one can no longer be tried again. */
  expired?: boolean;
}

/** Every reason an export can fail or be refused, in words a person can act on. */
export const EXPORT_ERROR_TEXT: Record<string, string> = {
  font_missing: "A font used by the captions or a title has been removed. Choose another font, then export.",
  // from the renderer, stored on a failed export
  ffmpeg_failed: "Rendering failed. Try again; if it keeps failing, your video may use a format we cannot render.",
  input_failed: "One of your clips could not be read while rendering. Try again.",
  output_failed: "The finished video could not be saved. Try again.",
  storage_failed: "Storage did not respond. Try again.",
  unavailable: "We could not render this just now. Try again in a few minutes.",
  timeout: "Rendering took too long. Try a shorter project.",
  font_failed: "The caption font could not be loaded for rendering. This is a problem on our side; try again later.",
  plan_invalid: "The project could not be prepared for rendering. Try again; if it keeps failing, reload the page and export again.",
  plan_missing: "The project could not be prepared for rendering. Try again.",
  interrupted: "Rendering was interrupted. Try again.",
  cancelled: "Export cancelled.",
  // from the checks made before queuing, and while rendering
  empty: "There is nothing to export yet. Add a clip to the script first.",
  too_long: "The finished video would be longer than 15 minutes, which is the most we can render.",
  too_many_segments: "The script has too many separate pieces to render (more than 1500).",
  too_many_crop_keys: "The clips hold more crop positions than one video can be rendered with. Use Whole picture on some clips, or export a shorter part.",
  too_many_captions: "There are too many captions to render.",
  invalid_project: "This project has a problem that stops it from being rendered. Reload the page.",
  asset_not_ready: "One of your clips is not ready (still processing, or failed). Wait for it, or remove it.",
  sfx_too_long: "A sound effect file is longer than 10 seconds. Remove that effect.",
  // from the API
  no_document: "Nothing is saved yet. Edit the script first.",
  opening_in_clip: "A saved clip is on the timeline. Press Use on the opening, then export the clip.",
  clip_unavailable: "That saved clip is not in the saved project, or its words are gone.",
  document_changed: "The project changed since the page loaded. Reload the page, then export again.",
  already_running: "An export of this project is already running.",
  daily_limit: "You have reached today's export limit. Try again tomorrow.",
  not_failed: "That export is not in a failed state.",
  not_ready: "That export is not finished yet.",
  files_removed: "The files of this video were removed.",
  storage_quota: "There is not enough storage left for this. Delete finished videos, clips or projects to make room.",
  still_running: "That export is still running. Cancel it first.",
  rate_limited: "Too many requests. Wait a minute and try again.",
  export_expired: "That export is too old to try again. Start a new one.",
  not_running: "That export has already finished.",
  network: "Network error. Check your connection and try again.",
};
export const explainExport = (code: string | null | undefined): string => (code && (EXPORT_ERROR_TEXT[code] || COMMON_TEXT[code])) || "Something went wrong with the export. Try again.";

export const isLive = (e: Pick<ExportView, "status"> | undefined | null): boolean => !!e && (e.status === "queued" || e.status === "running");

/** A finished video whose files are gone (deleted, or replaced) is no longer one to show. */
export const isListed = (e: Pick<ExportView, "status" | "expired">): boolean => !(e.status === "done" && e.expired);

/** The value an export of a saved clip carries in `opening`. */
export const clipKind = (id: string): `clip:${string}` => `clip:${id}`;

/** One line saying where an export stands. */
export function statusText(e: ExportView): string {
  switch (e.status) {
    case "queued": return e.attempts > 0 ? "That attempt did not work. Trying again…" : "Waiting for a free renderer…";
    case "running": return `${e.attempts > 1 ? "Rendering again…" : "Rendering your video. This can take a few minutes."}${typeof e.progress === "number" ? ` ${e.progress}% done.` : ""}`;
    case "done": return `Your video is ready${e.durationMs !== null ? ` (${(e.durationMs / 1000).toFixed(1)} s${e.videoBytes !== null ? `, ${formatBytes(e.videoBytes)}` : ""})` : ""}.`;
    // Once its files are cleared there is nothing left to try again, so it must not say to.
    case "failed": return e.expired ? "That export did not finish, and it is too old to try again. Start a new one." : explainExport(e.error);
  }
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
