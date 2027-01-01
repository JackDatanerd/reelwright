/** Upload and processing limits. Single source of truth for web, workers and media-worker. */
export const LIMITS = {
  maxUploadBytes: 5 * 1024 * 1024 * 1024, // 5 GB per clip
  maxDurationSec: 2 * 60 * 60, // 2 hours: a long recording to cut clips from
  maxMomentSearchesPerDay: 20,
  maxUserStorageBytes: 20 * 1024 * 1024 * 1024, // 20 GB per user
  maxAssetsPerProject: 50,
  maxProjectsPerUser: 100,
  presignTtlSec: 15 * 60, // upload URL lifetime
  uploadPartBytes: 8 * 1024 * 1024, // every part but the last (R2 needs at least 5 MiB, all the same size)
  maxPartsPerRequest: 16, // signed part links handed out at a time
  playbackTtlSec: 60 * 60, // playback URL lifetime
  /** Storage set aside for each second of a 1080 x 1920 export while it is being made (8 Mbit/s, above what CRF 18 gives speech video). */
  exportBytesPerSec: 1_000_000,
  maxWidth: 4096,
  maxHeight: 4096,
  /** One FFmpeg run (one whole export) in the container. It may outlast a queue delivery: see jobWaitSec. */
  ffmpegTimeoutSec: 30 * 60,
  /**
   * How long one queue delivery waits for the container before handing over to the next. Short, so that a long render
   * does not hold a consumer slot that other work is waiting for, nor keep its own next message queued past the lease.
   */
  jobWaitSec: 20,
  /** Containers working at once: all users, and one user. Keep the first within the Cloudflare account's limits. */
  maxContainers: 20,
  maxContainersPerUser: 3,
  /** Times a container may fail to start before the work is given up (at least 15 minutes of waiting). */
  maxStartRefusals: 30,
  /** Seconds before work that is waiting for a container asks again. */
  startAgainSec: 30,
  /** One attempt of a job or export, across all its deliveries. Long enough to process a two-hour recording. */
  maxJobSec: 4 * 60 * 60,
  /** A "running" row older than this has no consumer left (15-minute limit plus a margin). */
  runningLeaseSec: 16 * 60,
  /** Daily limits per user (rolling 24 hours) for work that costs money. */
  maxTranscribeMsPerDay: 240 * 60 * 1000,
  /**
   * Audio a user may lose in a day to paid calls that gave nothing back (too late, unreadable, interrupted, not
   * stored). Those minutes are returned to the allowance above, so this is what stops the same money going round again.
   */
  maxLostTranscribeMsPerDay: 120 * 60 * 1000,
  maxFaceRunsPerDay: 40,
  maxExportsPerDay: 40,
  maxMediaRetriesPerDay: 20,
  /** The Worker reads the whole audio file into memory to send it to the transcriber. */
  maxTranscribeAudioBytes: 40 * 1024 * 1024,
  /** Bodies of PUT /document are refused above this before parsing (matches DOCUMENT_LIMITS.maxBytes plus the envelope). */
  maxDocumentBodyBytes: 8_400_000,
  /** Session 25: in 24 hours, the commands one user may send, and separately the recordings they may have written down. */
  maxCommandsPerDay: 50,
  /** Session 25: a spoken command (the browser stops at 15 s). */
  maxVoiceBytes: 400_000,
  /** What a spoken command takes from the voice allowance before it is sent, and the longest that is accepted. */
  voiceReserveMs: 20_000,
  maxVoiceMsPerDay: 50 * 20_000,
} as const;

/** How long the first processing of an upload may take: a long recording gets one and a half times its own length. */
export const workTimeoutSec = (durationMs: number): number => Math.max(LIMITS.ffmpegTimeoutSec, Math.ceil((durationMs / 1000) * 1.5));

export const ALLOWED_EXTENSIONS = ["mp4", "mov", "webm", "mkv"] as const;
export const ALLOWED_CONTENT_TYPES = ["video/mp4", "video/quicktime", "video/webm", "video/x-matroska", "video/matroska"] as const;

/** Session 13: a music file. The kind follows from the extension, never from a claim by the client. */
export type AssetKind = "video" | "audio";
export const AUDIO_LIMITS = {
  maxUploadBytes: 50 * 1024 * 1024,
  maxDurationSec: 10 * 60,
} as const;
export const ALLOWED_AUDIO_EXTENSIONS = ["mp3", "m4a", "wav", "ogg"] as const;
export const ALLOWED_AUDIO_CONTENT_TYPES = [
  "audio/mpeg", "audio/mp3", "audio/mp4", "audio/x-m4a", "audio/m4a", "audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave", "audio/ogg", "application/ogg",
] as const;

export function kindOfExt(ext: string): AssetKind | null {
  if ((ALLOWED_EXTENSIONS as readonly string[]).includes(ext)) return "video";
  if ((ALLOWED_AUDIO_EXTENSIONS as readonly string[]).includes(ext)) return "audio";
  return null;
}

export type UploadCheck = { ok: true; ext: string; contentType: string; kind: AssetKind } | { ok: false; reason: string };

/** Validate what the client claims before issuing a signed URL. Content is re-checked by ffprobe. */
export function checkUploadRequest(filename: string, contentType: string, size: number): UploadCheck {
  const ext = filename.includes(".") ? filename.split(".").pop()!.toLowerCase() : "";
  const kind = kindOfExt(ext);
  if (kind === null) return { ok: false, reason: "unsupported_extension" };
  const ct = contentType.toLowerCase();
  const types: readonly string[] = kind === "video" ? ALLOWED_CONTENT_TYPES : ALLOWED_AUDIO_CONTENT_TYPES;
  if (!types.includes(ct)) return { ok: false, reason: "unsupported_content_type" };
  if (!Number.isInteger(size) || size <= 0) return { ok: false, reason: "bad_size" };
  if (size > (kind === "video" ? LIMITS.maxUploadBytes : AUDIO_LIMITS.maxUploadBytes)) return { ok: false, reason: "too_large" };
  return { ok: true, ext, contentType: ct, kind };
}

/**
 * Encoders and recorders pad by some milliseconds: a file of exactly the limit is not "too long". Used by the early
 * check on the header and by the check on what actually decoded, which must agree.
 */
export const DURATION_TOLERANCE_MS = 500;
