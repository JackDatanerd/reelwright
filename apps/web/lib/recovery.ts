// A copy, in this browser, of edits the server does not have yet: a closed tab, a refused save or a change made in
// another tab must not throw work away. The editor offers it back the next time the project is opened.
import { parseDocument, serializeDocument, unknownFields, type Project } from "@reelwright/core";

const PREFIX = "rw-recovery:";
export interface Recovery { project: Project; base: number | null; at: number }

/** null removes the copy. */
export function keepRecovery(projectId: string, project: Project | null, base: number | null, now = Date.now()): void {
  try {
    if (!project) localStorage.removeItem(PREFIX + projectId);
    else localStorage.setItem(PREFIX + projectId, JSON.stringify({ base, at: now, document: serializeDocument(project) }));
  } catch {
    // No room (or no storage): an older copy would be offered as if it were the latest, so take it away.
    try { localStorage.removeItem(PREFIX + projectId); } catch { /* no storage at all */ }
  }
}

const content = (p: Project) => JSON.stringify(serializeDocument({ ...p, version: 0 }));

/** The copy worth offering over what the server has, or null. A copy that says the same is dropped. */
export function readRecovery(projectId: string, server: Project): Recovery | null {
  try {
    const raw = localStorage.getItem(PREFIX + projectId);
    if (!raw) return null;
    const v = JSON.parse(raw) as { base: number | null; at: number; document: unknown };
    if (unknownFields(v.document).length) return null; // kept for the newer page that can read it
    const parsed = parseDocument(v.document);
    if (parsed.ok && content(parsed.project) !== content(server)) return { project: parsed.project, base: v.base, at: v.at };
    localStorage.removeItem(PREFIX + projectId);
  } catch { /* an unreadable copy is no copy */ }
  return null;
}

/** Signing out, or deleting the account: nothing of the person's stays behind. */
export function clearRecoveries(): void {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX) || k.startsWith("rw-upload:")) localStorage.removeItem(k);
  } catch { /* no storage */ }
}
