// Which of a file's sound tracks is used, and how one with many channels becomes stereo. Upload processing and export
// both ask here, so the preview and the finished video are made from the same sound.

export interface AudioTrack {
  /** Position among the file's audio streams (FFmpeg's `0:a:<index>`). */
  index: number;
  codec: string | null;
  channels: number;
  layout: string | null;
  /** The track's own name or language, when the file gives one. */
  name: string | null;
}

/** ffprobe gives a stream it has no decoder for no codec name, or "unknown". */
export const decodable = (codec: string | null | undefined): boolean => !!codec && codec !== "unknown" && codec !== "none";

/** Names that say nothing: what muxers write when the person named nothing. */
const DEFAULT_NAMES = /^(sound ?handler|core media audio|soundhandler|audio( handler)?|und|iso media file produced by.*)$/i;

function trackName(tags: { title?: string; handler_name?: string; language?: string } | undefined): string | null {
  const name = [tags?.title, tags?.handler_name, tags?.language].map((t) => t?.trim()).find((t) => t && !DEFAULT_NAMES.test(t));
  return name ? name.slice(0, 40) : null;
}

export function audioTracks(probed: unknown): AudioTrack[] {
  const streams = (probed as { streams?: Array<{ codec_type?: string; codec_name?: string; channels?: number; channel_layout?: string; tags?: { title?: string; handler_name?: string; language?: string } }> } | null)?.streams;
  if (!Array.isArray(streams)) return [];
  return streams.filter((s) => s.codec_type === "audio")
    .map((s, index) => ({ index, codec: s.codec_name ?? null, channels: s.channels ?? 0, layout: s.channel_layout ?? null, name: trackName(s.tags) }));
}

/**
 * The filter that must come first for a track with more than two channels; null for mono and stereo, which are used as
 * they are. FFmpeg can mix down a layout it knows. A recorder's unnamed set of channels (or a very large one, which the
 * AAC encoder refuses and browsers cannot play) is mixed by hand: even channels left, odd channels right.
 */
export function foldDown(t: Pick<AudioTrack, "channels" | "layout">): string | null {
  if (t.channels <= 2) return null;
  if (t.layout && t.layout !== "unknown" && t.channels <= 8) return "aformat=channel_layouts=stereo";
  const side = (first: number) => Array.from({ length: t.channels }, (_, i) => i).filter((i) => i % 2 === first).map((i) => `c${i}`).join("+");
  return `pan=stereo|c0<${side(0)}|c1<${side(1)}`;
}

/** A sound track the person can choose, as stored with the clip. `index` is its position among the file's sound tracks. */
export interface SoundTrack { index: number; channels: number; name: string | null }
