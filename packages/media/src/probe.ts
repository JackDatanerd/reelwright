import { AUDIO_LIMITS, DURATION_TOLERANCE_MS, LIMITS } from "./limits";
import type { JobError, MediaInfo } from "./jobs";
import type { HdrTransfer, SourceMatrix } from "./ffmpeg";
import { decodable } from "./audio";

interface Stream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  sample_aspect_ratio?: string;
  color_transfer?: string;
  disposition?: { attached_pic?: number };
  tags?: { rotate?: string; DURATION?: string };
  side_data_list?: { rotation?: number }[];
}

const ALLOWED_DEMUXERS = ["mov", "mp4", "matroska", "webm"];

function parseRate(r: string | undefined): number {
  if (!r) return 0;
  const [n, d] = r.split("/").map(Number);
  if (!n || !d) return 0;
  return n / d;
}

const saneFps = (n: number): number => (n > 480 ? 30 : n);

function rotationOf(s: Stream): number {
  const side = s.side_data_list?.find((x) => typeof x.rotation === "number")?.rotation;
  const raw = side ?? (s.tags?.rotate !== undefined ? Number(s.tags.rotate) : 0);
  if (!Number.isFinite(raw)) return 0;
  return ((Math.round(raw / 90) * 90) % 360 + 360) % 360;
}

/** Width of one stored pixel relative to its height ("4:3"); 1 when unknown. */
function pixelAspect(s: Stream): number {
  const [n, d] = (s.sample_aspect_ratio ?? "").split(":").map(Number);
  return n && d && n > 0 && d > 0 ? n / d : 1;
}

const hdrOf = (s: Stream): HdrTransfer | null => (s.color_transfer === "arib-std-b67" || s.color_transfer === "smpte2084" ? s.color_transfer : null);

/**
 * The length the header claims, in seconds; 0 when it claims none (browser recordings) or nonsense.
 * A file whose clock does not start at zero (a piece cut out of a longer recording) reports for the whole file the
 * time at which it ENDS, so the time it starts at is taken off. A stream's own duration is already a length.
 */
function headerSeconds(format: { duration?: string; start_time?: string } | undefined, stream: string | undefined): number {
  const start = Number(format?.start_time ?? 0);
  const n = format?.duration !== undefined ? Number(format.duration) - (start > 0 ? start : 0) : Number(stream ?? NaN);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Whether a claimed length is over a limit given in whole seconds. */
const overLimit = (seconds: number, limitSec: number): boolean => seconds * 1000 > limitSec * 1000 + DURATION_TOLERANCE_MS;

const clock = (t: string | undefined): number => {
  const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(t ?? "");
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : NaN;
};

/**
 * How long the header says the picture and sound go on (ms). Only what the clip is made from counts: the picture and
 * the sound track that is used (`soundIndex`, among the file's sound tracks; null = none). A subtitle or a second sound
 * track can run past both without anything being missing. MP4 gives each stream a length; Matroska a DURATION tag, which
 * is the time it ENDS. Falls back to `fallbackMs`.
 */
export function claimedMediaMs(json: unknown, fallbackMs: number, soundIndex: number | null = 0): number {
  const j = json as { streams?: Stream[]; format?: { start_time?: string } } | null;
  const start = Math.max(0, Number(j?.format?.start_time ?? 0) || 0);
  const streams = j?.streams ?? [];
  const picture = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const sound = soundIndex === null ? undefined : streams.filter((s) => s.codec_type === "audio")[soundIndex];
  let longest = 0;
  for (const s of [picture, sound]) {
    if (!s) continue;
    const own = s.duration !== undefined ? Number(s.duration) : clock(s.tags?.DURATION) - start;
    if (Number.isFinite(own) && own > longest) longest = own;
  }
  return longest > 0 ? Math.round(longest * 1000) : fallbackMs;
}

/**
 * Parse `ffprobe -print_format json -show_streams -show_format` output.
 * Display rotation: ffprobe reports the matrix rotation as negative for clockwise
 * phone clips; only multiples of 90 matter here, and 90/270 swap width and height.
 * Width and height are the DISPLAY size (pixel aspect applied).
 *
 * `durationMs` is only what the header claims (0 = it says nothing). The header is not trusted: the media worker
 * measures the decoded file and that number is the one stored. The early `too_long` here just saves the work.
 */
export function parseProbe(json: unknown): { ok: true; info: MediaInfo } | { ok: false; error: JobError } {
  if (typeof json !== "object" || json === null) return { ok: false, error: "probe_failed" };
  const j = json as { streams?: Stream[]; format?: { duration?: string; start_time?: string; format_name?: string } };
  if (!Array.isArray(j.streams)) return { ok: false, error: "probe_failed" };
  // Only the containers we accept; blocks playlists, concat scripts and exotic demuxers.
  const names = (j.format?.format_name ?? "").split(",");
  if (!names.some((n) => ALLOWED_DEMUXERS.includes(n))) return { ok: false, error: "not_video" };
  const v = j.streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!v || !v.width || !v.height) return { ok: false, error: "no_video_stream" };
  const sounds = j.streams.filter((s) => s.codec_type === "audio");
  const a = sounds.find((s) => decodable(s.codec_name));
  // A format FFmpeg cannot open (some raw and pro camera codecs) fails the same way every time: say so at once.
  if (!decodable(v.codec_name) || (sounds.length > 0 && !a)) return { ok: false, error: "unsupported_codec" };
  const rotation = rotationOf(v);
  const swap = rotation === 90 || rotation === 270;
  const durSec = headerSeconds(j.format, v.duration);
  const shown = Math.max(1, Math.round(v.width * pixelAspect(v)));
  const width = swap ? v.height : shown;
  const height = swap ? shown : v.height;
  if (width > LIMITS.maxWidth || height > LIMITS.maxHeight) return { ok: false, error: "too_big_dimensions" };
  if (overLimit(durSec, LIMITS.maxDurationSec)) return { ok: false, error: "too_long" };
  return {
    ok: true,
    info: {
      durationMs: Math.round(durSec * 1000),
      width,
      height,
      // A browser recording can report its clock rate (1000) as the frame rate.
      fps: Math.round(saneFps(parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate)) * 1000) / 1000,
      hasAudio: !!a,
      rotation,
      videoCodec: v.codec_name!,
      audioCodec: a?.codec_name ?? null,
      hdr: hdrOf(v),
    },
  };
}

