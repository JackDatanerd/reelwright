import { LIMITS, MAX_DECODE_SEC, WAVEFORM_RATE, audioTracks, decodable, foldDown, listenArgs, type AudioTrack, type SoundPick, type SoundTrack } from "@reelwright/media";
import { run } from "./exec";

/** Quieter than this everywhere (about -60 dBFS) is an empty track. */
const SILENT_PEAK = 33;
/** Tracks listened to before settling for the first, and the most offered to choose from. */
const MAX_TRACKS = 8;
/** The two sides together holding less than this share of what each holds alone means they cancel each other. */
const CANCELLED_SHARE = 0.1;

export const pickOf = (t: AudioTrack | null): SoundPick => (t ? { audioIndex: t.index, fold: foldDown(t), ...(t.channels === 1 ? { mono: true } : {}) } : {});

/** The tracks FFmpeg can decode, in the file's order. */
export const usableTracks = (probed: unknown): AudioTrack[] => audioTracks(probed).filter((t) => decodable(t.codec));

/** What the person may choose between; empty when there is no choice to make. */
export function trackChoices(probed: unknown): SoundTrack[] {
  const tracks = usableTracks(probed).slice(0, MAX_TRACKS);
  return tracks.length > 1 ? tracks.map((t) => ({ index: t.index, channels: t.channels, name: t.name })) : [];
}

/**
 * `audible`: not silent. `side`: the two channels are (near enough) each other upside down, as a mis-wired microphone
 * records them, so mixing them to one leaves nothing; this is the louder of the two, to be used alone. Null otherwise.
 */
export function hear(pcm: Buffer): { audible: boolean; side: 0 | 1 | null } {
  let peak = 0;
  let left = 0;
  let right = 0;
  let both = 0;
  for (let i = 0; i + 3 < pcm.length; i += 4) {
    const l = pcm.readInt16LE(i);
    const r = pcm.readInt16LE(i + 2);
    peak = Math.max(peak, Math.abs(l), Math.abs(r));
    left += l * l;
    right += r * r;
    both += ((l + r) / 2) ** 2;
  }
  const audible = peak > SILENT_PEAK;
  const cancels = audible && both < (CANCELLED_SHARE * (left + right)) / 2;
  return { audible, side: cancels ? (right > left ? 1 : 0) : null };
}

export type Chosen = { ok: true; track: AudioTrack | null; pick: SoundPick } | { ok: false; error: "timeout" | "ffmpeg_failed" };

/** The pick for a track whose channels cancel: one of them, on both sides, everywhere the sound is read. */
function heard(track: AudioTrack, side: 0 | 1 | null): SoundPick {
  const pick = pickOf(track);
  if (side === null) return pick;
  return { ...pick, fold: [pick.fold, `pan=stereo|c0=c${side}|c1=c${side}`].filter(Boolean).join(",") };
}

/**
 * The sound a clip is made from: the track the person chose (`wanted`; null track when the file has no such one), else
 * the first that is not silent (a screen recorder can put an empty system-sound track ahead of the microphone). Upload
 * processing and export both ask here, so the preview and the finished video have the same sound.
 */
export async function chooseAudio(input: string, probed: unknown, wanted?: number): Promise<Chosen> {
  const usable = usableTracks(probed);
  const tracks = wanted === undefined ? usable.slice(0, MAX_TRACKS) : usable.filter((t) => t.index === wanted);
  let first: { track: AudioTrack; pick: SoundPick } | null = null;
  for (const track of tracks) {
    const r = await run("ffmpeg", listenArgs(input, pickOf(track)), { timeoutMs: LIMITS.ffmpegTimeoutSec * 1000, maxStdout: (MAX_DECODE_SEC + 60) * WAVEFORM_RATE * 4 });
    if (r.timedOut) return { ok: false, error: "timeout" };
    // Not started or killed: the machine's trouble, and guessing here could pick another track than last time.
    if (r.code === null || r.code === -1) return { ok: false, error: "ffmpeg_failed" };
    const sound = r.code === 0 ? hear(r.stdout) : { audible: false, side: null };
    const pick = heard(track, sound.side);
    if (sound.audible) return { ok: true, track, pick };
    first ??= { track, pick };
  }
  return first ? { ok: true, ...first } : { ok: true, track: null, pick: {} };
}
