import { reconcileCuts } from "./anchors";
import type { Project } from "./types";

// Linear undo/redo over immutable Project snapshots. Projects are never mutated, so a snapshot is
// just a reference. Undo and redo restore the CONTENT of a snapshot but give it `version` = current + 1,
// so the version never goes backwards (autosave in Session 5 relies on that).

export interface History {
  readonly past: readonly Project[];
  readonly present: Project;
  readonly future: readonly Project[];
  readonly limit: number;
}

export function createHistory(initial: Project, limit = 200): History {
  return { past: [], present: initial, future: [], limit: Math.max(1, Math.floor(limit)) };
}

/**
 * Record a new state. Committing the same object (a no-op edit) changes nothing. Clears redo. What hangs on a cut
 * (nudges, cut sounds) is brought into line with the edit on the way (anchors.ts).
 */
export function commit(h: History, next: Project): History {
  if (next === h.present) return h;
  const past = [...h.past, h.present];
  return { past: past.length > h.limit ? past.slice(past.length - h.limit) : past, present: reconcileCuts(h.present, next), future: [], limit: h.limit };
}

export const canUndo = (h: History): boolean => h.past.length > 0;
export const canRedo = (h: History): boolean => h.future.length > 0;

export function undo(h: History): History {
  const prev = h.past[h.past.length - 1];
  if (prev === undefined) return h;
  return {
    past: h.past.slice(0, -1),
    present: { ...prev, version: h.present.version + 1 },
    future: [h.present, ...h.future],
    limit: h.limit,
  };
}

export function redo(h: History): History {
  const next = h.future[0];
  if (next === undefined) return h;
  return {
    past: [...h.past, h.present],
    present: { ...next, version: h.present.version + 1 },
    future: h.future.slice(1),
    limit: h.limit,
  };
}
