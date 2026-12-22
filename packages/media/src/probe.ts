import { AUDIO_LIMITS, LIMITS } from "./limits";
import type { JobError, MediaInfo } from "./jobs";

interface Stream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  disposition?: { attached_pic?: number };
  tags?: { rotate?: string };
  side_data_list?: { rotation?: number }[];
}

const ALLOWED_DEMUXERS = ["mov", "mp4", "matroska", "webm"];

function parseRate(r: string | undefined): number {
  if (!r) return 0;
  const [n, d] = r.split("/").map(Number);
  if (!n || !d) return 0;
  return n / d;
}

function rotationOf(s: Stream): number {
  const side = s.side_data_list?.find((x) => typeof x.rotation === "number")?.rotation;
  const raw = side ?? (s.tags?.rotate !== undefined ? Number(s.tags.rotate) : 0);
  if (!Number.isFinite(raw)) return 0;
  return ((Math.round(raw / 90) * 90) % 360 + 360) % 360;
}

/**
 * Parse `ffprobe -print_format json -show_streams -show_format` output.
 * Display rotation: ffprobe reports the matrix rotation as negative for clockwise
 * phone clips; only multiples of 90 matter here, and 90/270 swap width and height.
 */
export function parseProbe(json: unknown): { ok: true; info: MediaInfo } | { ok: false; error: JobError } {
  if (typeof json !== "object" || json === null) return { ok: false, error: "probe_failed" };
  const j = json as { streams?: Stream[]; format?: { duration?: string; format_name?: string } };
  if (!Array.isArray(j.streams)) return { ok: false, error: "probe_failed" };
  // Only the containers we accept; blocks playlists, concat scripts and exotic demuxers.
  const names = (j.format?.format_name ?? "").split(",");
  if (!names.some((n) => ALLOWED_DEMUXERS.includes(n))) return { ok: false, error: "not_video" };
  const v = j.streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!v || !v.width || !v.height) return { ok: false, error: "no_video_stream" };
  const a = j.streams.find((s) => s.codec_type === "audio");
  const rotation = rotationOf(v);
  const swap = rotation === 90 || rotation === 270;
  const durSec = Number(j.format?.duration ?? v.duration ?? NaN);
  if (!Number.isFinite(durSec) || durSec <= 0) return { ok: false, error: "probe_failed" };
  const width = swap ? v.height : v.width;
  const height = swap ? v.width : v.height;
  if (width > LIMITS.maxWidth || height > LIMITS.maxHeight) return { ok: false, error: "too_big_dimensions" };
  if (durSec > LIMITS.maxDurationSec) return { ok: false, error: "too_long" };
  return {
    ok: true,
    info: {
      durationMs: Math.round(durSec * 1000),
      width,
      height,
      fps: Math.round((parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate)) * 1000) / 1000,
      hasAudio: !!a,
      rotation,
      videoCodec: v.codec_name ?? "unknown",
      audioCodec: a?.codec_name ?? null,
    },
  };
}

const ALLOWED_AUDIO_DEMUXERS = ["mp3", "mov", "mp4", "m4a", "wav", "ogg"];

/**
 * Session 13: a music file. Only the audio containers we accept; a file with a moving picture is a video, not music.
 * (A cover picture inside an mp3 or m4a is fine: it is marked as an attached picture.)
 */
export function parseAudioProbe(json: unknown): { ok: true; info: MediaInfo } | { ok: false; error: JobError } {
  if (typeof json !== "object" || json === null) return { ok: false, error: "probe_failed" };
  const j = json as { streams?: Stream[]; format?: { duration?: string; format_name?: string } };
  if (!Array.isArray(j.streams)) return { ok: false, error: "probe_failed" };
  const names = (j.format?.format_name ?? "").split(",");
  if (!names.some((n) => ALLOWED_AUDIO_DEMUXERS.includes(n))) return { ok: false, error: "not_audio" };
  if (j.streams.some((s) => s.codec_type === "video" && !s.disposition?.attached_pic)) return { ok: false, error: "not_audio" };
  const a = j.streams.find((s) => s.codec_type === "audio");
  if (!a) return { ok: false, error: "no_audio_stream" };
  const durSec = Number(j.format?.duration ?? a.duration ?? NaN);
  if (!Number.isFinite(durSec) || durSec <= 0) return { ok: false, error: "probe_failed" };
  if (durSec > AUDIO_LIMITS.maxDurationSec) return { ok: false, error: "too_long" };
  return { ok: true, info: { durationMs: Math.round(durSec * 1000), width: 0, height: 0, fps: 0, hasAudio: true, rotation: 0, videoCodec: "none", audioCodec: a.codec_name ?? null } };
}
