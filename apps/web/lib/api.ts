"use client";
import { COMMON_TEXT } from "./common-errors";
import { config } from "./config";
import { supabase } from "./supabase";

export class ApiError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

type AuthProblem = { name?: string } | null | undefined;
/** The sign-in server could not be asked (no connection, or it failed). That is not being signed out. */
const unanswered = (e: AuthProblem) => e?.name === "AuthRetryableFetchError";

export type SignIn = { state: "in"; token: string } | { state: "out" } | { state: "unreachable" };

/** Where the sign-in stands. An expired one that cannot be renewed for lack of a connection is still there. */
export async function signInState(): Promise<SignIn> {
  const { data, error } = await supabase().auth.getSession();
  if (data.session) return { state: "in", token: data.session.access_token };
  return { state: unanswered(error) ? "unreachable" : "out" };
}

async function token(): Promise<string> {
  const s = await signInState();
  if (s.state === "in") return s.token;
  throw s.state === "out" ? new ApiError(401, "unauthorized") : new ApiError(0, "network");
}

export const REQUEST_TIMEOUT_MS = 60_000;

/**
 * One request to the Worker, signed in. It always ends: a request with no answer is given up on (autosave and polling
 * wait for each call). A sign-in the server refuses is renewed once and the request sent again.
 */
export async function send<T>(path: string, init: { method: string; contentType: string; body?: BodyInit; timeoutMs?: number }): Promise<T> {
  for (let again = false; ; again = true) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), init.timeoutMs ?? REQUEST_TIMEOUT_MS);
    let res: Response, json: unknown;
    try {
      res = await fetch(`${config.apiUrl}${path}`, {
        method: init.method,
        headers: { authorization: `Bearer ${await token()}`, "content-type": init.contentType },
        ...(init.body !== undefined ? { body: init.body } : {}),
        signal: stop.signal,
      });
      json = await res.json().catch(() => undefined);
    } catch (e) {
      throw e instanceof ApiError ? e : new ApiError(0, "network");
    } finally { clearTimeout(timer); }
    if (res.status === 401 && !again) {
      const renewed = await supabase().auth.refreshSession().catch(() => null);
      if (renewed?.data.session) continue;
      if (!renewed || unanswered(renewed.error)) throw new ApiError(0, "network");
    }
    if (!res.ok) throw new ApiError(res.status, (json as { error?: string } | undefined)?.error ?? "error");
    // A "success" that is not ours (a captive portal, a cut-off reply) must not count as done.
    if (typeof json !== "object" || json === null) throw new ApiError(502, "bad_response");
    return json as T;
  }
}

/** The slowest upload a large body is still given time for (bytes per millisecond: about 200 kbit/s). */
const SLOWEST_UPLOAD = 25;

