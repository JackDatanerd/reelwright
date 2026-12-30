import { LIMITS, MAX_DECODE_SEC, WAVEFORM_RATE, audioTracks, decodable, foldDown, waveformPcmArgs, type AudioTrack, type SoundPick } from "@reelwright/media";
import { run } from "./exec";

/** Quieter than this everywhere (about -60 dBFS) is an empty track. */
const SILENT_PEAK = 33;
/** Tracks listened to before settling for the first. */
const MAX_TRACKS = 8;

export const pickOf = (t: AudioTrack | null): SoundPick => (t ? { audioIndex: t.index, fold: foldDown(t), ...(t.channels === 1 ? { mono: true } : {}) } : {});

/** The tracks FFmpeg can decode, in the file's order. */
export const usableTracks = (probed: unknown): AudioTrack[] => audioTracks(probed).filter((t) => decodable(t.codec));

function hasSound(pcm: Buffer): boolean {
  for (let i = 0; i + 1 < pcm.length; i += 2) if (Math.abs(pcm.readInt16LE(i)) > SILENT_PEAK) return true;
  return false;
}

/**
 * The track a clip's sound is read from: the first that is not silent (a screen recorder can put an empty system-sound
 * track ahead of the microphone). One track needs no listening. Null when the file has none that can be decoded.
 */
export async function chooseAudio(input: string, probed: unknown): Promise<{ ok: true; track: AudioTrack | null } | { ok: false; error: "timeout" | "ffmpeg_failed" }> {
  const tracks = usableTracks(probed).slice(0, MAX_TRACKS);
  if (tracks.length > 1) {
    for (const track of tracks) {
      const r = await run("ffmpeg", waveformPcmArgs(input, pickOf(track)), { timeoutMs: LIMITS.ffmpegTimeoutSec * 1000, maxStdout: (MAX_DECODE_SEC + 60) * WAVEFORM_RATE * 2 });
      if (r.timedOut) return { ok: false, error: "timeout" };
      // Not started or killed: the machine's trouble, and guessing here could pick another track than last time.
      if (r.code === null || r.code === -1) return { ok: false, error: "ffmpeg_failed" };
      if (r.code === 0 && hasSound(r.stdout)) return { ok: true, track };
    }
  }
  return { ok: true, track: tracks[0] ?? null };
}
