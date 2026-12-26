"use client";
import { config } from "./config";
import { supabase } from "./supabase";

export class ApiError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

async function token(): Promise<string> {
  const { data } = await supabase().auth.getSession();
  if (!data.session) throw new ApiError(401, "unauthorized");
  return data.session.access_token;
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${config.apiUrl}${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, json.error ?? "error");
  return json;
}

/** PUT the file straight to R2 with the signed URL, reporting progress. */
export function putFile(url: string, file: File, headers: Record<string, string>, onProgress: (f: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new ApiError(x.status, "upload_failed")));
    x.onerror = () => reject(new ApiError(0, "network"));
    x.send(file);
  });
}

export const ERROR_TEXT: Record<string, string> = {
  unsupported_extension: "Use an MP4, MOV or WebM file.",
  unsupported_content_type: "Use an MP4, MOV or WebM file.",
  too_large: "That file is over the 2 GB limit.",
  storage_quota: "You have used all your storage. Delete clips or projects to make room.",
  too_many_assets: "This project has reached its clip limit.",
  not_video: "That file is not a video we can read.",
  no_video_stream: "That file has no video track.",
  too_long: "Clips can be at most 10 minutes.",
  too_big_dimensions: "That video is larger than 4096 pixels on a side.",
  probe_failed: "We could not read that file.",
  ffmpeg_failed: "Processing failed.",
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
  transcribe_unavailable: "The transcription service is unavailable. Try again later.",
  already_transcribed: "This clip is already transcribed.",
  not_ready: "This clip is still being prepared. Try again in a moment.",
  network: "Network error. Check your connection and try again.",
  daily_limit: "You have reached today's limit for this. Try again tomorrow.",
  project_full: "This project has no room for another transcript. Remove a video's script (Script tab), or start a new project.",
  asset_in_use: "This file is used in the project. Remove it from the timeline, music or sounds first.",
  auth_unavailable: "Sign-in cannot be checked right now. Try again in a moment.",
  conflict: "The project changed in another tab. Reload and try again.",
};
export const explain = (code: string) => ERROR_TEXT[code] ?? "Something went wrong. Try again.";
