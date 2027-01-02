// Copies, in this browser, of edits the server does not have yet: a closed tab, a refused save or a change made in
// another tab must not throw work away. The editor offers them back the next time the project is opened.
//
// Every open editor writes to a slot of its own, so it can never overwrite or delete a copy that is on offer, or one
// another tab made. A copy goes to localStorage (written at once, even while the page is closing); one too large for
// that goes to IndexedDB.
import { parseDocument, salvageDocument, serializeDocument, unknownFields, type Project } from "@reelwright/core";

const PREFIX = "rw-recovery:";
// Set when a person signs out here or deletes their account, until they sign in again. An editor still open in another
// tab holds their work in memory and would otherwise write the copy straight back. A sign-in that merely expired sets
// nothing: those edits must be kept.
const LEFT = "rw-left:";
export function hasLeft(owner: string | null | undefined): boolean {
  try { return !!owner && localStorage.getItem(LEFT + owner) !== null; } catch { return false; }
}
export function signedIn(owner: string): void {
  try { localStorage.removeItem(LEFT + owner); } catch { /* no storage */ }
}

export interface Recovery {
  /** Where it is stored: hand it to `dropRecovery` once it has been dealt with. */
  key: string;
  base: number | null;
  at: number;
  /** null = this page cannot open it, even repaired. It is kept, and can be downloaded. */
  project: Project | null;
  /** What a repair had to leave out of `project`, in words. Empty = it is all there. */
  lost: string[];
  /** It holds more than a project may: it can be opened, and saves once something is removed. */
  tooLarge: boolean;
  document: unknown;
}

export interface BigStore {
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  entries(): Promise<[string, string][]>;
}

function indexedStore(): BigStore | null {
  if (typeof indexedDB === "undefined") return null;
  let opened: Promise<IDBDatabase> | null = null;
  const open = () => opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open("reelwright", 1);
    const slow = setTimeout(() => reject(new Error("idb_slow")), 3000); // never hold up opening the editor
    r.onupgradeneeded = () => r.result.createObjectStore("recovery");
    r.onsuccess = () => {
      clearTimeout(slow);
      r.result.onversionchange = () => { opened = null; r.result.close(); };
      r.result.onclose = () => { opened = null; }; // the browser dropped it
      resolve(r.result);
    };
    r.onerror = () => { clearTimeout(slow); reject(r.error); };
  }).catch((e: unknown) => { opened = null; throw e; });
  const run = async <T>(mode: IDBTransactionMode, ask: (s: IDBObjectStore) => () => T): Promise<T> => {
    const begin = async () => (await open()).transaction("recovery", mode);
    // A connection the browser has lost without saying so fails here: open it again, once.
    const tx = await begin().catch(() => { opened = null; return begin(); });
    return new Promise<T>((resolve, reject) => {
      const result = ask(tx.objectStore("recovery"));
      // A browser store that never answers must not leave the editor, or signing out, waiting for ever.
      const slow = setTimeout(() => { reject(new Error("idb_slow")); try { tx.abort(); } catch { /* already over */ } }, 10_000);
      tx.oncomplete = () => { clearTimeout(slow); resolve(result()); };
      tx.onerror = tx.onabort = () => { clearTimeout(slow); opened = null; reject(tx.error); }; // the next one starts afresh
    });
  };
  return {
    put: (k, v) => run("readwrite", (s) => { s.put(v, k); return () => {}; }),
    delete: (k) => run("readwrite", (s) => { s.delete(k); return () => {}; }),
    entries: () => run("readonly", (s) => {
      const keys = s.getAllKeys(), values = s.getAll();
      return () => keys.result.map((k, i) => [String(k), String(values.result[i])] as [string, string]);
    }),
  };
}

let big: BigStore | null | undefined;
const bigStore = () => (big === undefined ? (big = indexedStore()) : big);
/** For tests. */
export const setBigStore = (s: BigStore | null | undefined): void => { big = s; };

/** One thing at a time, in the order asked, so a late write cannot bring back a copy that was removed after it. */
let queue: Promise<unknown> = Promise.resolve();
const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
};

export const recoveryKey = (projectId: string, slot: string): string => `${PREFIX}${projectId}:${slot}`;
/** Copies of one project; the key without a slot is what earlier versions of the page wrote. */
const ofProject = (projectId: string) => (k: string) => k === PREFIX + projectId || k.startsWith(`${PREFIX}${projectId}:`);
const anyCopy = (k: string) => k.startsWith(PREFIX);

const localKeys = (): string[] => { try { return Object.keys(localStorage); } catch { return []; } };
const localRemove = (k: string) => { try { localStorage.removeItem(k); } catch { /* no storage */ } };

export function dropRecovery(key: string): Promise<void> {
  localRemove(key);
  return inTurn(async () => { await bigStore()?.delete(key); }).catch(() => {});
}

/**
 * Keep this editor's copy (null removes it). Resolves to false when this browser could not keep it, so the person can
 * be told. The localStorage write happens before this returns.
 */
