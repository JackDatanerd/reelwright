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
  // A video whose script the person removed stays out until they add it back.
  if (h.present.excluded?.includes(assetId) || h.present.tokens.some((t) => t.assetId === assetId)) return h;
  const present = addTranscript(h.present, assetId, tokens).project;
  if (present === h.present) return h; // nothing to add, or the project's script is full
  const add = (p: Project) => addTranscript(p, assetId, tokens, { verify: false }).project;
  return { ...h, past: h.past.map(add), present, future: h.future.map(add) };
}

export type SaveState = "saved" | "unsaved" | "saving" | "offline" | "conflict" | "rejected";
type Put = (body: { expectedVersion: number | null; document: unknown }) => Promise<unknown>;

// The document itself was refused. Nothing is lost: the next change is tried again.
const REFUSED = new Set([400, 413, 422]);

/**
 * Debounced autosave with one request in flight. A conflict stops it: nothing is overwritten. A refused document is not
 * sent again as it is, but the edit that puts it right (Undo, or removing a video's script) is saved as usual.
 */
export function createSaver(saved: number | null, put: Put, onState: (s: SaveState) => void, delayMs = 800, retryMs = 5000) {
  let latest: Project | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  // A save whose answer never came: it may be in the database. The same thing is sent again first; the server says
  // yes to a repeat, where a newer version on the old base would look like someone else's change.
  let unconfirmed: Project | null = null;
  let stopped = false;
  let closing = false;
  let refusal = "";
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
      refusal = "";
      if (latest === project) { latest = null; set("saved"); } else arm(0);
    } catch (e) {
      const status = (e as { status?: number }).status ?? 0;
      if (REFUSED.has(status)) {
        unconfirmed = null;
        refusal = (e as { code?: string }).code ?? "invalid_document";
        set("rejected");
        if (latest !== project) arm(delayMs);
      } else if (status === 409 || (status >= 400 && status < 500 && status !== 401 && status !== 429)) {
        stopped = true;
        set(status === 409 ? "conflict" : "rejected");
      } else {
        if (status === 0 || status >= 500) unconfirmed = project;
        set("offline");
        if (!closing) arm(retryMs);
      }
    } finally { busy = false; }
  }

  return {
    schedule(p: Project) {
      if (stopped || closing || p.version === saved) return;
      latest = p;
      if (!busy) set("unsaved");
      arm(delayMs);
    },
    flush,
    /** The version the server holds: what an export of "what I see" must be of. */
    version: () => saved,
    dirty: () => state !== "saved",
    /** Why the last document was refused (an API error code), or "". */
    refusal: () => refusal,
    /** Leaving the editor: send what is left. If a save is in flight, the newer edit follows it (the armed timer). */
    dispose() { closing = true; void flush(); },
  };
}
