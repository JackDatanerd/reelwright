import type { CaptionOptions } from "./chunker";
import { deriveClipCaptions } from "./captions";
import { mergeCaption, splitCaption, type EditResult } from "./caption-edit";
import { CoreError } from "./errors";
import type { Project } from "./types";

// Session 6: what the Enter (split) and Backspace (merge) keys do. They act on the word under the
// playhead. Never throws; says why when nothing happens, so the UI can tell the person.

export type CaptionKeyNote = "no_word" | "clip_start" | "already_starts" | "not_shown" | "too_long";

export interface CaptionKeyResult extends EditResult {
  note?: CaptionKeyNote;
}

export const CAPTION_KEY_MESSAGE: Record<CaptionKeyNote, string> = {
  no_word: "Click a word, or pause on one, then press Enter to start a new caption there.",
  clip_start: "A caption always starts at the start of a clip, so there is nothing to change here.",
  already_starts: "A caption already starts on this word. Press Backspace to join it to the one before.",
  not_shown: "This word is not in a caption (it is cut or hidden).",
  too_long: "Those two captions are too long to be one.",
};

const same = (project: Project, note: CaptionKeyNote): CaptionKeyResult => ({ project, changed: false, note });

/** Start a new caption on the given word. */
export function splitAtWord(p: Project, clipId: string, tokenId: string | null, options?: CaptionOptions): CaptionKeyResult {
  if (tokenId === null) return same(p, "no_word");
  try {
    const caps = deriveClipCaptions(p, clipId, options);
    const i = caps.findIndex((c) => c.tokenIds.includes(tokenId));
    if (i < 0) return same(p, "not_shown");
    if (caps[i]!.firstTokenId === tokenId) return same(p, i === 0 ? "clip_start" : "already_starts");
    return splitCaption(p, clipId, tokenId, options);
  } catch (e) {
    if (e instanceof CoreError) return same(p, "not_shown");
    throw e;
  }
}

/** Join the caption that holds the given word to the caption before it. */
export function mergeAtWord(p: Project, clipId: string, tokenId: string | null, options?: CaptionOptions): CaptionKeyResult {
  if (tokenId === null) return same(p, "no_word");
  try {
    const caps = deriveClipCaptions(p, clipId, options);
    const i = caps.findIndex((c) => c.tokenIds.includes(tokenId));
    if (i < 0) return same(p, "not_shown");
    if (i === 0) return same(p, "clip_start");
    const merged = mergeCaption(p, clipId, caps[i]!.firstTokenId, options);
    return merged.changed ? merged : same(p, "too_long");
  } catch (e) {
    if (e instanceof CoreError) return same(p, "not_shown");
    throw e;
  }
}
