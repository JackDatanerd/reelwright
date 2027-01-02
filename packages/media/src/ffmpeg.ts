/**
 * FFmpeg argument builders. Only fixed arguments plus validated numbers are used,
 * and file paths are fixed names inside the job directory. User-supplied text
 * (filenames, metadata) never reaches a command line.
 */
import { LIMITS } from "./limits";

export const PROXY_FPS = 30;
export const PROXY_HEIGHT = 720;
export const WAVEFORM_PEAKS_PER_SEC = 50;
export const WAVEFORM_RATE = 8000;

const COMMON = ["-nostdin", "-hide_banner", "-loglevel", "error", "-y"];
// -protocol_whitelist file blocks network and concat tricks even if a container is misconfigured.
const INPUT = (path: string) => ["-protocol_whitelist", "file", "-i", path];
/** The demuxers an upload may be read with. FFmpeg refuses every other one before it parses a byte of the file. */
export const SOURCE_FORMATS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,wav,ogg";
/** A file the user uploaded (as opposed to one we wrote ourselves). */
const SOURCE = (path: string) => ["-protocol_whitelist", "file", "-format_whitelist", SOURCE_FORMATS, "-i", path];

export function ffprobeArgs(path: string): string[] {
  return ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", SOURCE_FORMATS, "-print_format", "json", "-show_streams", "-show_format", path];
}

/**
 * Audio and video in one file need not start together, and a recording can have holes in its sound. Raw samples and a
 * single-stream file cannot carry either, so the silence is written out: sample 0 is always the start of the file.
 */
const audioFromZero = (rate: number): string => `aresample=${rate}:async=1:first_pts=0`;

/** Nothing is decoded past this, whatever the file's header claims. Just over the limit, so "too long" can be told apart. */
export const MAX_DECODE_SEC = LIMITS.maxDurationSec + 1;
const CAP = ["-t", String(MAX_DECODE_SEC)];

/** The transfer curve of an HDR source (HLG or PQ). */
export type HdrTransfer = "arib-std-b67" | "smpte2084";

/** HDR picture to ordinary BT.709, so phone HDR footage is not washed out. Needs zscale (libzimg) and even dimensions. */
export const tonemapFilter = (trc: HdrTransfer): string =>
  `zscale=tin=${trc}:pin=bt2020:min=bt2020nc:rin=tv:t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p`;

/** Make pixels square (anamorphic sources). A no-op when they already are. */
const SQUARE = "scale=w='max(2,round(iw*sar))':h=ih,setsar=1";

export interface ProxyOptions {
  hdr?: HdrTransfer | null;
  /** Colours that are not BT.709 yet (see `sourceMatrix`): converted, so the preview shows what an export will. */
  matrix?: SourceMatrix | null;
  /** The picture ends this long before the sound does: its last frame is held for that long. */
  holdSec?: number;
  /** The last picture has no length of its own (see `keepLast` in proxyArgs). */
  holdLast?: boolean;
  /** Which of the file's audio streams to use (default the first). */
  audioIndex?: number | undefined;
  /** See `foldDown`: brings a track with many channels to stereo. */
  fold?: string | null | undefined;
  /** Report how far the encode is on stdout (FFmpeg's `-progress` lines). */
  progress?: boolean;
  /** The picture's size as probed: the whole file is kept at this shape (see `steadyShape`). */
  size?: FrameSize | undefined;
  /** The sound is read from this plain copy instead of the file itself (see `flatSoundArgs`). */
  soundPath?: string | undefined;
}

/** A file's picture as it is shown (rotation and pixel shape applied): what the probe reports. */
export interface FrameSize { width: number; height: number }

/**
 * Keeps one picture shape for a whole file. A screen or call recording can change size (or pixel format) part way
 * through; FFmpeg then either rebuilds the whole filter graph, which restarts the sound padding and the caption layer,
 * or goes on stretching the new picture into the old shape. This goes FIRST on every picture read from an upload:
 * whatever arrives is fitted inside the first size, with black bars. A file that never changes passes through as it is.
 * It only works with `STEADY_INPUT` on the same input.
 */
export function steadyShape(size: FrameSize): string {
  const even = (n: number): number => Math.max(2, Math.round(n) + (Math.round(n) % 2));
  const w = even(size.width);
  const h = even(size.height);
  return `scale=w='max(2,round(iw*sar))':h=ih:eval=frame,setsar=1,scale=w=${w}:h=${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic:eval=frame,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black:eval=frame`;
}
/** Do not rebuild the filter graph when this input's picture changes: `steadyShape` takes it instead. */
const STEADY_INPUT = ["-reinit_filter:v", "0"];
const steady = (size: FrameSize | undefined): string => (size ? `${steadyShape(size)},` : "");

/**
 * Sound has no `steadyShape`: FFmpeg can only rebuild its filters when the channel count or sample rate changes, and
 * that pads silence from zero a second time (a 4 s file comes out 8 s long) and, in an export, restarts every other
 * stream with it. So such a file is found by telling FFmpeg NOT to rebuild, which makes it stop, and its sound is then
 * read from a plain copy that has one format all the way through (see `flatSoundArgs`).
 */
const STEADY_SOUND = ["-reinit_filter:a", "0"];

/** Succeeds only when the track keeps one format from end to end. */
export function soundSteadyArgs(input: string, o: SoundPick = {}): string[] {
  return [...COMMON, ...STEADY_SOUND, ...SOURCE(input), "-map", soundMap(o), "-vn", ...CAP, "-f", "null", "-"];
}

/**
 * First step of the plain copy: every format the track goes through becomes 48 kHz stereo (a mono stretch at full level
 * on both sides), each packet keeping its time. Rebuilding is harmless here, as nothing counts from the start.
 */
export function flatSoundArgs(input: string, output: string, o: SoundPick = {}): string[] {
  return [...COMMON, ...SOURCE(input), "-map", soundMap(o), "-vn", "-af", "aresample=48000:ocl=stereo:center_mix_level=1", ...CAP, "-c:a", "pcm_s16le", "-f", "nut", output];
}

/** Second step: now that the format is one, the silence before the sound starts and in its holes is written out. */
export function flatFromZeroArgs(input: string, output: string): string[] {
  // -copyts: the times of the first step count from the start of the ORIGINAL file, not of this copy.
  return [...COMMON, "-copyts", "-protocol_whitelist", "file", "-f", "nut", "-i", input, "-af", audioFromZero(48000), ...CAP, "-c:a", "pcm_s16le", output];
}

/** One pass through a music file that repeats, ending where the file says it ends (an AAC file decodes a little past that). */
export function onePassArgs(input: string, output: string, seconds: number, o: SoundPick = {}): string[] {
  return [...COMMON, ...SOURCE(input), "-map", soundMap(o), "-vn", "-t", seconds.toFixed(6), "-c:a", "pcm_f32le", output];
}

