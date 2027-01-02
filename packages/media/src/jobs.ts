import type { SoundTrack } from "./audio";
export type JobKind = "process_media" | "transcribe" | "faces";
export type JobStatus = "queued" | "running" | "done" | "failed";

/** Queue message for a media or transcription job. Carries ids only; the consumer re-reads everything from the database. */
export interface JobMessage {
  jobId: string;
  /** Asking again after a container that was still working: not a new attempt. */
  cont?: true;
  /** Which attempt is being continued, so that a late message cannot drive a newer one. */
  attempt?: number;
  /** How many times this attempt's wait has been passed on: a second copy of a message is recognised by it. */
  hop?: number;
  /** The container's finished answer, when storage or the database could not take it: record it, do not redo the work. */
  answer?: KeptAnswer;
}
/** The answer of any kind of container work, good or bad. */
export type KeptAnswer = RunResult | FacesRunResult | ExportRunResult;
/** Queue message for an export (Session 8). */
export interface ExportMessage {
  exportId: string;
  cont?: true;
  attempt?: number;
  hop?: number;
  answer?: KeptAnswer;
}
export type QueueMessage = JobMessage | ExportMessage;
export const isExportMessage = (m: QueueMessage): m is ExportMessage => "exportId" in m;

/** What the Worker sends to the container for one job. No credentials, no URLs. */
export interface RunRequest {
  jobId: string;
  prefix: string; // u/<user>/<project>/<asset>/
  originalKey: string;
  /** Session 13. Absent = a video clip. A music file gets no proxy, only a playable audio copy and a waveform. */
  kind?: "video" | "audio";
  /** The sound track the person chose (position among the file's sound tracks). Absent = the first that is not silent. */
  soundTrack?: number;
}

/** Failures of the machinery rather than of the file: the file is kept and the person may try again. */
export const TRANSIENT_JOB_ERRORS: readonly JobError[] = ["ffmpeg_failed", "storage_failed", "output_failed", "timeout", "unavailable"];

/** The container is still working: ask again. No job may hold one queue invocation open for longer than Cloudflare allows. */
export interface Pending { pending: true }
/** The container could not be started (no room, say): nothing has touched the file. */
export interface Unstarted { unstarted: true }
export const isUnstarted = (r: unknown): r is Unstarted => typeof r === "object" && r !== null && (r as { unstarted?: unknown }).unstarted === true;
export const isPending = (r: unknown): r is Pending => typeof r === "object" && r !== null && (r as { pending?: unknown }).pending === true;

/** `cut_short`: less could be read than the file says it holds. `damaged`: parts of it did not decode. */
export type MediaWarning = "cut_short" | "damaged";

export interface MediaInfo {
  durationMs: number;
  width: number; // after rotation is applied
  height: number;
  fps: number;
  hasAudio: boolean;
  rotation: number;
  videoCodec: string;
  audioCodec: string | null;
  hdr?: "arib-std-b67" | "smpte2084" | null;
  /** The clip was made, but part of the file could not be read. */
  warning?: MediaWarning;
  /** The file's sound tracks, when there is more than one to choose from, and the one that was used. */
  soundTracks?: SoundTrack[];
  soundUsed?: number;
}

export type RunResult =
  | { ok: true; info: MediaInfo; outputs: { proxyKey: string | null; audioKey: string | null; waveformKey: string | null } }
  | { ok: false; error: JobError };

export type JobError =
  | "probe_failed"
  | "not_video"
  | "not_audio" // a music file that is not an audio file we accept (or has a picture track)
  | "no_audio_stream"
  | "no_video_stream"
  | "unsupported_codec" // FFmpeg has no decoder for the picture or for any of the sound
  | "too_long"
  | "too_big_dimensions"
  | "unavailable" // our side: no container could be started, or contact with it was lost
  | "ffmpeg_failed"
  | "timeout"
  | "output_failed"
  | "storage_failed" // the original could not be fetched: may pass
  | "upload_missing"; // the original is not in storage

/** Languages the transcription picker offers. The provider takes more; we add them when they are tested on real clips. */
export const TRANSCRIBE_LANGUAGES = ["en", "sw"] as const;
export type TranscribeLanguage = (typeof TRANSCRIBE_LANGUAGES)[number];

/** Stored on the job row; the queue message carries only the job id. */
export interface TranscribeParams {
  /** null: let the provider detect the language. */
  mainLanguage: TranscribeLanguage | null;
  /** Other languages the speaker may use. */
  secondaryLanguages: TranscribeLanguage[];
  /** Transcribe again, and put the new transcript in place of the old one. */
  replace?: true;
  /** Set by the server when the person chose a sound track: an answer for one track is not used for another. */
  soundTrack?: number;
}

export type TranscribeParamsCheck = { ok: true; params: TranscribeParams } | { ok: false };

const isLang = (v: unknown): v is TranscribeLanguage => typeof v === "string" && (TRANSCRIBE_LANGUAGES as readonly string[]).includes(v);

