import { reconcileCuts } from "./anchors";
import { fitsDocument, overfills } from "./document";
import type { Project } from "./types";

// Linear undo/redo over immutable Project snapshots. Projects are never mutated, so a snapshot is
// just a reference. Undo and redo restore the CONTENT of a snapshot but give it `version` = current + 1,
// so the version never goes backwards (autosave in Session 5 relies on that).

export interface History {
  readonly past: readonly Project[];
  readonly present: Project;
  readonly future: readonly Project[];
  readonly limit: number;
  /** The newest step came from a control that reports as it moves; more of the same soon after joins it. */
  readonly merge?: HistoryMerge;
  /** Goes up each time an edit is refused because the project could no longer be saved; the editor says so. */
  readonly refused?: number;
}

export interface HistoryMerge { key: string; at: number }
/** Changes from one control this close together are one Undo step. */
export const HISTORY_MERGE_MS = 1000;
/** Said when an edit is refused for the same reason. */
export const EDIT_TOO_BIG = "This project is as big as it can get, so that change was not made. Remove another video's script (Script tab) to make room.";
/** Said when Undo or Redo would lead to a project too big to save (a script added since that step). */
export const STEP_TOO_BIG = "That step no longer fits now that another video's script has been added. Remove a script (Script tab) to make room.";

/** Equal but for the autosave version. What an edit did not touch is the same object, so this is cheap. */
function sameContent(a: unknown, b: unknown, top = true): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => (top && k === "version") || sameContent(x[k], y[k], false));
}

export function createHistory(initial: Project, limit = 200): History {
  return { past: [], present: initial, future: [], limit: Math.max(1, Math.floor(limit)) };
}

/**
 * Record a new state. Committing the same object, or one that says the same (a no-op edit), changes nothing. Clears redo. What hangs on a cut
 * (nudges, cut sounds) is brought into line with the edit on the way (anchors.ts).
 */
export function commit(h: History, next: Project, merge?: HistoryMerge,
  /** For a copy the person kept and asked to have back: it is taken even when too large to save, and they then make room. */
  oversize = false): History {
  if (next === h.present) return h;
  const present = reconcileCuts(h.present, next);
  if (!oversize && overfills(h.present, present)) return { ...h, refused: (h.refused ?? 0) + 1 };
  const tag = merge ? { merge } : {};
  if (merge && h.merge?.key === merge.key && merge.at - h.merge.at <= HISTORY_MERGE_MS && h.past.length) {
    // Moved and moved back: the step would do nothing, so it is taken away. The next move starts a new one.
    if (sameContent(h.past[h.past.length - 1], present)) return { past: h.past.slice(0, -1), present, future: [], limit: h.limit };
    return { past: h.past, present, future: [], limit: h.limit, ...tag };
  }
  // Changes that cancel each other out: a step that would undo nothing is not made.
  if (sameContent(h.present, present)) return h;
  const past = [...h.past, h.present];
  return { past: past.length > h.limit ? past.slice(past.length - h.limit) : past, present, future: [], limit: h.limit, ...tag };
}

export const canUndo = (h: History): boolean => h.past.length > 0;
export const canRedo = (h: History): boolean => h.future.length > 0;

export function undo(h: History): History {
  const prev = h.past[h.past.length - 1];
  if (prev === undefined || (!fitsDocument(prev) && fitsDocument(h.present))) return h;
  return {
    past: h.past.slice(0, -1),
    present: { ...prev, version: h.present.version + 1 },
    future: [h.present, ...h.future],
    limit: h.limit,
  };
}

export function redo(h: History): History {
  const next = h.future[0];
  if (next === undefined || (!fitsDocument(next) && fitsDocument(h.present))) return h;
  return {
    past: [...h.past, h.present],
    present: { ...next, version: h.present.version + 1 },
    future: h.future.slice(1),
    limit: h.limit,
  };
}
