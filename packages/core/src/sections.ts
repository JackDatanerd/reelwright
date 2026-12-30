// Session 18: section labels on script lines. A line is one clip; the label lives on the clip, so it moves with it.
import { cleanString, cutUnits } from "./text";
import type { Project } from "./types";

export const SECTION_LABELS = ["Hook", "Setup", "Proof", "Payoff", "CTA"] as const;
export const LABEL_MAX = 30;

// What cannot be stored comes out first: taken out after, it could leave two spaces where the next load sees one.
export const cleanLabel = (text: string): string => cutUnits(cleanString(text).replace(/\s+/g, " ").trim(), LABEL_MAX).trim();

/** Set or clear ("") the labels of some clips. One new version, or the same project when nothing differs. */
export function setLabels(p: Project, labels: Readonly<Record<string, string>>): { project: Project; changed: boolean } {
  let changed = false;
  const sequence = p.sequence.map((clip) => {
    const given = labels[clip.id];
    if (given === undefined) return clip;
    const label = cleanLabel(given);
    if (label === (clip.label ?? "")) return clip;
    changed = true;
    const next = { ...clip };
    if (label) next.label = label;
    else delete next.label;
    return next;
  });
  return changed ? { project: { ...p, sequence, version: p.version + 1 }, changed } : { project: p, changed };
}

/** A guess by position alone, for unlabelled lines only. Never stored until accepted. */
export function suggestLabels(p: Project): Record<string, string> {
  const n = p.sequence.length;
  const out: Record<string, string> = {};
  p.sequence.forEach((clip, i) => {
    if (clip.label) return;
    out[clip.id] = i === 0 ? "Hook" : i === n - 1 ? "CTA" : i === 1 ? "Setup" : i === n - 2 ? "Payoff" : "Proof";
  });
  return out;
}
