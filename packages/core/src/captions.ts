import { chunkWords, resolveOptions, type CaptionOptions, type ChunkWord, type ResolvedCaptionOptions, type StartReason } from "./chunker";
import { CoreError } from "./errors";
import { createTimeMap, type TimeMap } from "./timemap";
import type { Clip, Project, Token, WordLook } from "./types";

// SPEC 5: captions are DERIVED runs of surviving words, never stored. Call deriveCaptions
// whenever the project, the cuts, the flags or the template limits change.

/** One visible word of a caption, on the timeline (what the renderer needs to light the word being spoken). */
export interface CaptionWord {
  tokenId: string;
  text: string;
  /** Timeline ms. */
  start: number;
  end: number;
  /** Session 20: marked for emphasis. */
  emphasis?: true;
  look?: WordLook;
}

export interface Caption {
  clipId: string;
  assetId: string;
  firstTokenId: string;
  lastTokenId: string;
  /** Visible surviving words, in order. */
  tokenIds: string[];
  /** The same words with their timeline times; `words.map(w => w.text).join(" ") === text`. */
  words: CaptionWord[];
  text: string;
  /** Why a caption starts here, so every automatic decision is visible (SPEC 3). */
  startReason: StartReason;
  /** Source times: first word start, last word end. */
  srcStart: number;
  srcEnd: number;
  /** Timeline ms. start = first word start; wordEnd = last word end; end = wordEnd + hold. */
  start: number;
  wordEnd: number;
  end: number;
  hold: number;
}

export interface ClipWords {
  clip: Clip;
  words: ChunkWord[];
  tokens: Token[];
}

export type FlagOverride = { tokenId: string; flag: "force" | "forbid" | null };

function clipRange(p: Project, clip: Clip): Token[] {
  const first = p.tokens.findIndex((t) => t.id === clip.firstTokenId);
  const last = p.tokens.findIndex((t) => t.id === clip.lastTokenId);
  return p.tokens.slice(first, last + 1);
}

/**
 * A clip's visible words with their effective break flags.
 * Effective flag = the word's own flag, else the flag of the cut or hidden words just before it
 * (SPEC 5: a cut word's flag applies to the next surviving word at display time; storage is not moved).
 * `override` replaces one word's OWN flag (null = pretend it has none); used to ask "would it break anyway?".
 */
export function clipWords(p: Project, tm: TimeMap, clip: Clip, override?: FlagOverride): ClipWords {
  const cut = new Set(clip.removed);
  const words: ChunkWord[] = [];
  const tokens: Token[] = [];
  let carried: "force" | "forbid" | undefined;
  let prevEnd = tm.clipStart(clip.id);
  // A hidden word is not shown, but it is speech: only the real silence around it counts as a pause.
  let heardTo: number | undefined; // end of the last hidden word since the last shown one
  let quiet = 0; // the longest silence since the last shown word

  for (const t of clipRange(p, clip)) {
    if (t.kind !== "word") continue;
    if (cut.has(t.id) || t.captionHidden === true) {
      if (t.break !== undefined) carried = t.break;
      if (!cut.has(t.id)) {
        const from = tm.toTimeline(clip.id, t.start, "start");
        if (from !== null) quiet = Math.max(quiet, from - (heardTo ?? prevEnd));
        heardTo = tm.toTimeline(clip.id, t.end, "end") ?? heardTo;
      }
      continue;
    }
    const own = override !== undefined && override.tokenId === t.id ? (override.flag ?? undefined) : t.break;
    // A 'forbid' meant "no break between me and the word before". If that word is now gone and it started a
    // caption, the break stays, unless the 'forbid' came from an explicit Join.
    const flag = own === "forbid" && carried === "force" && t.joined !== true ? carried : (own ?? carried);
    carried = undefined;

    const start = tm.toTimeline(clip.id, t.start, "start") ?? tm.toTimeline(clip.id, t.start, "end") ?? prevEnd;
    const end = Math.max(start, tm.toTimeline(clip.id, t.end, "end") ?? tm.toTimeline(clip.id, t.end, "start") ?? start);
    prevEnd = end;
    const w: ChunkWord = { text: t.text ?? "", start, end };
    if (flag !== undefined) w.flag = flag;
    if (heardTo !== undefined) w.pauseBefore = Math.max(quiet, w.start - heardTo);
    heardTo = undefined;
    quiet = 0;
    words.push(w);
    tokens.push(t);
  }
  return { clip, words, tokens };
}

/** Token ids that start a caption in one clip. */
export function captionStartIds(p: Project, tm: TimeMap, clip: Clip, opts: ResolvedCaptionOptions, override?: FlagOverride): Set<string> {
  const { words, tokens } = clipWords(p, tm, clip, override);
  return new Set(chunkWords(words, opts).map((s) => tokens[s.index]!.id));
}

export function deriveCaptions(p: Project, options?: CaptionOptions): Caption[] {
  const opts = resolveOptions(options);
  const tm = createTimeMap(p);
  const out: Caption[] = [];

  for (const clip of p.sequence) {
    const { words, tokens } = clipWords(p, tm, clip);
    const starts = chunkWords(words, opts);
    const mine: Caption[] = [];
    starts.forEach((s, k) => {
      const endIdx = (starts[k + 1]?.index ?? words.length) - 1;
      const first = tokens[s.index]!;
      const last = tokens[endIdx]!;
      const wordEnd = words[endIdx]!.end;
      mine.push({
        clipId: clip.id,
        assetId: clip.assetId,
        firstTokenId: first.id,
        lastTokenId: last.id,
        tokenIds: tokens.slice(s.index, endIdx + 1).map((t) => t.id),
        words: words.slice(s.index, endIdx + 1).map((w, i) => ({ tokenId: tokens[s.index + i]!.id, text: w.text, start: w.start, end: w.end, ...(tokens[s.index + i]!.emphasis ? { emphasis: true as const } : {}), ...(tokens[s.index + i]!.look ? { look: tokens[s.index + i]!.look } : {}) })),
        text: words.slice(s.index, endIdx + 1).map((w) => w.text).join(" "),
        startReason: s.reason,
        srcStart: first.start,
        srcEnd: last.end,
        start: words[s.index]!.start,
        wordEnd,
        end: wordEnd,
        hold: 0,
      });
    });
    // Hold: stay up a little after the last word, never into the next caption or past the clip.
    const clipEnd = tm.clipEnd(clip.id);
    const ends = new Set(tokens.filter((t) => t.estimated).map((t) => t.id));
    mine.forEach((c, k) => {
      // An estimated end was not measured: it is the cue's own end (SRT paste, 18b) or a hand-added word. Add nothing to it.
      if (opts.exact || ends.has(c.lastTokenId)) return;
      const limit = mine[k + 1]?.start ?? clipEnd;
      c.hold = Math.max(0, Math.min(opts.holdMs, limit - c.wordEnd));
      c.end = c.wordEnd + c.hold;
    });
    out.push(...mine);
  }
  return out;
}

/** Captions of one clip only. */
export function deriveClipCaptions(p: Project, clipId: string, options?: CaptionOptions): Caption[] {
  if (!p.sequence.some((c) => c.id === clipId)) throw new CoreError("unknown_clip", `no clip ${clipId}`);
  return deriveCaptions(p, options).filter((c) => c.clipId === clipId);
}