/** Which sound to read from a file, and how (see audio.ts). */
export interface SoundPick {
  audioIndex?: number | undefined;
  fold?: string | null | undefined;
  /** One channel: where the sound is made stereo it goes to both sides at full level (`MONO_TO_STEREO`). */
  mono?: boolean | undefined;
}
const soundMap = (o: SoundPick): string => `0:a:${o.audioIndex ?? 0}`;
const soundFilter = (o: SoundPick, rate: number): string => `${o.fold ? `${o.fold},` : ""}${audioFromZero(rate)}`;

/**
 * Proxy: H.264 + AAC, constant 30 fps, short side <= 720, rotation baked in (ffmpeg autorotates),
 * square pixels, even dimensions, keyframe every 1 s and faststart so browsers can seek.
 * Constant frame rate keeps preview time = media time (SPEC 7 "normalise frame rate").
 */
export function proxyArgs(input: string, output: string, o: ProxyOptions = {}): string[] {
  // One scale from the stored pixels to the display shape (sample aspect applied), short side <= 720, both sides even.
  const k = `min(1,${PROXY_HEIGHT}/min(iw*sar,ih))`;
  const vf = [
    ...(o.size ? [steadyShape(o.size)] : []),
    // A last frame with no length of its own (some MKV and browser recordings) is dropped by the rate conversion, and
    // with it the last change on screen. One output frame of copies gives it a length.
    ...(o.holdLast ? [`tpad=stop_mode=clone:stop_duration=${(1 / PROXY_FPS + 0.001).toFixed(3)}`] : []),
    // The frame rate comes first: tone mapping and scaling then only work on frames that are kept.
    `fps=fps=${PROXY_FPS}:start_time=0`,
    // RGB is turned into YUV with the matrix the file will be tagged with, not FFmpeg's default BT.601.
    ...(o.matrix === "rgb" ? [RGB_TO_709, "format=yuv420p"] : []),
    `scale=w='max(2,2*trunc(iw*sar*${k}/2+0.5))':h='max(2,2*trunc(ih*${k}/2+0.5))'`,
    "setsar=1",
    ...(o.hdr ? [tonemapFilter(o.hdr)] : []),
    ...(o.holdSec ? [`tpad=stop_mode=clone:stop_duration=${o.holdSec.toFixed(3)}`] : []),
    "format=yuv420p",
    ...(o.matrix === "bt601" ? ["colormatrix=bt601:bt709"] : []),
    ...(o.matrix ? [TAG_709] : []),
  ].join(",");
  return [
    ...COMMON,
    ...(o.progress ? ["-progress", "pipe:1", "-nostats"] : []),
    ...(o.size ? STEADY_INPUT : []),
    ...SOURCE(input),
    ...(o.soundPath ? SOURCE(o.soundPath) : []),
    // "V": video that is not a cover picture or a thumbnail.
    "-map", "0:V:0",
    "-map", o.soundPath ? "1:a:0" : `${soundMap(o)}?`,
    "-vf", vf,
    "-af", soundFilter(o, 48000),
    ...CAP,
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "26",
    "-g", String(PROXY_FPS),
    "-keyint_min", String(PROXY_FPS),
    "-sc_threshold", "0",
    "-c:a", "aac",
    "-b:a", "128k",
    "-ar", "48000",
    ...(o.matrix ? TAG_709_ARGS : []),
    "-movflags", "+faststart",
    "-map_metadata", "-1",
    output,
  ];
}

/**
 * 96 kb/s, less for a very long recording: the whole file is sent to the transcriber in one piece and has to stay
 * under its size limit. Speech is still clear at the lowest this gives for the longest recording allowed.
 */
export const audioKbps = (durationMs: number): number =>
  durationMs > 0 ? Math.max(32, Math.min(96, Math.floor((LIMITS.maxTranscribeAudioBytes * 0.9 * 8) / durationMs))) : 96;

/** Audio for transcription and later processing: 48 kHz mono AAC. No loudness change yet (Session 10). */
export function audioArgs(input: string, output: string, o: SoundPick = {}, durationMs = 0): string[] {
  return [...COMMON, ...SOURCE(input), "-map", soundMap(o), "-vn", "-af", soundFilter(o, 48000), "-ac", "1", "-ar", "48000", ...CAP, "-c:a", "aac", "-b:a", `${audioKbps(durationMs)}k`, "-map_metadata", "-1", output];
}

/** Session 13: a playable copy of a music file for the preview: 48 kHz stereo AAC (the picture of a cover, if any, is dropped). */
export function musicPreviewArgs(input: string, output: string, o: SoundPick = {}): string[] {
  return [...COMMON, ...SOURCE(input), "-map", soundMap(o), "-vn", "-af", `${soundFilter(o, 48000)}${o.mono ? `,${MONO_TO_STEREO}` : ""}`, "-ac", "2", "-ar", "48000", ...CAP, "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-map_metadata", "-1", output];
}

/** The sound as both its channels, raw at WAVEFORM_RATE, to hear whether it is there and whether the two cancel. */
export function listenArgs(input: string, o: SoundPick = {}): string[] {
  return [...COMMON, ...STEADY_SOUND, ...SOURCE(input), "-map", soundMap(o), "-vn", "-af", soundFilter(o, WAVEFORM_RATE), "-ac", "2", "-ar", String(WAVEFORM_RATE), ...CAP, "-f", "s16le", "pipe:1"];
}

/** Raw mono s16le at WAVEFORM_RATE, read from stdout and reduced to peaks in code. */
export function waveformPcmArgs(input: string, o: SoundPick = {}): string[] {
  return [...COMMON, ...SOURCE(input), "-map", soundMap(o), "-vn", "-af", soundFilter(o, WAVEFORM_RATE), "-ac", "1", "-ar", String(WAVEFORM_RATE), ...CAP, "-f", "s16le", "pipe:1"];
}

/** Reduce 16-bit little-endian mono PCM to min/max-free absolute peaks in 0..255, one per 1/50 s. */
export function pcmToPeaks(pcm: Uint8Array, rate = WAVEFORM_RATE, perSec = WAVEFORM_PEAKS_PER_SEC): number[] {
  const samples = Math.floor(pcm.length / 2);
  const win = Math.max(1, Math.floor(rate / perSec));
  const peaks: number[] = [];
  const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2);
  for (let i = 0; i < samples; i += win) {
    let max = 0;
    const end = Math.min(samples, i + win);
    for (let k = i; k < end; k++) {
      const s = Math.abs(view.getInt16(k * 2, true));
      if (s > max) max = s;
    }
    peaks.push(Math.min(255, Math.round((max / 32768) * 255)));
  }
  return peaks;
}

