// Session 5: editor state that does not need React, so it can be tested.
import { addTranscript, parseDocument, serializeDocument, unknownFields, type History, type Project, type Token } from "@reelwright/core";

export const emptyProject = (): Project => ({ tokens: [], sequence: [], music: null, captionStyle: {}, version: 0 });

/** Why a saved project is not opened. Either way nothing is written over it. */
export class LoadProblem extends Error {
  constructor(public kind: "newer" | "unreadable", reason: string, public document?: unknown) { super(reason); }
}
export const LOAD_TEXT: Record<LoadProblem["kind"], string> = {
  newer: "This project was saved by a newer version of Reelwright. Reload the page to get it.",
  unreadable: "This project's saved file cannot be read. Nothing has been changed.",
};
export const RESTORE_TEXT: Record<string, string> = {
  readable: "The saved file can be read by the server. Reload the page.",
  no_backup: "There is no earlier copy that can be read.",
  cannot_repair: "This file cannot be repaired.",
};

/** What restoring or repairing will also take out, said before it is chosen. "" = nothing. */
export const goneText = (files: number): string =>
  !files ? "" : ` ${files === 1 ? "A file it uses has" : `${files} files it uses have`} been deleted since, so what used ${files === 1 ? "it" : "them"} will be left out too.`;

export function readDocument(r: { version: number | null; document: unknown }): { project: Project; saved: number | null } {
  if (r.version === null) return { project: emptyProject(), saved: null };
  // This page is older than the project: saving from it would drop what it does not know.
  if (unknownFields(r.document).length) throw new LoadProblem("newer", "newer_app");
  const parsed = parseDocument(r.document);
  if (!parsed.ok) throw new LoadProblem("unreadable", parsed.reason, r.document); // never autosave over a document we cannot read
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

export type SaveState = "saved" | "unsaved" | "saving" | "offline" | "signedout" | "conflict" | "rejected";
type Put = (body: { expectedVersion: number | null; document: unknown }) => Promise<unknown>;

// The document itself was refused. Nothing is lost: the next change is tried again.
const REFUSED = new Set([400, 413, 422]);
// Nothing was wrong with what was sent: the same save is tried again.
const TRY_AGAIN = new Set([401, 408, 425, 429]);
/** Attempts after the editor has closed: enough to ride out a blip, without retrying for ever behind another page. */
const CLOSING_TRIES = 3;

/**
 * Debounced autosave with one request in flight. A conflict stops it: nothing is overwritten. A refused document is not
 * sent again as it is, but the edit that puts it right (Undo, or removing a video's script) is saved as usual.
 */
export function createSaver(saved: number | null, put: Put, onState: (s: SaveState) => void, delayMs = 800, retryMs = 5000,
  /** Told what the server does not have (and the version it was made on) when a save fails; null once all is saved. */
  keep: (unsaved: Project | null, base: number | null) => void = () => {}) {
  let latest: Project | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  // A save whose answer never came: it may be in the database. The same thing is sent again first; the server says
  // yes to a repeat, where a newer version on the old base would look like someone else's change.
  let unconfirmed: Project | null = null;
  let stopped = false;
  let closing = false;
  let closingTries = 0;
  let failing = false; // the copy in this browser is being kept up to date
  let refusal = "";
  let refused: Project | null = null; // the document the server turned down: sending it again gets the same answer
  let state: SaveState = "saved";
  const set = (s: SaveState) => { state = s; onState(s); };
  const arm = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => void flush(), ms); };

  async function flush(): Promise<void> {
    clearTimeout(timer);
    if (busy || stopped || !latest || latest === refused) return;
    const project = unconfirmed ?? latest;
    busy = true;
    set("saving");
    try {
      await put({ expectedVersion: saved, document: serializeDocument(project) });
      saved = project.version;
      unconfirmed = null;
      refusal = "";
      if (latest === project) { latest = null; failing = false; set("saved"); keep(null, saved); } else arm(0);
    } catch (e) {
      failing = true;
      const status = (e as { status?: number }).status ?? 0;
      // "error" is what api.ts says when a refusal carries no code of our server's: a firewall or a proxy said it, and
      // that is no verdict on the document. (413 means too large whoever says it.)
      const foreign = (e as { code?: string }).code === "error" && status >= 400 && status < 500 && status !== 413;
      if (!foreign && REFUSED.has(status)) {
        unconfirmed = null;
        refused = project;
        refusal = (e as { code?: string }).code ?? "invalid_document";
        set("rejected");
        if (latest !== project) arm(delayMs);
      } else if (!foreign && (status === 409 || (status >= 400 && status < 500 && !TRY_AGAIN.has(status)))) {
        stopped = true;
        set(status === 409 ? "conflict" : "rejected");
      } else {
        if (status === 0 || status >= 500) unconfirmed = project;
        set(status === 401 ? "signedout" : "offline");
        if (!closing || ++closingTries < CLOSING_TRIES) arm(retryMs);
      }
      keep(latest, saved);
    } finally { busy = false; }
  }

  return {
    schedule(p: Project) {
      if (closing || p.version === saved || p === refused) return;
      latest = p;
      if (failing) keep(p, saved);
      if (stopped) return; // a conflict: nothing is sent, but the copy above has the newest edits
      if (!busy) set("unsaved");
      arm(delayMs);
    },
    flush,
    /** The page may be about to go (hidden, or closing): keep a copy of anything the server does not have. */
    stash() { if (state !== "saved" && latest) keep(latest, saved); },
    /** The version the server holds: what an export of "what I see" must be of. */
    version: () => saved,
    dirty: () => state !== "saved",
    /** Why the last document was refused (an API error code), or "". */
    refusal: () => refusal,
    /** Leaving the editor: send what is left. If a save is in flight, the newer edit follows it (the armed timer). */
    dispose() { closing = true; void flush(); },
  };
}
