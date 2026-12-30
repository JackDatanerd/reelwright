import { applyCleanup, suggestCleanup } from "./cleanup";
import { needsFraming } from "./ratio";
import { applyReframePath } from "./reframe-edit";
import type { ReframeKey } from "./reframe";
import { createTimeMap } from "./timemap";
import type { Project } from "./types";

// Session 15: the draft. Raw footage becomes a cleaned, framed project in ONE step that the editor commits as ONE undo step.
// Nothing here is new editing: it only calls Session 10 (clean-up) and Session 14 (reframe) for one video's clips, so every part
// of a draft can also be taken back with the controls those sessions already have.

/** What the face step found for the video. `path` is a planned crop path; the other three leave the framing alone. */
export type DraftFaces =
  | { kind: "path"; path: readonly ReframeKey[] }
  | { kind: "tall" }
  | { kind: "no_face" }
  | { kind: "unavailable" };

export interface DraftReport {
  assetId: string;
  /** Clips of this video that the draft worked on. */
  clips: number;
  fillersCut: number;
  pausesShortened: number;
  /** Playing time taken out by the clean-up. */
  savedMs: number;
  framing: "followed" | "kept" | "tall" | "no_face" | "unavailable" | "full";
}

export interface DraftResult { project: Project; changed: boolean; report: DraftReport }

/**
 * Apply the draft to the clips of one video: cut the fillers, shorten the long pauses, and (when a path was found) frame the clip
 * on the main face. A clip that already has framing keeps it. Clips of other videos are not touched. Pure.
 */
export function applyDraft(p: Project, assetId: string, faces: DraftFaces): DraftResult {
  const mine = new Set(p.sequence.filter((c) => c.assetId === assetId).map((c) => c.id));
  const before = createTimeMap(p).duration;
  const chosen = suggestCleanup(p).filter((s) => mine.has(s.clipId) && !s.estimated);
  let cur = chosen.length ? applyCleanup(p, chosen) : p;

  let framing: DraftReport["framing"] = faces.kind === "path" ? "kept" : faces.kind;
  if (faces.kind === "path") {
    for (const clip of cur.sequence) {
      if (clip.assetId !== assetId || !needsFraming(clip, "9:16")) continue;
      const r = applyReframePath(cur, clip.id, faces.path);
      if (r.changed) { cur = r.project; if (framing !== "full") framing = "followed"; }
      else if (r.note === "project_full") framing = "full";
    }
  }
  const report: DraftReport = {
    assetId,
    clips: mine.size,
    fillersCut: chosen.filter((s) => s.kind === "filler").length,
    pausesShortened: chosen.filter((s) => s.kind === "pause").length,
    savedMs: Math.max(0, before - createTimeMap(cur).duration),
    framing,
  };
  return { project: cur, changed: cur !== p, report };
}