export interface WaveformFile {
  version: 1;
  peaksPerSec: number;
  durationMs: number;
  peaks: number[];
}

export function waveformFile(peaks: number[], durationMs: number): WaveformFile {
  return { version: 1, peaksPerSec: WAVEFORM_PEAKS_PER_SEC, durationMs, peaks };
}

// ---- Session 8: export ----

/** A source whose colours are not already BT.709: tagged BT.601, or stored as RGB. */
export type SourceMatrix = "bt601" | "rgb";

export interface ExportSegmentInput {
  /** Local file of the original this segment reads. */
  path: string;
  /** The original picture's size as probed (see `steadyShape`). */
  size?: FrameSize;
  /** The sound is read from this plain copy instead of `path` (see `flatSoundArgs`). */
  soundPath?: string;
  hasAudio: boolean;
  /** The file's sound has one channel. It goes to both sides at full level, as the preview plays it. */
  mono?: boolean;
  /** Which audio stream is the file's sound, and how it is brought to stereo (see audio.ts). */
  audioIndex?: number;
  fold?: string | null;
  /** Source span start in ms. */
  srcStartMs: number;
  /** Crossfade audio taken before the start / after the end of the span (ms). The picture never uses it. */
  leadMs: number;
  tailMs: number;
  /**
   * Session 22: this segment plays faster or slower. The picture is retimed here from the keys; its sound has already been
   * stretched (stretch.ts) into `sound`, raw stereo f32le at AUDIO_RATE, lead and tail included (absent = no sound).
   */
  speed?: { pieces: readonly SpeedCurvePiece[]; srcEndMs: number; sound?: string };
  /** Whole frames this segment must come out as (from core's frameSchedule). */
  frames: number;
  /**
   * Session 14. The crop path (source ms, 1/10 000 of the picture width; see core's reframe.ts). Present = the picture fills the
   * frame (scaled to cover, cropped to follow the path); absent = the letterbox of Sessions 8 to 13.
   */
  crop?: ReadonlyArray<{ t: number; x: number; y?: number; z?: number }>;
  /** Session 20. Frames of this segment on which an effect changes the picture. */
  fx?: readonly SegmentFx[];
  /** Session 21. B-roll laid over this segment's picture (never its sound). Each is one more input. */
  broll?: readonly SegmentBroll[];
  /** The original is HDR: its picture is tone-mapped to SDR. */
  hdr?: HdrTransfer;
  /** Colours to convert to the output's BT.709 (probe.ts `sourceMatrix`). */
  matrix?: SourceMatrix;
  /** How far before the input's usual opening point it is opened, to reach the frame on screen at the cut (`holdFrame`). */
  preMs?: number;
  /** Present when the piece runs past the end of its file's picture: the last frame is held. */
  hold?: PictureHold;
}
export interface SegmentBroll {
  /** Local file of the B-roll video. */
  path: string;
  size?: FrameSize;
  /** Frames [from, to) of the segment that show it. */
  from: number;
  to: number;
  /** Where in the B-roll video frame `from` is (ms). */
  srcStartMs: number;
  /** The whole picture with black bars; absent = fill the frame (centre crop). */
  fit?: boolean;
  hdr?: HdrTransfer;
  matrix?: SourceMatrix;
  preMs?: number;
  hold?: PictureHold;
}

const num = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/0+$/, "").replace(/\.$/, ""));
const neg = (n: number): string => (n < 0 ? `(${num(n)})` : num(n));

/**
 * An FFmpeg expression for the crop centre (1/10 000 of the width) at time `t` (seconds from the start of the piece), from
 * keys in source ms. Straight lines between keys, held before the first and after the last; two keys at one time are a jump
 * (the later wins). The pieces are looked up as a balanced tree of `if(lt(t, ...))`, so even a few hundred keys cost
 * a handful of comparisons per frame. This is the same function as core's `pathAt`.
 */
export function cropCentreExpr(keys: ReadonlyArray<{ t: number; x: number }>, srcStartMs: number): string {
  if (keys.length === 0) return "5000";
  const at = (k: { t: number }) => (k.t - srcStartMs) / 1000;
  const items: Array<{ to: number; expr: string }> = [{ to: at(keys[0]!), expr: num(keys[0]!.x) }];
  for (let i = 0; i + 1 < keys.length; i++) {
    const a = keys[i]!; const b = keys[i + 1]!;
    if (b.t === a.t) continue; // a jump: no time passes between the two values
    const slope = ((b.x - a.x) * 1000) / (b.t - a.t);
    items.push({ to: at(b), expr: slope === 0 ? num(a.x) : `(${num(a.x)}+(t-${neg(at(a))})*${neg(slope)})` });
  }
  items.push({ to: Infinity, expr: num(keys[keys.length - 1]!.x) });
  const tree = (lo: number, hi: number): string => {
    if (lo === hi) return items[lo]!.expr;
    const mid = (lo + hi) >> 1;
    return `if(lt(t,${num(items[mid]!.to)}),${tree(lo, mid)},${tree(mid + 1, hi)})`;
  };
  return tree(0, items.length - 1);
}

/** 1 while `t` is inside one of the spans (seconds from the start of the piece), else 0; a balanced tree, like the crop path. */
function whenExpr(spans: ReadonlyArray<{ from: number; to: number }>): string {
  const tree = (lo: number, hi: number): string => {
    if (lo === hi) { const s = spans[lo]!; return s.to === Infinity ? `gte(t,${num(s.from)})` : `gte(t,${num(s.from)})*lt(t,${num(s.to)})`; }
    const mid = (lo + hi) >> 1;
    return `if(lt(t,${num(spans[mid + 1]!.from)}),${tree(lo, mid)},${tree(mid + 1, hi)})`;
  };
  return tree(0, spans.length - 1);
}

/** Which zoom each stretch of the piece has: the key's, held until the next key (core's `zoomAt`). */
function zoomSpans(keys: NonNullable<ExportSegmentInput["crop"]>, srcStartMs: number): Map<number, Array<{ from: number; to: number }>> {
  const out = new Map<number, Array<{ from: number; to: number }>>();
  let zoom = keys[0]!.z ?? 100, from = -1;
  const close = (to: number) => { const list = out.get(zoom) ?? []; list.push({ from, to }); out.set(zoom, list); };
  for (const k of keys.slice(1)) {
    const next = k.z ?? 100;
    if (next === zoom) continue;
    // Half a millisecond early, so that a frame landing on the key's own time is on the new side.
    const at = (k.t - srcStartMs) / 1000 - 0.0005;
    close(at);
    zoom = next; from = at;
  }
  close(Infinity);
  return out;
}