/**
 * What the picture's colours need to become BT.709. A file that does not say is read the way players read it: BT.601 when
 * it is standard definition (up to 576 on the short side and under 1280 on the long one), BT.709 otherwise.
 */
export function sourceMatrix(json: unknown): SourceMatrix | null {
  const streams = (json as { streams?: Array<{ codec_type?: string; color_space?: string; pix_fmt?: string; width?: number; height?: number; disposition?: { attached_pic?: number } }> } | null)?.streams;
  const v = Array.isArray(streams) ? streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic) : undefined;
  if (!v) return null;
  if (v.color_space === "gbr" || /^(rgb|bgr|gbr|argb|abgr|0rgb|0bgr|pal8)/.test(v.pix_fmt ?? "")) return "rgb";
  if (v.color_space === "bt470bg" || v.color_space === "smpte170m") return "bt601";
  if (v.color_space !== undefined && v.color_space !== "unknown") return null;
  const short = Math.min(v.width ?? 0, v.height ?? 0);
  return short > 0 && short <= 576 && Math.max(v.width ?? 0, v.height ?? 0) < 1280 ? "bt601" : null;
}

const ALLOWED_AUDIO_DEMUXERS = ["mp3", "mov", "mp4", "m4a", "wav", "ogg"];

/**
 * Session 13: a music file. Only the audio containers we accept; a file with a moving picture is a video, not music.
 * (A cover picture inside an mp3 or m4a is fine: it is marked as an attached picture.)
 */
export function parseAudioProbe(json: unknown): { ok: true; info: MediaInfo } | { ok: false; error: JobError } {
  if (typeof json !== "object" || json === null) return { ok: false, error: "probe_failed" };
  const j = json as { streams?: Stream[]; format?: { duration?: string; start_time?: string; format_name?: string } };
  if (!Array.isArray(j.streams)) return { ok: false, error: "probe_failed" };
  const names = (j.format?.format_name ?? "").split(",");
  if (!names.some((n) => ALLOWED_AUDIO_DEMUXERS.includes(n))) return { ok: false, error: "not_audio" };
  if (j.streams.some((s) => s.codec_type === "video" && !s.disposition?.attached_pic)) return { ok: false, error: "not_audio" };
  const sounds = j.streams.filter((s) => s.codec_type === "audio");
  if (!sounds.length) return { ok: false, error: "no_audio_stream" };
  const a = sounds.find((s) => decodable(s.codec_name));
  if (!a) return { ok: false, error: "unsupported_codec" };
  const durSec = headerSeconds(j.format, a.duration);
  // An mp3 without a header for it gets a guess from the first frame's bit rate, which can be far off either way.
  if (!names.includes("mp3") && overLimit(durSec, AUDIO_LIMITS.maxDurationSec)) return { ok: false, error: "too_long" };
  return { ok: true, info: { durationMs: Math.round(durSec * 1000), width: 0, height: 0, fps: 0, hasAudio: true, rotation: 0, videoCodec: "none", audioCodec: a.codec_name ?? null } };
}