/** Validate the request body of POST /api/assets/:id/transcribe. An empty body means "detect, no secondary". */
export function checkTranscribeParams(body: unknown): TranscribeParamsCheck {
  if (body === undefined || body === null) return { ok: true, params: { mainLanguage: null, secondaryLanguages: [] } };
  if (typeof body !== "object" || Array.isArray(body)) return { ok: false };
  const b = body as { mainLanguage?: unknown; secondaryLanguages?: unknown; replace?: unknown };
  if (b.replace !== undefined && typeof b.replace !== "boolean") return { ok: false };
  const main = b.mainLanguage ?? null;
  if (main !== null && !isLang(main)) return { ok: false };
  const sec = b.secondaryLanguages ?? [];
  if (!Array.isArray(sec) || sec.length > 8 || !sec.every(isLang)) return { ok: false };
  const secondaryLanguages = [...new Set(sec)].filter((l) => l !== main);
  return { ok: true, params: { mainLanguage: main, secondaryLanguages, ...(b.replace === true ? { replace: true as const } : {}) } };
}

/** Why a transcription job failed. Stored in jobs.error; the web app turns each into a sentence. */
export type TranscribeError =
  | "not_ready" // the asset is not processed yet
  | "no_audio" // the clip has no audio track
  | "audio_missing" // the processed audio file is not in storage
  | "audio_too_big"
  | "no_speech" // the provider found no words
  | "transcribe_auth" // our key was refused: the owner must fix it
  | "transcribe_rejected" // the provider refused this audio
  | "transcribe_bad_response"
  | "transcribe_timeout" // no answer in time: not tried again by itself, because each try may be billed
  | "transcribe_quota" // our account with the provider is out of credit
  | "transcribe_interrupted" // the worker stopped while the provider was working: not sent again by itself
  | "transcribe_stopped" // the job died before it reached the provider, on every attempt
  | "transcribe_unavailable" // provider down, rate limited or unreachable, after all retries
  | "storage_failed";

// ---- Session 8: export ----

/** What the Worker sends to the container for one export. No credentials, no URLs, no project data: the plan is read from storage. */
export interface ExportRequest {
  exportId: string;
  prefix: string; // u/<user>/<project>/exports/<export>/
  planKey: string;
  /** One entry per asset the plan reads. The gate lets the container read exactly these keys. */
  inputs: Array<{ assetId: string; key: string; soundTrack?: number }>;
  /** Uploaded fonts the captions or titles use. */
  fonts?: Array<{ id: string; key: string }>;
}

export interface ExportInfo { durationMs: number; frames: number; bytes: number }

export type ExportRunResult =
  | { ok: true; info: ExportInfo; outputs: { videoKey: string } }
  | { ok: false; error: ExportError };

/** Why an export failed. Stored in exports.error; the web app turns each into a sentence. */
export type ExportError =
  | "plan_missing"
  | "plan_invalid" // the plan in storage is damaged
  | "input_failed" // an original could not be fetched or read
  | "font_failed"
  | "unavailable" // our side: no container could be started, or contact with it was lost
  | "ffmpeg_failed"
  | "timeout"
  | "output_failed"
  | "empty" // nothing on the timeline
  | "too_long"
  | "too_many_segments"
  | "too_many_crop_keys"
  | "too_many_captions"
  | "invalid_project"
  | "asset_not_ready" // a clip used by the project is gone or not processed
  | "interrupted" // the run stopped without an answer (lost container, database or queue trouble)
  | "cancelled"
  | "storage_failed";

// ---- Session 14: faces (for Auto-reframe) ----

/** What the Worker sends to the container for one face-finding job. No credentials, no URLs. */
export interface FacesRequest {
  jobId: string;
  prefix: string; // u/<user>/<project>/<asset>/
  /** The 720p proxy the browser plays. The container reads exactly this key and writes exactly `keys.faces(prefix)`. */
  proxyKey: string;
  /** Time between analysed frames (ms), from core's `faceSampleMs`. */
  sampleMs: number;
  durationMs: number;
  /** Search only these parts of the source, [start, end] in ms, sorted and apart. Absent = all of it. */
  ranges?: Array<[number, number]>;
}
export interface FacesInfo { frames: number; framesWithFace: number; width: number; height: number; detector: string }
export type FacesRunResult =
  | { ok: true; info: FacesInfo; outputs: { facesKey: string } }
  | { ok: false; error: FacesError };

/** Why a face-finding job failed. Stored in jobs.error; the web app turns each into a sentence. */
export type FacesError =
  | "not_ready" // the clip is not processed yet
  | "not_video"
  | "proxy_missing"
  | "bad_request"
  | "unavailable" // our side: no container could be started, or contact with it was lost
  | "ffmpeg_failed"
  | "detector_failed"
  | "timeout"
  | "output_failed"
  | "storage_failed";

/** A process_media job that makes a ready clip again from another of its sound tracks. */
export interface SoundChangeParams { soundTrack: number }