/**
 * The picture part of one piece when it fills the frame. Plain fill: cover scale, then a per-frame crop that follows the
 * path. Where the path zooms, or shows the whole picture for a while, each of those is made as its own copy of the
 * piece and laid over the others for its own stretches (FFmpeg cannot change a crop's size on the way).
 */
function coverCropFilter(s: ExportSegmentInput, W: number, H: number, label = "z"): string {
  const sw = `2*trunc(max(${W}/iw,${H}/ih)*iw/2+0.5)`;
  const sh = `2*trunc(max(${W}/iw,${H}/ih)*ih/2+0.5)`;
  const x = `max(0,min(iw-${W},(${cropCentreExpr(s.crop!, s.srcStartMs)})*iw/10000-${W / 2}))`;
  // Session 17: keys with a height move the window up and down too (the same function, on y against the picture's height).
  // Without one it is the middle, as before.
  const y = s.crop!.some((k) => k.y !== undefined)
    ? `max(0,min(ih-${H},(${cropCentreExpr(s.crop!.map((k) => ({ t: k.t, x: k.y ?? 5000 })), s.srcStartMs)})*ih/10000-${H / 2}))`
    : `max(0,(ih-${H})/2)`;
  const tone = s.hdr ? `,${tonemapFilter(s.hdr)}` : "";
  const plain = `scale=w='${sw}':h='${sh}':flags=bicubic,crop=w=${W}:h=${H}:x='${x}':y='${y}':exact=1`;
  const spans = zoomSpans(s.crop!, s.srcStartMs);
  if (spans.size === 1 && spans.has(100)) return `${SQUARE},${plain}${tone}`;
  const down = s.crop!.map((k) => ({ t: k.t, x: k.y ?? 5000 }));
  const branch = (zoom: number): string => {
    if (zoom === 100) return plain;
    if (zoom === 0) return `scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`;
    // Cut the small window out of the source first: enlarging the whole picture to throw most of it away is far slower.
    const k = `max(${W}/iw,${H}/ih)*${num(zoom / 100)}`;
    return `crop=w='2*trunc(${W}/(${k})/2+0.5)':h='2*trunc(${H}/(${k})/2+0.5)'`
      + `:x='max(0,min(iw-ow,(${cropCentreExpr(s.crop!, s.srcStartMs)})*iw/10000-ow/2))'`
      + `:y='max(0,min(ih-oh,(${cropCentreExpr(down, s.srcStartMs)})*ih/10000-oh/2))':exact=1,scale=${W}:${H}:flags=bicubic`;
  };
  const levels = [...spans.keys()];
  if (levels.length === 1) return `${SQUARE},${branch(levels[0]!)}${tone}`;
  const name = (kind: string, i: number) => `[${label}${kind}${i}]`;
  const split = `${SQUARE},split=${levels.length}${levels.map((_, i) => name("s", i)).join("")}`;
  const made = levels.map((z, i) => `${name("s", i)}${branch(z)},setsar=1${name("b", i)}`);
  const laid = levels.slice(1).map((z, i) => `${i === 0 ? name("b", 0) : name("o", i)}${name("b", i + 1)}overlay=enable='${whenExpr(spans.get(z)!)}':format=auto${i + 2 < levels.length ? name("o", i + 1) : ""}`);
  return `${[split, ...made, ...laid].join(";")}${tone}`;
}
/** One stretch of a speed curve: core's `speedPieces` gives these (this package does not depend on core). */
export interface SpeedCurvePiece { from: number; to: number; out: number; v0: number; slope: number }

/**
 * Session 22: the `setpts` expression that moves each source frame to where it plays. `T` is seconds from `srcStartMs`; the
 * curve is core's `warp`, so picture, sound, captions and preview all follow the same one.
 */
export function speedPtsExpr(pieces: readonly SpeedCurvePiece[], srcStartMs: number): string {
  // Output time of the piece's start, rounded as core rounds it.
  const at = [...pieces].reverse().find((p) => p.from <= srcStartMs) ?? pieces[0]!;
  const ds0 = srcStartMs - at.from;
  const base = Math.round(at.out + (at.slope === 0 ? ds0 / at.v0 : Math.log1p((at.slope * ds0) / at.v0) / at.slope));
  const s = `(${srcStartMs}+1000*T)`;
  const exact = (n: number): string => (n < 0 ? `(${String(n)})` : String(n));
  const one = (p: (typeof pieces)[number]): string => {
    const ds = `(${s}-${p.from})`;
    const played = p.slope === 0 ? `${ds}/${exact(p.v0)}` : `log(1+${exact(p.slope)}*${ds}/${exact(p.v0)})/${exact(p.slope)}`;
    return `(${exact(p.out - base)}+${played})`;
  };
  const tree = (lo: number, hi: number): string => {
    if (lo === hi) return one(pieces[lo]!);
    const mid = (lo + hi) >> 1;
    return `if(lt(${s},${pieces[mid]!.to}),${tree(lo, mid)},${tree(mid + 1, hi)})`;
  };
  return `(${tree(0, pieces.length - 1)})/1000/TB`;
}

/**
 * Session 20: what the effects do on one frame of a segment (core's `fxAt`, sampled by the exporter). Only frames
 * where something happens are listed, in order.
 */
export interface SegmentFx { frame: number; zoom: number; dx: number; dy: number; flash: number; blur: number }

const fine = (n: number): string => String(Math.round(n * 1e6) / 1e6);

/** An expression over the frame counter `v` (counting from `base`) giving each listed frame its value; a balanced tree, like the crop path. */
function byFrame(rows: ReadonlyArray<{ frame: number; value: string }>, v: string, base: number): string {
  // Frames between two listed ones are not looked at (the filter is switched off there), so equal neighbours merge.
  const runs: Array<{ from: number; value: string }> = [];
  for (const r of rows) if (runs[runs.length - 1]?.value !== r.value) runs.push({ from: r.frame + base, value: r.value });
  const tree = (lo: number, hi: number): string => {
    if (lo === hi) return runs[lo]!.value;
    const mid = (lo + hi + 1) >> 1;
    return `if(lt(${v},${runs[mid]!.from}),${tree(lo, mid - 1)},${tree(mid, hi)})`;
  };
  return tree(0, runs.length - 1);
}

/**
 * A sum FFmpeg can parse however many terms it has. Its evaluator refuses a tree deeper than 100, and `a+b+c+...` is one
 * level per term: on FFmpeg 5.1 an export with more than 100 separate bursts in one stretch (flashes or shakes on the
 * beat) failed. Grouped in halves the depth is about log2 of the count.
 */
export function balancedSum(terms: readonly string[]): string {
  if (terms.length <= 2) return terms.join("+");
  const half = terms.length >> 1;
  return `(${balancedSum(terms.slice(0, half))})+(${balancedSum(terms.slice(half))})`;
}

