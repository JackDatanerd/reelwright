// SPEC 4. All times are integer milliseconds. Tokens store SOURCE times;
// timeline (output) times are always derived through the time map.

export type TokenKind = "word" | "gap";

export interface Token {
  id: string;
  assetId: string;
  kind: TokenKind;
  /** Source time, integer ms. */
  start: number;
  end: number;
  text?: string;
  /** Confidence 0..1 when the transcriber supplies one. */
  conf?: number;
  /** Which voice said the word, as the transcriber told them apart ("speaker_0"). Only comparable within one video. */
  speaker?: string;
  /**
   * Caption break flag, meaning "break BEFORE this word" (Session 3).
   * force: a caption must start here. forbid: a caption must not start here.
   */
  break?: "force" | "forbid";
  /**
   * A 'forbid' set by "Join with the caption before": it stays joined even when the word that used to start the
   * caption is cut.
   */
  joined?: true;
  /**
   * The flag above was added by splitting or joining at another word (the id here), only to keep this break where
   * it was. Reversing that split or join takes it away again.
   */
  pin?: string;
  captionHidden?: boolean;
  /** Session 20: marked for emphasis (highlight, pop on stress). Styling only. */
  emphasis?: boolean;
  /** This word's own look in the captions. Styling only. */
  look?: WordLook;
  /** The person's own timing: ms the caption starting (inShift) or ending (outShift) at this word is moved. */
  inShift?: number;
  outShift?: number;
  /**
   * A word that sounds like a filler and stays: clean-up never offers it. "person": they unticked it. "language": the
   * video is in a language where "um" and "er" are real words.
   */
  keep?: "person" | "language";
  /** A held gap (e.g. a silent shot) that silence removal must skip. */
  hold?: boolean;
  /** Timing was not measured from audio: a hand-added word, or a neighbour whose span was shared with one (SPEC 5). */
  estimated?: boolean;
}

export interface Clip {
  id: string;
  assetId: string;
  firstTokenId: string;
  lastTokenId: string;
  /** Ids of tokens cut from this clip only. Reused lines have their own list. */
  removed: string[];
  /** Session 18: the section this line belongs to (Hook, Setup, or the owner's own word). Absent = none. */
  label?: string;
  /** Ids of pause tokens whose silence is shortened to TIGHT_PAUSE_MS in this clip (Session 10). Absent when none. */
  tightened?: string[];
  /**
   * Session 19: where (source ms) the piece of this clip that ends with a given word stops, keyed by that word's id.
   * Set by Nudge to beat, only ever inside the silence after the word. An entry that no longer fits (the word is no
   * longer the last one before a cut, or the silence changed) is ignored, not an error. Absent = the normal ends.
   */
  cutAt?: Record<string, number>;
  /**
   * Session 22: how fast this clip plays (see speed.ts). Keys in source ms, percent (100 = normal): one key is a constant
   * speed, two are a ramp. Absent = normal.
   */
  speed?: Array<{ t: number; pct: number }>;
  /** Session 20: this clip's effects (see fx.ts). Absent = none. */
  fx?: ClipFx;
  /**
   * Session 12: where the clip's sound starts and ends in the source, when that is not exactly the first
   * token's start / the last token's end. Only ever reaches INTO the silence next to the clip's tokens
   * (spanStart <= first.start, spanEnd >= last.end), so a split between two words can keep the short
   * silence between them (under the pause threshold it has no token). Absent = the token edges.
   */
  spanStart?: number;
  spanEnd?: number;
  /**
   * Session 14: keyframes for a 9:16 crop of this clip's picture (see reframe.ts). Absent = "Fit", the letterbox.
   * Keys are in source time, so reorder and reuse carry them and a split gives both halves the same path.
   */
  reframe?: { keys: Array<{ t: number; x: number; y?: number }> };
  /**
   * Session 17: framing for the 4:5 and 1:1 outputs (see ratio.ts). A ratio that is absent follows `reframe`.
   * "fit" is the whole picture even when 9:16 fills the frame.
   */
  /** "Whole picture" was chosen for 9:16 (never with `reframe`): "Reframe every clip" and the draft leave it alone. */
  wholePicture?: true;
  /**
   * The shapes whose crop positions Auto-reframe made and nobody has changed since. Only these can be said to have been
   * outrun when the line gets longer than what was followed. Never changes the picture.
   */
  followed?: Array<"9:16" | "4:5" | "1:1">;
  reframeAt?: Partial<Record<"4:5" | "1:1", { keys: Array<{ t: number; x: number; y?: number }> } | "fit">>;
}

/** Sound processing applied to the exported video (Session 10). The source files are never changed. */
export interface AudioSettings {
  /** Bring the whole video to -14 LUFS. */
  loudness: boolean;
  /** Reduce steady background noise. */
  denoise: boolean;
}

/** Session 13: the music track under the voice. The file is an audio asset of the project; it is never changed. */
export interface MusicSettings {
  /** An asset of kind "audio" in the same project. */
  assetId: string;
  /** Level of the music before ducking, in whole dB (<= 0). */
  gainDb: number;
  /** Lower the music while someone speaks, from the word times (see music.ts). */
  duck: { on: boolean; amountDb: number };
  /** Session 20: beat and hit times of this track (ms), saved when effects use them. Dropped when the track changes. */
  triggers?: { beats: number[]; hits: number[] };
  /** The person's correction of the detected tempo (beats.ts scaleBeats). Absent = as heard. Dropped with the track. */
  tempo?: "half" | "half_off" | "double";
  /** Where in the track the video starts (ms). Absent = at its beginning. */
  startMs?: number;
  /** Play the track again from its beginning when it runs out, until the video ends. */
  loop?: true;
  /** Which of the first four beats on the timeline starts a bar (Loop 4 beats). Absent = the first. */
  bar?: 1 | 2 | 3;
}

