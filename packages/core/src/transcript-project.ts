import type { EditResult } from "./caption-edit";
import { createClip } from "./clips";
import { CoreError } from "./errors";
import { DOCUMENT_LIMITS, documentAssetIds, fitsDocument } from "./document";
import { buildTokens, clampWord, type BuildTokensOptions } from "./tokens";
import { assertValidProject } from "./validate";
import { fitSaved } from "./saved";
import type { Project, Timeline, Token } from "./types";

// Session 5: turning a transcript into project content.
//
// The Worker derives tokens once from the provider's words (deterministic ids `<assetId>-w<n>`)
// and stores them next to the raw response. The browser then merges them into the project with
// `addTranscript`, so the saved document has exactly one writer (the owner's autosave).

export type TranscriptTokenOptions = BuildTokensOptions;
export const transcriptTokens = (opts: TranscriptTokenOptions): Token[] => buildTokens(opts);

export const SCRIPT_FULL = "This project's script is full. Remove another video's script to make room.";

export const clipIdForAsset = (assetId: string): string => `clip-${assetId}`;

/**
 * Take one video's script out of the project: its words, the lines that play it, and what hangs on those lines. The
 * uploaded file stays. This is the only way to make room in a full project. One edit, so one Undo brings it back.
 */
export function removeTranscript(p: Project, assetId: string): EditResult {
  if (!p.tokens.some((t) => t.assetId === assetId)) return { project: p, changed: false, reason: "asset not in project" };
  const gone = new Set(p.sequence.filter((c) => c.assetId === assetId).map((c) => c.id));
  const next: Project = {
    ...p,
    tokens: p.tokens.filter((t) => t.assetId !== assetId),
    sequence: p.sequence.filter((c) => !gone.has(c.id)),
    excluded: [...new Set([...(p.excluded ?? []), assetId])].slice(-DOCUMENT_LIMITS.maxExcluded),
    version: p.version + 1,
  };
  const overlays = (p.overlays ?? []).filter((o) => !gone.has(o.clipId));
  if (overlays.length) next.overlays = overlays; else delete next.overlays;
  const sfx = (p.sfx ?? []).filter((s) => !(s.anchor.on === "cut" && gone.has(s.anchor.clipId)));
  if (sfx.length) next.sfx = sfx; else delete next.sfx;
  if (p.publish?.cover && (gone.has(p.publish.cover.clipId) || p.publish.cover.assetId === assetId)) {
    const { cover: _c, ...rest } = p.publish;
    if (rest.title || rest.caption || rest.hashtags.length || rest.coverTitle) next.publish = rest; else delete next.publish;
  }
  const fitted = fitSaved(next);
  assertValidProject(fitted);
  return { project: fitted, changed: true };
}

/**
 * A kept or older copy may name files that were deleted since: take out their words and whatever hangs on them, or no
 * save of it would be accepted. `existing` is every file of the project. `removed` counts the files taken out.
 */
export function withoutMissingAssets(p: Project, existing: ReadonlySet<string>): { project: Project; removed: number } {
  const missing = documentAssetIds(p).filter((id) => !existing.has(id));
  let next = p;
  for (const id of missing) {
    next = { ...removeTranscript(next, id).project };
    if (next.music?.assetId === id) next.music = null;
    const overlays = (next.overlays ?? []).filter((o) => o.assetId !== id);
    if (overlays.length) next.overlays = overlays; else delete next.overlays;
    const sfx = (next.sfx ?? []).filter((s) => s.assetId !== id);
    if (sfx.length) next.sfx = sfx; else delete next.sfx;
    if (next.publish?.cover?.assetId === id) {
      const { cover: _c, ...publish } = next.publish;
      next.publish = publish;
    }
    if (next.saved) next = withoutStored(next, id);
  }
  return { project: next, removed: missing.length };
}

/** What hangs on one file in the stored timelines. */
function withoutStored(p: Project, assetId: string): Project {
  const strip = <T extends Timeline>(t: T): T => {
    const out: T = { ...t, sequence: t.sequence.filter((c) => c.assetId !== assetId) };
    const overlays = t.overlays?.filter((o) => o.assetId !== assetId);
    if (overlays?.length) out.overlays = overlays; else delete out.overlays;
    const sfx = t.sfx?.filter((s) => s.assetId !== assetId);
    if (sfx?.length) out.sfx = sfx; else delete out.sfx;
    if (t.publish?.cover?.assetId === assetId) { const { cover: _c, ...rest } = t.publish; out.publish = rest; }
    return out;
  };
  const { clips, main } = p.saved!;
  return fitSaved({ ...p, saved: { ...p.saved!, clips: clips.map(strip), ...(main ? { main: strip(main) } : {}) } });
}

/**
 * Add one asset's transcript tokens to the project with a single clip over all of them.
 * Does nothing (same object, reason given) when the project already has tokens for that asset, so
 * repeating it after a reload, or from two tabs, cannot duplicate or overwrite edited text.
 * `verify: false` skips the validity and size checks. It is for the older undo steps of a project whose newest step
 * has just passed them: measuring every step would freeze the page for seconds on a big project.
 */
export function addTranscript(p: Project, assetId: string, tokens: readonly Token[], { verify = true } = {}): EditResult {
  if (tokens.length === 0) throw new CoreError("bad_range", "a transcript needs at least one token");
  if (tokens.some((t) => t.assetId !== assetId)) throw new CoreError("bad_range", "transcript tokens belong to another asset");
  if (p.tokens.some((t) => t.assetId === assetId)) return { project: p, changed: false, reason: "asset already in project" };
  const withTokens: Project = { ...p, tokens: [...p.tokens, ...tokens.map((t) => (t.text === undefined || clampWord(t.text) === t.text ? t : { ...t, text: clampWord(t.text) }))] };
  // Adding it on purpose (a paste, or "Add to script") ends the removal.
  if (withTokens.excluded?.includes(assetId)) {
    const rest = withTokens.excluded.filter((id) => id !== assetId);
    if (rest.length) withTokens.excluded = rest;
    else delete withTokens.excluded;
  }
  const line = { id: clipIdForAsset(assetId), firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id };
  // While a saved clip is open the new video's line joins the whole video, which is waiting, not the short clip.
  const next: Project = withTokens.saved?.open !== undefined && withTokens.saved.main
    ? { ...withTokens, version: withTokens.version + 1, saved: { ...withTokens.saved, main: { ...withTokens.saved.main, sequence: [...withTokens.saved.main.sequence.filter((c) => c.id !== line.id), { ...line, assetId, removed: [] }] } } }
    : createClip(withTokens, line);
  if (verify) {
    assertValidProject(next);
    if (!fitsDocument(next)) return { project: p, changed: false, reason: SCRIPT_FULL };
  }
  return { project: next, changed: true };
}
