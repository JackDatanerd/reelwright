import type { EditResult } from "./caption-edit";
import { createClip } from "./clips";
import { fitsDocument } from "./document";
import { CoreError } from "./errors";
import { buildTokens, clampWord, type BuildTokensOptions } from "./tokens";
import { assertValidProject } from "./validate";
import type { Project, Token } from "./types";

// Session 5: turning a transcript into project content.
//
// The Worker derives tokens once from the provider's words (deterministic ids `<assetId>-w<n>`)
// and stores them next to the raw response. The browser then merges them into the project with
// `addTranscript`, so the saved document has exactly one writer (the owner's autosave).

export type TranscriptTokenOptions = BuildTokensOptions;
export const transcriptTokens = (opts: TranscriptTokenOptions): Token[] => buildTokens(opts);

export const SCRIPT_FULL = "This project's script is full. Start a new project for this clip.";

export const clipIdForAsset = (assetId: string): string => `clip-${assetId}`;

/**
 * Add one asset's transcript tokens to the project with a single clip over all of them.
 * Does nothing (same object, reason given) when the project already has tokens for that asset, so
 * repeating it after a reload, or from two tabs, cannot duplicate or overwrite edited text.
 */
export function addTranscript(p: Project, assetId: string, tokens: readonly Token[]): EditResult {
  if (tokens.length === 0) throw new CoreError("bad_range", "a transcript needs at least one token");
  if (tokens.some((t) => t.assetId !== assetId)) throw new CoreError("bad_range", "transcript tokens belong to another asset");
  if (p.tokens.some((t) => t.assetId === assetId)) return { project: p, changed: false, reason: "asset already in project" };
  const withTokens: Project = { ...p, tokens: [...p.tokens, ...tokens.map((t) => (t.text === undefined || clampWord(t.text) === t.text ? t : { ...t, text: clampWord(t.text) }))] };
  const next = createClip(withTokens, { id: clipIdForAsset(assetId), firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
  assertValidProject(next);
  if (!fitsDocument(next)) return { project: p, changed: false, reason: SCRIPT_FULL };
  return { project: next, changed: true };
}