/** `sized`: the time allowed grows with the body, so that a large one on a slow connection can get through. */
export function api<T>(path: string, init: { method?: string; body?: unknown; timeoutMs?: number; sized?: boolean } = {}): Promise<T> {
  const body = init.body !== undefined ? JSON.stringify(init.body) : undefined;
  const timeoutMs = init.sized ? (init.timeoutMs ?? REQUEST_TIMEOUT_MS) + Math.ceil((body?.length ?? 0) / SLOWEST_UPLOAD) : init.timeoutMs;
  return send<T>(path, {
    method: init.method ?? "GET", contentType: "application/json",
    ...(body !== undefined ? { body } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
}

/** A file served by the Worker itself, signed in like any other request. */
export async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${config.apiUrl}${path}`, { headers: { authorization: `Bearer ${await token()}` }, signal: stop.signal });
    if (!res.ok) throw new ApiError(res.status, res.status === 404 ? "not_found" : "error");
    return await res.arrayBuffer();
  } catch (e) {
    throw e instanceof ApiError ? e : new ApiError(0, "network");
  } finally { clearTimeout(timer); }
}

/** An upload that has not moved for this long is dead: give up, so it can be sent again. */
export const UPLOAD_STALL_MS = 90_000;

/** PUT a file, or one part of it, straight to R2 with the signed URL, reporting progress. */
export function putFile(url: string, file: Blob, headers: Record<string, string>, onProgress: (f: number) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ApiError(0, "cancelled"));
    const x = new XMLHttpRequest();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => x.abort(), UPLOAD_STALL_MS); };
    const abort = () => x.abort();
    const end = (then: () => void) => { clearTimeout(timer); signal?.removeEventListener("abort", abort); then(); };
    x.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => { alive(); if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => end(() => (x.status >= 200 && x.status < 300 ? resolve() : reject(new ApiError(x.status, "upload_failed"))));
    x.onerror = () => end(() => reject(new ApiError(0, "network")));
    x.onabort = () => end(() => reject(new ApiError(0, signal?.aborted ? "cancelled" : "network")));
    signal?.addEventListener("abort", abort);
    alive();
    x.send(file);
  });
}

export const ERROR_TEXT: Record<string, string> = {
  not_a_font: "That is not a TrueType or OpenType font file (.ttf or .otf).",
  too_many_fonts: "You have 20 fonts, which is the most. Remove one first.",
  too_many_presets: "You have 50 saved styles, which is the most. Remove one first.",
  font_missing: "A font used by the captions or a title has been removed. Choose another font, then export.",
  upload_failed: "Storage refused the upload. Try again.",
  upload_incomplete: "Part of the file did not arrive. Choose the same file again to send the rest.",
  not_failed: "That file is not in a failed state any more.",
  bad_size: "That file is empty.",
  not_uploading: "That upload has already finished. Reload the page.",
  not_retryable: "This failure was caused by the file, so trying again will not help. Delete it and upload it again.",
  not_a_clip: "That is not a video clip.",
  cancelled: "Upload cancelled.",
  upload_elsewhere: "This file is already being uploaded in another tab or on another device. Wait for it there; if it has stopped, choose the file again in a few minutes.",
  files_removed: "That file is no longer stored.",
  unsupported_extension: "Use an MP4, MOV, WebM or MKV file.",
  unsupported_content_type: "Use an MP4, MOV, WebM or MKV file.",
  asset_busy: "Something is still running on this clip. Try again when it has finished.",
  too_large: "That file is over the 5 GB limit.",
  storage_quota: "There is not enough storage left for this. Delete finished videos, clips or projects to make room.",
  too_many_assets: "This project has reached its clip limit.",
  not_video: "That file is not a video we can read.",
  no_video_stream: "That file has no video track.",
  too_long: "Videos can be at most 2 hours.",
  too_big_dimensions: "That video is larger than 4096 pixels on a side.",
  probe_failed: "We could not read that file.",
  ffmpeg_failed: "Processing failed.",
  unavailable: "We could not process this just now. Try again in a few minutes.",
  unsupported_codec: "This file uses a video or sound format we cannot read (some pro and raw camera formats). Save it as H.264 or HEVC with AAC sound and upload that.",
  timeout: "Processing took too long.",
  output_failed: "Processing failed.",
  size_mismatch: "The upload did not match the file size. Try again.",
  upload_missing: "The upload did not arrive. Try again.",
  no_audio: "This clip has no sound to transcribe.",
  no_speech: "No speech was found in this clip.",
  audio_missing: "The clip's audio is missing. Upload it again.",
  audio_too_big: "The clip's audio is too large to transcribe.",
  storage_failed: "Storage did not respond. Try again.",
  transcribe_auth: "Transcription is not set up correctly (the API key was refused).",
  transcribe_rejected: "The transcription service refused this audio.",
  transcribe_bad_response: "The transcription service sent a reply we could not read.",
  transcribe_stopped: "Transcription did not finish. Try again.",
  transcribe_unavailable: "The transcription service is unavailable. Try again later.",
  already_transcribed: "This clip is already transcribed.",
  same_languages: "It was already transcribed with these languages. Choose others above first.",
  transcribe_timeout: "The transcription service took too long. Trying again may be charged again.",
  transcribe_quota: "The transcription account is out of credit.",
  transcribe_interrupted: "Transcription was interrupted. Trying again may be charged again.",
  transcribe_failing: "Several transcriptions today failed after they may have been charged, so new ones are paused. Try again tomorrow.",
  not_ready: "This clip is still being prepared. Try again in a moment.",
  network: "Network error. Check your connection and try again.",
  daily_limit: "You have reached today's limit for this. Try again tomorrow.",
  project_full: "This project has no room for another transcript. Remove a video's script (Script tab), or start a new project.",
  asset_in_use: "This file is used in the project. Remove it from the timeline, music or sounds first.",
  bad_music_asset: "A music file is used as a video, or a video as music. Take it out and add it again.",
  bad_sfx_asset: "A sound effect uses a file that is not a sound file. Remove that sound and add it again.",
  asset_in_export: "An export that is still being made uses this file. Wait for it to finish, or cancel it, then try again.",
  auth_unavailable: "Sign-in cannot be checked right now. Try again in a moment.",
  conflict: "The project changed in another tab. Reload and try again.",
};
export const explain = (code: string) => ERROR_TEXT[code] ?? COMMON_TEXT[code] ?? "Something went wrong. Try again.";

/** A clip that was made although part of its file could not be read. */
const CLIP_WARNINGS: Record<string, string> = {
  cut_short: "This file holds less than it says it does, so the end may be missing. Check it, and upload it again if it is.",
  damaged: "Parts of this file are damaged and may look or sound wrong. Check it before you use it.",
};
export const clipWarning = (code: string | null | undefined): string => (code ? CLIP_WARNINGS[code] ?? "" : "");
