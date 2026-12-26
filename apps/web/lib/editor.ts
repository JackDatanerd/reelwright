// Session 5: editor state that does not need React, so it can be tested.
import { addTranscript, parseDocument, serializeDocument, type History, type Project, type Token } from "@reelwright/core";

export const emptyProject = (): Project => ({ tokens: [], sequence: [], music: null, captionStyle: {}, version: 0 });

export function readDocument(r: { version: number | null; document: unknown }): { project: Project; saved: number | null } {
  if (r.version === null) return { project: emptyProject(), saved: null };
  const parsed = parseDocument(r.document);
  if (!parsed.ok) throw new Error(parsed.reason); // never autosave over a document we cannot read
  return { project: parsed.project, saved: r.version };
}

/** Add a transcript to every snapshot, so that undo cannot remove it and typo history survives. */
export function mergeTranscript(h: History, assetId: string, tokens: Token[]): History {
  if (h.present.tokens.some((t) => t.assetId === assetId)) return h;
  const add = (p: Project) => addTranscript(p, assetId, tokens).project;
  const present = add(h.present);
  if (present === h.present) return h; // nothing to add, or the project's script is full
  return { ...h, past: h.past.map(add), present, future: h.future.map(add) };
}

export type SaveState = "saved" | "unsaved" | "saving" | "offline" | "conflict" | "rejected";
type Put = (body: { expectedVersion: number | null; document: unknown }) => Promise<unknown>;

/** Debounced autosave with one request in flight. A conflict or rejection stops it: nothing is overwritten. */
export function createSaver(saved: number | null, put: Put, onState: (s: SaveState) => void, delayMs = 800, retryMs = 5000) {
  let latest: Project | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  // A save whose answer never came: it may be in the database. The same thing is sent again first; the server says
  // yes to a repeat, where a newer version on the old base would look like someone else's change.
  let unconfirmed: Project | null = null;
  let stopped = false;
  let state: SaveState = "saved";
  const set = (s: SaveState) => { state = s; onState(s); };
  const arm = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => void flush(), ms); };

  async function flush(): Promise<void> {
    clearTimeout(timer);
    if (busy || stopped || !latest) return;
    const project = unconfirmed ?? latest;
    busy = true;
    set("saving");
    try {
      await put({ expectedVersion: saved, document: serializeDocument(project) });
      saved = project.version;
      unconfirmed = null;
      if (latest === project) { latest = null; set("saved"); } else arm(0);
    } catch (e) {
      const status = (e as { status?: number }).status ?? 0;
      if (status === 409 || (status >= 400 && status < 500 && status !== 401 && status !== 429)) {
        stopped = true;
        set(status === 409 ? "conflict" : "rejected");
      } else {
        if (status === 0 || status >= 500) unconfirmed = project;
        set("offline"); arm(retryMs);
      }
    } finally { busy = false; }
  }

  return {
    schedule(p: Project) {
      if (stopped || p.version === saved) return;
      latest = p;
      if (!busy) set("unsaved");
      arm(delayMs);
    },
    flush,
    /** The version the server holds: what an export of "what I see" must be of. */
    version: () => saved,
    dirty: () => state !== "saved",
    dispose() { void flush(); clearTimeout(timer); stopped = true; },
  };
}