/** Session 20: effects on one clip. */
export interface ClipFx {
  /** Zoomed in for the whole clip. */
  punch?: boolean;
  /** Punch in on each beat or hit and ease back out (instead of the whole clip). */
  punchOn?: "beat" | "hit";
  /** Whip-pan from the clip before into this one. */
  whip?: boolean;
  shake?: "beat" | "hit";
  flash?: "beat" | "hit";
}

/** Session 23: what a sound effect is placed on. */
export type SfxAnchor =
  /** The cut after this word of this line; it follows the cut through edits. */
  | { on: "cut"; clipId: string; wordId: string }
  /** A beat of the music: a timeline time, which edits do not move. */
  | { on: "beat"; atMs: number }
  /** Session 24: the very start of the video. */
  | { on: "start" };

/** Session 23: one sound effect (see sfx.ts). Exactly one of `builtin` and `assetId`. */
export interface Sfx {
  id: string;
  builtin?: "riser" | "hit" | "whoosh";
  /** An asset of kind "audio" in the same project, at most 10 s. */
  assetId?: string;
  /** Where an uploaded file came from and under what licence. Required with `assetId`. */
  licence?: string;
  /** The moment inside the file (ms) that lands on the mark. */
  hitMs: number;
  anchor: SfxAnchor;
  gainDb: number;
}

/** Session 26: the frame chosen as the cover, as a moment of the SOURCE (see publish.ts). */
export interface PublishCover { clipId: string; assetId: string; srcMs: number   /** The end card was chosen. The source moment above is used if there is no end card any more. */
  card?: true;
}

/** Session 26: what is prepared for a post. It never changes the video. */
export interface Publish {
  /** Drawn on the cover when `coverTitle` is on. */
  title: string;
  caption: string;
  /** Without "#". */
  hashtags: string[];
  cover?: PublishCover;
  coverTitle?: true;
}

/** Session 21: a second picture over the voice, on some words of one clip (see broll.ts). */
export interface Overlay {
  id: string;
  /** The line it sits on: a reused line has its own B-roll. */
  clipId: string;
  firstTokenId: string;
  lastTokenId: string;
  /** A video of this project. Only its picture is used; its sound is never heard. */
  assetId: string;
  /** Where in that video it starts (ms). */
  srcStartMs: number;
  /** Reaches back to the line's start / on to its end, not just to the word (while no other word is in the way). */
  fromStart?: true;
  toEnd?: true;
  /**
   * Set by split and join only: at this end (or both) it also covers the quiet that no word holds: a pause it names
   * there, or the short silence beside its word.
   */
  pauses?: "in" | "out" | "both";
  /** The whole picture with black bars. Absent = fill the frame. */
  fit?: true;
}

export interface Project {
  /** Text on screen over the timeline. */
  titles?: Title[];
  /** Grouped by asset, in source-time order within each asset. */
  tokens: Token[];
  sequence: Clip[];
  /** null = no music. */
  music: MusicSettings | null;
  /** Placeholder until Session 7. */
  captionStyle: Record<string, unknown>;
  version: number;
  /** Absent means DEFAULT_AUDIO_SETTINGS. */
  audio?: AudioSettings;
  /** Session 21: B-roll. Absent = none. */
  overlays?: Overlay[];
  /** Videos whose script was removed from the project: their transcript is not added again. Absent = none. */
  excluded?: string[];
  /** Session 23: sound effects. Absent = none. */
  sfx?: Sfx[];
  /** Session 26: title, post text and cover. Absent = none. */
  publish?: Publish;
  /** Session 27: logo, colours, font and end card (brand.ts). Absent = none. */
  brand?: Brand;
  /** Several short videos kept from the same material (saved.ts). Absent = none. */
  saved?: SavedClips;
}

/** What differs between one video made from the project and another. */
export interface Timeline {
  titles?: Title[];
  sequence: Clip[];
  overlays?: Overlay[];
  sfx?: Sfx[];
  publish?: Publish;
}
export interface SavedClip extends Timeline { id: string; name: string }
export interface SavedClips {
  clips: SavedClip[];
  /** The clip whose timeline is the project's own right now. Its entry is empty meanwhile. */
  open?: string;
  /** The whole video's timeline, while a clip is open. */
  main?: Timeline;
}

export interface BrandColors { text?: string; accent?: string; outline?: string; panel?: string }
export interface BrandEndCard { lines: string[]; ms: number }
export interface Brand {
  colors?: BrandColors;
  /** A bundled font id. */
  font?: string;
  /** A PNG data URL. */
  logo?: string;
  endCard?: BrandEndCard;
}

export function emptyProject(): Project {
  return { tokens: [], sequence: [], music: null, captionStyle: {}, version: 0 };
}

export interface WordLook {
  /** "#rrggbb". */
  color?: string;
  /** A highlight behind the word, "#rrggbb". */
  bg?: string;
  /** Size beside the other words, 0.6 to 1.8. */
  scale?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
}

/** Text on screen (titles.ts). */
export interface Title {
  id: string;
  /** May hold line breaks. */
  text: string;
  /** Ms from the start of the video. */
  start: number;
  duration: number;
  /** Read by templates, like `captionStyle`. */
  style: Record<string, unknown>;
}