/** Non-zero on the listed frames (`between(n,a,b)` summed over their runs). */
function onFrames(frames: readonly number[]): string {
  const ranges: Array<[number, number]> = [];
  for (const f of frames) {
    const last = ranges[ranges.length - 1];
    if (last && f === last[1] + 1) last[1] = f;
    else ranges.push([f, f]);
  }
  return balancedSum(ranges.map(([a, b]) => `between(n,${a},${b})`));
}

/**
 * The effect filters for one segment, after it has been cut to its frames (so frame 0 is its first): zoom and shift
 * (`perspective`, which samples the source rectangle that lands on the frame), then the horizontal blur, then the flash
 * (mixing towards white). The same order as the preview, where the flash sheet lies over the moved, blurred video.
 */
export function fxFilters(fx: readonly SegmentFx[], W: number): string {
  const out: string[] = [];
  const moved = fx.filter((f) => f.zoom !== 1 || f.dx !== 0 || f.dy !== 0);
  if (moved.length) {
    // `on` counts from 1, `n` (for enable) from 0.
    const edge = (side: string, value: (f: SegmentFx) => number) => `${side}*(${byFrame(moved.map((f) => ({ frame: f.frame, value: fine(value(f)) })), "on", 1)})`;
    const left = edge("W", (f) => 0.5 - (0.5 + f.dx) / f.zoom);
    const right = edge("W", (f) => 0.5 + (0.5 - f.dx) / f.zoom);
    const top = edge("H", (f) => 0.5 - (0.5 + f.dy) / f.zoom);
    const bottom = edge("H", (f) => 0.5 + (0.5 - f.dy) / f.zoom);
    out.push(`perspective=x0='${left}':y0='${top}':x1='${right}':y1='${top}':x2='${left}':y2='${bottom}':x3='${right}':y3='${bottom}':interpolation=linear:sense=source:eval=frame:enable='${onFrames(moved.map((f) => f.frame))}'`);
  }
  for (const level of [...new Set(fx.map((f) => f.blur).filter((b) => b > 0))]) {
    out.push(`gblur=sigma=${fine(level * W)}:sigmaV=0:enable='${onFrames(fx.filter((f) => f.blur === level).map((f) => f.frame))}'`);
  }
  const lit = fx.filter((f) => f.flash > 0);
  if (lit.length) {
    const a = `(${byFrame(lit.map((f) => ({ frame: f.frame, value: fine(f.flash) })), "n", 0)})`;
    // Limited-range luma: towards 235, not 255, hence the 0.4216 (= (235 - 127.5) / 255).
    out.push(`eq=contrast='1-${a}':saturation='1-${a}':brightness='0.421569*${a}':eval=frame:enable='${onFrames(lit.map((f) => f.frame))}'`);
  }
  return out.join(",");
}

/**
 * Where each batch starts: up to EXPORT_BATCH_SEGMENTS inputs a run, counting B-roll (each is one more open video).
 * A segment with more B-roll than that on its own is a batch of one.
 */
export function batchStarts(segs: ReadonlyArray<Pick<ExportSegmentInput, "broll">>): number[] {
  const starts: number[] = [];
  let inputs = Infinity;
  segs.forEach((s, i) => {
    const own = 1 + (s.broll?.length ?? 0);
    if (inputs + own > EXPORT_BATCH_SEGMENTS) { starts.push(i); inputs = own; }
    else inputs += own;
  });
  return starts;
}

export interface ExportShape { width: number; height: number; fps: number }

const sec = (ms: number): string => (ms / 1000).toFixed(3);

/**
 * Put the cut at time zero. The input is opened `preMs` before the cut, on the frame that is already on screen there
 * (`holdFrame`), and that frame is moved UP TO zero rather than dropped: a variable-rate picture (a screen recording,
 * a phone in low light) shows at a cut what it shows in the preview, not the next frame it happens to have. A picture
 * that starts after the cut keeps its offset, so it stays with its sound; `fps=...:start_time=0` holds the first
 * frame over the gap.
 */
const fromCut = (atMs: number, hold?: PictureHold): string => {
  const shift = `max(0,PTS-${sec(atMs)}/TB)`;
  if (!hold) return `setpts='${shift}'`;
  // The cut runs past the last picture. One copy of that frame is added and moved out to where the piece ends; `fps`
  // then holds the last real frame up to it. `ld(1)` remembers that the real one has been seen, so only the copy moves.
  const last = ((hold.lastMs - 0.5) / 1000).toFixed(4);
  const end = sec(Math.max(0, hold.forMs - atMs));
  return `tpad=stop_mode=clone:stop=1,setpts='if(gte(PTS*TB,${last}),if(ld(1),max(${shift},${end}/TB),${shift}+0*st(1,1)),${shift})'`;
};

/** A cut that runs past the end of its picture (the sound goes on). Both are in the source's time. */
export interface PictureHold {
  /** When the last frame begins, from where the input is opened. */
  lastMs: number;
  /** Where the held picture stops, from where the input is opened. */
  forMs: number;
}

/**
 * How long before `cutMs` the picture on screen at `cutMs` began (whole ms, 0 when it starts there or nothing is on
 * screen yet). `frameMs` are the picture's frame times from the start of the file, rising.
 */
export function holdFrame(frameMs: ArrayLike<number>, cutMs: number): number {
  let lo = 0;
  let hi = frameMs.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frameMs[mid]! <= cutMs) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return at < 0 ? 0 : Math.max(0, cutMs - Math.floor(frameMs[at]!));
}

/** A source's colours brought to the output's matrix (BT.709). "" when they already are. */
const toBt709 = (matrix: SourceMatrix | undefined): string => (matrix === "bt601" ? ",colormatrix=bt601:bt709" : "");
/** RGB (the caption layer, the end card) to YUV with the matrix the file is tagged with, not FFmpeg's default BT.601. */
const RGB_TO_709 = "scale=out_color_matrix=bt709:out_range=tv";
const TAG_709 = "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv";
const TAG_709_ARGS = ["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"];

/** Segments rendered by one FFmpeg run. Each is its own decoder, so this bounds memory however many cuts there are. */
export const EXPORT_BATCH_SEGMENTS = 40;
export const AUDIO_RATE = 48000;
export const TARGET_LUFS = -14;
export const TARGET_PEAK_DB = -1.5;

/** One channel copied to both sides. FFmpeg's own up-mix would lower each by 3 dB. */
const MONO_TO_STEREO = "pan=stereo|c0=c0|c1=c0";

const samples = (ms: number): number => Math.round((ms * AUDIO_RATE) / 1000);
/** Append `next` to `acc`: an equal-power crossfade over exactly `overlap` samples, or a plain join. */
const joinAudio = (acc: string, next: string, overlap: number, out: string): string =>
  overlap > 0 ? `[${acc}][${next}]acrossfade=ns=${overlap}:c1=qsin:c2=qsin[${out}]` : `[${acc}][${next}]concat=n=2:v=0:a=1[${out}]`;

