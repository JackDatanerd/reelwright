// Session 13: the parts of the music feature that need no React, so they can be tested.
import type { Span } from "@reelwright/core";

export interface MusicFile { id: string; filename: string; status: string; durationMs: number | null }

/** Content type for the signed upload: what the browser says, else by extension (some browsers leave it empty for .m4a / .ogg). */
export function contentTypeFor(file: { name: string; type: string }): string {
  if (file.type) return file.type;
  const ext = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : "";
  return ({ mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", mkv: "video/x-matroska" } as Record<string, string>)[ext] ?? "video/mp4";
}

/** The preview plays from an <audio> element; it is moved back into step when it has drifted this far from the playhead (ms). */
export const MUSIC_DRIFT_MS = 200;
export const needsResync = (audioMs: number, timelineMs: number): boolean => Math.abs(audioMs - timelineMs) > MUSIC_DRIFT_MS;

/** Where in the track the preview should be at timeline time `t`; null = the track is over. */
export function trackPosition(t: number, startMs: number, trackMs: number, loop: boolean): number | null {
  const at = t + startMs;
  if (at < trackMs) return at;
  return loop && trackMs > 0 ? at % trackMs : null;
}

/** HTMLMediaElement.volume is 0..1 and cannot amplify; the music level is never above full scale, but clamp anyway. */
export const elementVolume = (gain: number): number => (Number.isFinite(gain) ? Math.min(1, Math.max(0, gain)) : 0);

export const LANE_MAX_BLOCKS = 400;

/** Where the music lane draws, as shares of the timeline's width. A track shorter than the video stops early. */
export function laneGeometry(totalMs: number, trackMs: number | null, blocks: readonly Span[]): { widthPct: number; ducks: Array<{ leftPct: number; widthPct: number }> } {
  const total = Math.max(1, totalMs);
  const widthPct = trackMs === null ? 100 : Math.min(100, (Math.max(0, trackMs) / total) * 100);
  const ducks = blocks.length > LANE_MAX_BLOCKS ? [] : blocks.map((b) => ({ leftPct: (b.start / total) * 100, widthPct: Math.max(0.2, ((b.end - b.start) / total) * 100) }));
  return { widthPct, ducks };
}

export const MUSIC_TEXT = {
  unsupported: "Use an MP3, M4A, WAV or OGG file.",
  tooBig: "Music files can be at most 50 MB.",
  tooLong: "Music can be at most 10 minutes.",
  notAudio: "That file is not an audio file we can read.",
  noAudio: "That file has no audio track.",
  playFailed: "The music could not be played in the preview. The export is not affected.",
} as const;

/** The sentence for an error code from a music upload or its processing. Codes that mean the same for clips fall through to `other`. */
export function explainMusic(code: string, other: (code: string) => string): string {
  switch (code) {
    case "unsupported_extension": case "unsupported_content_type": return MUSIC_TEXT.unsupported;
    case "too_large": return MUSIC_TEXT.tooBig;
    case "too_long": return MUSIC_TEXT.tooLong;
    case "not_audio": return MUSIC_TEXT.notAudio;
    case "no_audio_stream": return MUSIC_TEXT.noAudio;
    default: return other(code);
  }
}