export function keepRecovery(projectId: string, slot: string, project: Project | null, base: number | null, now = Date.now(),
  /** Whose work it is: nothing is kept for someone who has signed out of this browser. */
  owner: string | null = null): Promise<boolean> {
  const key = recoveryKey(projectId, slot);
  if (!project) return dropRecovery(key).then(() => true);
  if (hasLeft(owner)) return Promise.resolve(false);
  const value = JSON.stringify({ base, at: now, document: serializeDocument(project), ...(owner ? { owner } : {}) });
  try {
    localStorage.setItem(key, value);
    return inTurn(async () => { await bigStore()?.delete(key); }).then(() => true, () => true);
  } catch {
    // No room (or no storage): an older copy must not be offered as if it were the latest.
    localRemove(key);
    return inTurn(async () => {
      const store = bigStore();
      if (!store || hasLeft(owner)) return false;
      try {
        await store.put(key, value);
        if (!hasLeft(owner)) return true;
        await store.delete(key); // signed out, in another tab, while it was being written
        return false;
      } catch { await store.delete(key).catch(() => {}); return false; }
    }).catch(() => false);
  }
}

/** Equal for equal content, whatever order the keys are in (the database does not keep it). */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (typeof v === "object" && v !== null) {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}
const content = (p: Project) => stable(serializeDocument({ ...p, version: 0 }));

async function stored(wanted: (key: string) => boolean): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  const add = (k: string, v: string | null) => { if (v !== null) found.set(k, [...(found.get(k) ?? []), v]); };
  for (const k of localKeys().filter(wanted)) { try { add(k, localStorage.getItem(k)); } catch { /* no storage */ } }
  const more = await inTurn(async () => (await bigStore()?.entries()) ?? []).catch(() => []);
  for (const [k, v] of more) if (wanted(k)) add(k, v);
  return found;
}

function open(document: unknown): Pick<Recovery, "project" | "lost" | "tooLarge"> {
  const parsed = parseDocument(document);
  if (parsed.ok) return { project: parsed.project, lost: [], tooLarge: false };
  if (parsed.reason === "document_too_big") {
    const whole = parseDocument(document, Number.MAX_SAFE_INTEGER);
    if (whole.ok) return { project: whole.project, lost: [], tooLarge: true };
  }
  const repaired = salvageDocument(document);
  return { project: repaired?.project ?? null, lost: repaired?.lost ?? [], tooLarge: false };
}

/** The copies worth offering over what the server has, newest first. One that says nothing new is removed. */
export async function readRecoveries(projectId: string, server: Project): Promise<Recovery[]> {
  const all: Recovery[] = [];
  for (const [key, values] of await stored(ofProject(projectId))) {
    let best: { base: number | null; at: number; document: unknown } | null = null;
    for (const raw of values) {
      try {
        const v = JSON.parse(raw) as { base: number | null; at: number; document: unknown };
        if (v && typeof v === "object" && v.document !== undefined && (!best || v.at > best.at)) best = v;
      } catch { /* cut short: there is nothing in it to offer */ }
    }
    if (!best) { await dropRecovery(key); continue; }
    if (unknownFields(best.document).length) continue; // kept for the newer page that can read it
    all.push({ key, base: best.base, at: best.at, document: best.document, ...open(best.document) });
  }
  all.sort((a, b) => b.at - a.at);
  const seen = new Set([content(server)]);
  const offers: Recovery[] = [];
  for (const r of all) {
    // One that lost something in the repair still holds more than it shows, so it is never dropped as a duplicate.
    if (r.project && !r.lost.length) {
      const c = content(r.project);
      if (seen.has(c)) { await dropRecovery(r.key); continue; }
      seen.add(c);
    }
    offers.push(r);
  }
  return offers;
}

/**
 * Whether a copy is this person's to lose: theirs, or one that says nothing (an earlier page wrote it). Another person's,
 * on a shared browser, is not.
 */
const ownedBy = (owner: string | null) => (values: string[]): boolean => !owner || values.some((raw) => {
  try { const by = (JSON.parse(raw) as { owner?: unknown } | null)?.owner; return typeof by !== "string" || by === owner; } catch { return true; }
});
async function copiesOf(owner: string | null): Promise<string[]> {
  return [...(await stored(anyCopy))].filter(([, values]) => ownedBy(owner)(values)).map(([key]) => key);
}

export const hasRecoveries = async (owner: string | null = null): Promise<boolean> => (await copiesOf(owner)).length > 0;

/** A deleted project's copies can never be restored. */
export async function dropProjectRecoveries(projectId: string): Promise<void> {
  await Promise.all([...(await stored(ofProject(projectId))).keys()].map(dropRecovery));
}

/** Signing out, or deleting the account: nothing of the person's stays behind. */
export async function clearRecoveries(owner: string | null = null): Promise<void> {
  // Marked first, so nothing can be written back between the removal and the mark.
  if (owner) { try { localStorage.setItem(LEFT + owner, "1"); } catch { /* no storage */ } }
  for (const k of localKeys()) if (k.startsWith("rw-upload:")) localRemove(k);
  await Promise.all((await copiesOf(owner)).map(dropRecovery));
}