/**
 * The filter graph for one batch of an export. Each segment is its own input (`-ss` before `-i` is frame-accurate when
 * re-encoding), scaled to fit 1080x1920 with black bars (the preview shows "contain"; reframe is Session 14),
 * set to constant fps, and cut to EXACTLY its whole frames; its audio is cut to the matching number of samples
 * (silence for a clip with no sound). The segments are concatenated, then the caption layer (the last input,
 * raw RGBA frames on stdin) is laid on top. The captions are a separate input, so they are drawn by the shared
 * renderer and never by FFmpeg: preview and export cannot differ in font, layout or timing logic.
 *
 * Sound joins are crossfades of exactly tail + lead. The batch keeps the first piece's lead and the last piece's
 * tail, so that batches can be crossfaded together afterwards in the same way.
 */
export function chunkFilterGraph(segs: readonly ExportSegmentInput[], o: ExportShape): string {
  const { width: W, height: H, fps } = o;
  const parts: string[] = [];
  const videoIn: string[] = [];
  // B-roll inputs come after the segments', in the same order chunkArgs lists them.
  let brollInput = segs.length;
  // Session 22: the stretched sounds come after the B-roll, as do the plain copies read in place of a file's own sound.
  let soundInput = segs.length + segs.reduce((n, s) => n + (s.broll?.length ?? 0), 0);
  segs.forEach((s, i) => {
    // The input is opened `leadMs` early so the crossfade has sound to blend; the picture starts at the real span.
    // Fit (no crop path): scale to fit with black bars, then constant fps. Fill: constant fps FIRST (so the crop is worked out for
    // each output frame, and fewer frames are scaled), then cover scale and crop.
    const tone = s.hdr ? `,${tonemapFilter(s.hdr)}` : "";
    const fit = `${SQUARE},scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic${tone},pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`;
    const rate = `fps=fps=${fps}:start_time=0`;
    // Session 22: a sped piece is cropped on its SOURCE frames (the path is in source time), then retimed, then sampled.
    const pre = s.preMs ?? 0;
    const rgb = s.matrix === "rgb" ? `${RGB_TO_709},format=yuv420p,` : "";
    const picture = steady(s.size) + rgb + (s.speed
      ? `${fromCut(pre, s.hold)},${s.crop ? `${coverCropFilter(s, W, H, `v${i}`)},setsar=1` : fit},setpts='${speedPtsExpr(s.speed.pieces, s.srcStartMs)}',${rate},`
      : `${fromCut(pre + s.leadMs, s.hold)},` + (s.crop ? `${rate},${coverCropFilter(s, W, H, `v${i}`)},setsar=1,` : `${fit},${rate},`));
    const voice =
      `[${i}:V:0]` + picture +
      `tpad=stop_mode=clone:stop_duration=0.5,trim=end_frame=${s.frames},setpts=PTS-STARTPTS,format=yuv420p${toBt709(s.matrix)}`;
    const effects = s.fx?.length ? fxFilters(s.fx, W) : "";
    if (!s.broll?.length) parts.push(`${voice}${effects ? `,${effects}` : ""}[v${i}]`);
    else {
      // Session 21: B-roll goes over the voice's picture BEFORE the effects, which act on whatever picture shows. Both
      // sides are put on whole-frame timestamps; before its first and after its last frame the voice's picture passes
      // (so a B-roll video that runs out gives the picture back).
      parts.push(`${voice},settb=1/${fps},setpts=N[p${i}]`);
      let under = `p${i}`;
      s.broll.forEach((b, k) => {
        const tonemap = b.hdr ? `,${tonemapFilter(b.hdr)}` : "";
        const shape = SQUARE + "," + (b.fit
          ? `scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic${tonemap},pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`
          : `scale=${W}:${H}:force_original_aspect_ratio=increase:force_divisible_by=2:flags=bicubic,crop=${W}:${H}${tonemap}`);
        const bRgb = b.matrix === "rgb" ? `${RGB_TO_709},format=yuv420p,` : "";
        parts.push(`[${brollInput++}:V:0]${steady(b.size)}${bRgb}${fromCut(b.preMs ?? 0, b.hold)},${rate},${shape},setsar=1,trim=end_frame=${b.to - b.from},format=yuv420p${toBt709(b.matrix)},settb=1/${fps},setpts=N+${b.from}[b${i}_${k}]`);
        const out = `u${i}_${k}`;
        parts.push(`[${under}][b${i}_${k}]overlay=0:0:eof_action=pass:format=yuv420[${out}]`);
        under = out;
      });
      parts.push(`[${under}]format=yuv420p${effects ? `,${effects}` : ""}[v${i}]`);
    }
    const len = samples(s.leadMs) + samples((s.frames * 1000) / fps) + samples(s.tailMs);
    // A stretched sound is already stereo (see pcmArgs).
    const source = s.speed?.sound !== undefined ? `[${soundInput++}:a:0]aformat=sample_fmts=fltp:channel_layouts=stereo,apad,`
      : s.hasAudio && !s.speed ? `[${s.soundPath !== undefined ? `${soundInput++}:a:0` : `${i}:a:${s.audioIndex ?? 0}`}]${soundFilter(s, AUDIO_RATE)},${s.mono ? `${MONO_TO_STEREO},` : ""}aformat=sample_fmts=fltp:channel_layouts=stereo,apad,` : `anullsrc=r=${AUDIO_RATE}:cl=stereo,`;
    // The file's own sound was opened `pre` early along with the picture; those samples are not part of the piece.
    const skip = s.hasAudio && !s.speed ? samples(pre) : 0;
    parts.push(`${source}atrim=${skip ? `start_sample=${skip}:end_sample=${skip + len}` : `end_sample=${len}`},asetpts=PTS-STARTPTS[a${i}]`);
    videoIn.push(`[v${i}]`);
  });
  // Picture: hard cuts. The overlay matches frames by timestamp. Put the picture on exact whole-frame timestamps (the caption
  // layer arrives that way) so a rounding of one tick can never pair a picture frame with the previous caption frame.
  parts.push(`${videoIn.join("")}concat=n=${segs.length}:v=1:a=0,settb=1/${fps},setpts=N[vc]`);
  let acc = "a0";
  for (let i = 1; i < segs.length; i++) {
    parts.push(joinAudio(acc, `a${i}`, samples(segs[i - 1]!.tailMs + segs[i]!.leadMs), `x${i}`));
    acc = `x${i}`;
  }
  parts.push(`[${acc}]anull[a]`);
  parts.push(`[${soundInput}:v]${RGB_TO_709},format=yuva420p[cap]`);
  parts.push(`[vc][cap]overlay=0:0:format=yuv420:eof_action=pass,format=yuv420p,${TAG_709}[v]`);
  return parts.join(";\n");
}

/**
 * Render one batch: final-quality picture with its captions, and uncompressed sound. The graph goes in a file.
 * Caption frames arrive on stdin as raw RGBA at `fps`, so this command must not use -nostdin.
 */
export function chunkArgs(segs: readonly ExportSegmentInput[], graphPath: string, video: string, audio: string, o: ExportShape & { frames: number }): string[] {
  const inputs: string[] = [];
  for (const s of segs) {
    // A little extra so the cut to whole frames is made by the graph, not by running out of input.
    // A sped piece needs only its picture from the video, and as much source as it covers.
    const pre = s.preMs ?? 0;
    if (s.size) inputs.push(...STEADY_INPUT);
    if (s.speed) inputs.push("-ss", sec(s.srcStartMs - pre), "-t", sec(pre + s.speed.srcEndMs - s.srcStartMs + 1000), ...SOURCE(s.path));
    else inputs.push("-ss", sec(s.srcStartMs - s.leadMs - pre), "-t", sec(pre + (s.frames * 1000) / o.fps + s.leadMs + s.tailMs + 500), ...SOURCE(s.path));
  }
  for (const s of segs) {
    for (const b of s.broll ?? []) inputs.push(...(b.size ? STEADY_INPUT : []), "-ss", sec(b.srcStartMs - (b.preMs ?? 0)), "-t", sec((b.preMs ?? 0) + ((b.to - b.from) * 1000) / o.fps + 500), ...SOURCE(b.path));
  }
  // In the order the graph numbers them.
  for (const s of segs) {
    if (s.speed?.sound !== undefined) inputs.push("-protocol_whitelist", "file", "-f", "f32le", "-ar", String(AUDIO_RATE), "-ac", "2", "-i", s.speed.sound);
    // Opened exactly where the picture's input is, so the same samples are skipped.
    else if (!s.speed && s.hasAudio && s.soundPath !== undefined) inputs.push("-ss", sec(s.srcStartMs - s.leadMs - (s.preMs ?? 0)), "-t", sec((s.preMs ?? 0) + (s.frames * 1000) / o.fps + s.leadMs + s.tailMs + 500), ...SOURCE(s.soundPath));
  }
  inputs.push("-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${o.width}x${o.height}`, "-framerate", String(o.fps), "-i", "pipe:0");
  return [
    "-hide_banner", "-loglevel", "error", "-y",
    ...inputs,
    "-filter_complex_script", graphPath,
    "-map", "[v]", "-frames:v", String(o.frames),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-profile:v", "high", "-pix_fmt", "yuv420p",
    ...TAG_709_ARGS, "-r", String(o.fps), "-g", String(o.fps * 2), "-map_metadata", "-1", video,
    "-map", "[a]", "-c:a", "pcm_s24le", audio,
  ];
}

/**
 * Session 27: the end card as its own piece: one still frame (raw RGBA on stdin) held for `frames` frames. Encoded with
 * exactly the settings of the other pieces, so the joined file can copy the picture. It has no sound of its own.
 */
export function endCardArgs(video: string, o: ExportShape & { frames: number }): string[] {
  return [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${o.width}x${o.height}`, "-framerate", String(o.fps), "-i", "pipe:0",
    "-vf", `${RGB_TO_709},format=yuv420p,loop=loop=-1:size=1:start=0,setpts=N/${o.fps}/TB,${TAG_709}`, "-frames:v", String(o.frames),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-profile:v", "high", "-pix_fmt", "yuv420p",
    ...TAG_709_ARGS, "-r", String(o.fps), "-g", String(o.fps * 2), "-map_metadata", "-1", video,
  ];
}

const DENOISE = "afftdn=nr=12:nf=-50";
const PROBE_AT = AUDIO_RATE;

/**
 * The noise filter delays the sound (by 25 ms in FFmpeg 6.1), and by how much is up to the FFmpeg build. So it is
 * measured: a click at a known sample goes through the filter and comes out on stdout (see parseDenoiseDelay).
 */
export function denoiseProbeArgs(): string[] {
  return ["-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `aevalsrc=exprs='0.9*eq(n,${PROBE_AT})':s=${AUDIO_RATE}:d=2`, "-af", DENOISE, "-ac", "1", "-f", "f32le", "pipe:1"];
}

/** Delay in samples from the probe's output; null when the click cannot be found where one could be. */
export function parseDenoiseDelay(pcm: Uint8Array): number | null {
  const view = new DataView(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 4) * 4);
  let at = -1;
  let max = 0;
  for (let i = 0; i < view.byteLength; i += 4) {
    const v = Math.abs(view.getFloat32(i, true));
    if (v > max) { max = v; at = i / 4; }
  }
  const delay = at - PROBE_AT;
  return max > 0.1 && delay >= 0 && delay <= AUDIO_RATE / 4 ? delay : null;
}

export interface MixInput {
  path: string;
  /** Crossfade audio this batch holds before its first and after its last piece (ms). */
  leadMs: number;
  tailMs: number;
}

/** Join the batches' sound into one file of exactly `totalMs`, optionally reducing steady noise. */
export function mixArgs(chunks: readonly MixInput[], output: string, o: { totalMs: number; denoiseDelay: number | null }): string[] {
  const parts: string[] = [];
  let acc = "0:a";
  for (let i = 1; i < chunks.length; i++) {
    parts.push(joinAudio(acc, `${i}:a`, samples(chunks[i - 1]!.tailMs + chunks[i]!.leadMs), `x${i}`));
    acc = `x${i}`;
  }
  const chain = [
    // Padded first so the filter can give back the last samples, then the measured delay is cut from the front.
    ...(o.denoiseDelay === null ? [] : [`apad=pad_len=${AUDIO_RATE / 2}`, DENOISE, `atrim=start_sample=${o.denoiseDelay}`, "asetpts=PTS-STARTPTS"]),
    // 5 ms in and out so the very first and last sample cannot click.
    "apad", `atrim=end_sample=${samples(o.totalMs)}`, "afade=t=in:st=0:d=0.005", `afade=t=out:st=${sec(Math.max(0, o.totalMs - 5))}:d=0.005`,
  ];
  parts.push(`[${acc}]${chain.join(",")}[a]`);
  return [...COMMON, ...chunks.flatMap((c) => INPUT(c.path)), "-filter_complex", parts.join(";"), "-map", "[a]", "-c:a", "pcm_s24le", output];
}

export interface Loudness { i: number; tp: number; lra: number; thresh: number; offset: number }
const loudnorm = `loudnorm=I=${TARGET_LUFS}:TP=${TARGET_PEAK_DB}:LRA=11`;

/** First loudness pass: measure only. The result is printed to stderr (see parseLoudness). */
export function loudnessMeasureArgs(input: string): string[] {
  return ["-nostdin", "-hide_banner", "-nostats", "-loglevel", "info", ...INPUT(input), "-af", `${loudnorm}:print_format=json`, "-f", "null", "-"];
}

/** null when there is nothing to normalise (silence) or the report cannot be read. */
export function parseLoudness(stderr: string): Loudness | null {
  const block = stderr.match(/\{[^{}]*"input_i"[^{}]*\}/);
  if (!block) return null;
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(block[0]) as Record<string, unknown>; } catch { return null; }
  const n = (k: string) => Number(raw[k]);
  const m = { i: n("input_i"), tp: n("input_tp"), lra: n("input_lra"), thresh: n("input_thresh"), offset: n("target_offset") };
  return Object.values(m).every(Number.isFinite) && m.i > -70 ? m : null;
}

/** Put the batches' pictures together without re-encoding and add the finished sound. `list` is a concat-demuxer file. */
export function muxArgs(list: string, audio: string, output: string, o: { totalMs: number; loudness: Loudness | null; ceilingDb?: number }): string[] {
  const l = o.loudness;
  const af = [
    ...(l ? [`${loudnorm}:measured_I=${l.i}:measured_TP=${l.tp}:measured_LRA=${l.lra}:measured_thresh=${l.thresh}:offset=${l.offset}:linear=true`] : []),
    // The layout must be said here: FFmpeg 5.1 (what the image ships) cannot work it out after a two-pass loudnorm that
    // fell back to its dynamic mode, and the export failed. 6.1 can, which is why tests on 6.1 never saw it.
    `aresample=${AUDIO_RATE}`, "aformat=channel_layouts=stereo",
    // A lower ceiling, used when the encoded file still peaked too high (see the exporter). `latency` keeps it in step.
    ...(o.ceilingDb === undefined ? [] : [`alimiter=limit=${Math.max(0.0625, Math.pow(10, o.ceilingDb / 20)).toFixed(6)}:level=false:latency=true`]),
    "apad", `atrim=end_sample=${samples(o.totalMs)}`,
  ].join(",");
  return [
    ...COMMON,
    "-f", "concat", "-safe", "0", ...INPUT(list),
    ...INPUT(audio),
    "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-af", af,
    "-c:a", "aac", "-b:a", "160k", "-ar", String(AUDIO_RATE),
    "-movflags", "+faststart", "-map_metadata", "-1",
    output,
  ];
}

// ---- Session 13: music ----

/**
 * Put the music under the finished voice sound. The music's own gain, the ducking from word times and the
 * fade-out are ONE curve (core's sampleMusicGain), written by the exporter as raw mono f32le at `curveHz` and
 * multiplied in here. The music starts with the video, is not looped, and is cut or padded with silence to exactly
 * `totalMs`. Loudness is measured AFTER this mix, so the exported file is still -14 LUFS.
 *
 * The curve is only 1 kHz and is brought up to the sample rate by the resampler (a smooth curve; corners are rounded
 * by well under a millisecond). `pan` with explicit gains is used for mono to stereo: the default up-mix would lose 3 dB.
 */
export function musicMixArgs(voice: string, music: string, curve: string, output: string, o: { totalMs: number; curveHz: number; startMs?: number | undefined; loop?: boolean | undefined } & SoundPick): string[] {
  const startMs = o.startMs ?? 0;
  // The start is cut off after resampling, sample-exact. A repeating file is read only as far as the video needs.
  const skip = startMs > 0 ? `atrim=start_sample=${samples(startMs)},asetpts=PTS-STARTPTS,` : "";
  const again = o.loop ? ["-stream_loop", "-1", "-t", ((startMs + o.totalMs) / 1000 + 1).toFixed(3)] : [];
  const parts = [
    `[1:a:${o.audioIndex ?? 0}]${o.fold ? `${o.fold},` : ""}aresample=${AUDIO_RATE},${o.mono ? `${MONO_TO_STEREO},` : ""}aformat=sample_fmts=fltp:channel_layouts=stereo,${skip}apad,atrim=end_sample=${samples(o.totalMs)},asetpts=PTS-STARTPTS[m]`,
    `[2:a]aresample=${AUDIO_RATE},pan=stereo|c0=c0|c1=c0,apad,atrim=end_sample=${samples(o.totalMs)},asetpts=PTS-STARTPTS[g]`,
    "[m][g]amultiply[mg]",
    `[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=end_sample=${samples(o.totalMs)},asetpts=PTS-STARTPTS[v]`,
    `[v][mg]amix=inputs=2:duration=first:normalize=0:dropout_transition=0,atrim=end_sample=${samples(o.totalMs)}[a]`,
  ];
  return [
    ...COMMON,
    ...INPUT(voice),
    ...again,
    ...SOURCE(music),
    "-protocol_whitelist", "file", "-f", "f32le", "-ar", String(o.curveHz), "-ac", "1", "-i", curve,
    "-filter_complex", parts.join(";"),
    // Float: voice plus music can pass full scale, and the loudness step brings it down afterwards. An integer file
    // would have flattened the peaks here, for good.
    "-map", "[a]", "-c:a", "pcm_f32le", output,
  ];
}

/**
 * Session 23: add the sound-effects track (raw stereo f32le at AUDIO_RATE, already the length of the video, with every
 * level applied) to the sound so far. Float output: effects on top of loud speech may pass full scale here, and the
 * loudness pass that follows brings the peak down.
 */
export function sfxMixArgs(base: string, effects: string, output: string, o: { totalMs: number }): string[] {
  const n = samples(o.totalMs);
  return [
    ...COMMON,
    ...INPUT(base),
    "-protocol_whitelist", "file", "-f", "f32le", "-ar", String(AUDIO_RATE), "-ac", "2", "-i", effects,
    "-filter_complex", `[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=end_sample=${n}[v];[v][1:a]amix=inputs=2:duration=first:normalize=0:dropout_transition=0[a]`,
    "-map", "[a]", "-c:a", "pcm_f32le", output,
  ];
}

/** Session 22: the source sound of one sped piece, as raw stereo f32le at AUDIO_RATE, ready to be stretched. */
export function pcmArgs(input: string, output: string, o: { startMs: number; durationMs: number } & SoundPick): string[] {
  return [...COMMON, "-ss", sec(o.startMs), "-t", sec(o.durationMs), ...SOURCE(input), "-map", soundMap(o), "-af", `${soundFilter(o, AUDIO_RATE)},${o.mono ? `${MONO_TO_STEREO},` : ""}aformat=sample_fmts=flt:channel_layouts=stereo`, "-f", "f32le", output];
}
