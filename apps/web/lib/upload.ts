// Sending a file to storage, in parts (a small file is one part), so that a dropped connection, or a closed tab, costs
// the part in flight and not the whole file: choosing the same file again sends what is missing. A single link is still
// understood, for a server that has not been updated.
import { ApiError, api, putFile } from "./api";

const PARALLEL = 3;
const LINKS_AT_ONCE = 6;
/** Waits between attempts at one part. */
export const PART_WAITS_MS = [1000, 3000, 10_000, 20_000, 30_000];
/** Putting the parts together takes storage a while for a large file. */
const COMPLETE_TIMEOUT_MS = 120_000;
/** How often the server is told that a file is still being sent. Well inside the time after which it thinks not. */
export const BEAT_MS = 60_000;

interface Parts { partSize: number; parts: number; done: number[] }
export interface UploadHooks {
  onProgress: (fraction: number) => void;
  /** The file record this upload fills, as soon as it is known. */
  onAsset?: (assetId: string) => void;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
}

/** The call, given up on as soon as the person cancels. (The request itself may still finish.) */
function orStop<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new ApiError(0, "cancelled"));
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
    if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true });
  });
}

/** A request that may work if sent again: no answer, the server failed, or asked to come back. */
const passing = (status: number) => status === 0 || status >= 500 || status === 408 || status === 429;

/** Repeats a call that did not get through (no connection, or the server failed). */
export async function retrying<T>(call: () => Promise<T>, tries = 3, sleep: (ms: number) => Promise<void> = wait): Promise<T> {
  for (let n = 1; ; n++) {
    try { return await call(); } catch (e) {
      if (n >= tries || (e instanceof ApiError && !passing(e.status))) throw e;
      await sleep(1000 * n);
    }
  }
}
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Which unfinished upload belongs to this file on this device: same name, size and time of last change. */
export const resumeKey = (projectId: string, f: File) => `rw-upload:${projectId}:${f.size}:${f.lastModified}:${f.name}`;
/** How much of each end of a file goes into its fingerprint, and how many pieces of what size from between them. */
const FINGERPRINT_EDGE = 1024 * 1024;
const FINGERPRINT_SAMPLES = 16;
const FINGERPRINT_SAMPLE = 64 * 1024;
/**
 * What tells two files apart without reading all of a large one: its size, start, end and pieces spread between them
 * (two recordings can share a silent start and end). The server uses it to continue an upload begun elsewhere. Null
 * where the browser cannot work it out; the upload then starts from the beginning.
 */
export async function fingerprintOf(file: Blob): Promise<string | null> {
  try {
    const between = Array.from({ length: FINGERPRINT_SAMPLES }, (_, i) => {
      const at = Math.floor((file.size * (i + 1)) / (FINGERPRINT_SAMPLES + 1));
      return file.slice(at, at + FINGERPRINT_SAMPLE);
    });
    const read = new Blob([`${file.size}:`, file.slice(0, FINGERPRINT_EDGE), ...between, file.slice(Math.max(0, file.size - FINGERPRINT_EDGE))]);
    const digest = await crypto.subtle.digest("SHA-256", await read.arrayBuffer());
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch { return null; }
}
const stored = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private window: no resume after a reload */ } },
  remove(k: string) { try { localStorage.removeItem(k); } catch { /* as above */ } },
};

const throwIfCancelled = (signal?: AbortSignal) => { if (signal?.aborted) throw new ApiError(0, "cancelled"); };

async function sendParts(assetId: string, file: File, state: Parts, hooks: UploadHooks): Promise<void> {
  const sleep = hooks.sleep ?? wait;
  const sizeOf = (n: number) => Math.min(state.partSize, file.size - (n - 1) * state.partSize);
  const have = new Set(state.done);
  const todo = Array.from({ length: state.parts }, (_, i) => i + 1).filter((n) => !have.has(n));
  let sent = [...have].reduce((sum, n) => sum + sizeOf(n), 0);
  const moving = new Map<number, number>();
  const report = () => hooks.onProgress(Math.min(1, (sent + [...moving.values()].reduce((a, b) => a + b, 0)) / file.size));
  report();

  const links = new Map<number, string>();
  let fetching: Promise<void> | null = null;
  const linkFor = async (n: number): Promise<string> => {
    while (!links.has(n)) {
      fetching ??= (async () => {
        const numbers = [n, ...todo.filter((x) => x !== n && !links.has(x))].slice(0, LINKS_AT_ONCE);
        const r = await api<{ urls: Record<string, string> }>(`/api/assets/${assetId}/parts`, { method: "POST", body: { numbers } });
        for (const [k, v] of Object.entries(r.urls)) links.set(Number(k), v);
      })().finally(() => { fetching = null; });
      await fetching;
    }
    return links.get(n)!;
  };

  // One part failing for good stops the others: what has arrived stays, for the next try.
  const stop = new AbortController();
  const cancel = () => stop.abort();
  hooks.signal?.addEventListener("abort", cancel);
  if (hooks.signal?.aborted) cancel(); // cancelled before there was anything to listen
  async function one(n: number): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      throwIfCancelled(stop.signal);
      try {
        const url = await orStop(linkFor(n), stop.signal);
        await putFile(url, file.slice((n - 1) * state.partSize, (n - 1) * state.partSize + sizeOf(n)), {}, (f) => { moving.set(n, f * sizeOf(n)); report(); }, stop.signal);
        moving.delete(n); sent += sizeOf(n); report();
        return;
      } catch (e) {
        moving.delete(n);
        links.delete(n); // it may have expired: ask for a new one
        const status = e instanceof ApiError ? e.status : 0;
        const final = stop.signal.aborted || status === 404 || status === 409 || status === 401;
        if (final || attempt >= PART_WAITS_MS.length) throw e;
        await orStop(sleep(PART_WAITS_MS[attempt]!), stop.signal);
      }
    }
  }
  const queue = [...todo];
  try {
    await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
      for (let n = queue.shift(); n !== undefined; n = queue.shift()) await one(n);
    }));
  } catch (e) {
    stop.abort();
    throwIfCancelled(hooks.signal);
    throw e;
  } finally { hooks.signal?.removeEventListener("abort", cancel); }
}

const complete = (assetId: string, hooks: UploadHooks) =>
  retrying(() => api(`/api/assets/${assetId}/complete`, { method: "POST", timeoutMs: COMPLETE_TIMEOUT_MS }), 3, hooks.sleep);
/** A file that will not be sent must not keep its space. (If this fails too, it is cleared after a day.) */
const discard = (assetId: string) => api(`/api/assets/${assetId}`, { method: "DELETE" }).catch(() => {});

/** The server's word that this upload can never be finished: there is nothing to keep. */
const HOPELESS = new Set(["size_mismatch", "upload_missing", "not_found"]);

/**
 * The unfinished upload of this very file, "done" when it had in fact arrived, or null when it has to start from the
 * beginning.
 */
async function unfinished(key: string, file: File): Promise<{ assetId: string; state: Parts } | "done" | null> {
  const assetId = stored.get(key);
  if (!assetId) return null;
  try {
    const state = await api<Parts & { size: number }>(`/api/assets/${assetId}/upload`);
    if (state.size === file.size) return { assetId, state };
  } catch (e) {
    const code = e instanceof ApiError ? e.code : "network";
    // No answer: keep the record and let the person try again.
    if (!["not_found", "not_uploading", "upload_missing"].includes(code)) throw e;
    if (code === "upload_missing") await discard(assetId);
    if (code === "not_uploading") {
      // It arrived and only the answer was lost (or it went in one piece): sending it again would make a second copy.
      try {
        const { status } = await api<{ status: string }>(`/api/assets/${assetId}/complete`, { method: "POST" });
        if (status !== "failed") { stored.remove(key); return "done"; }
      } catch (e2) {
        if (!(e2 instanceof ApiError && HOPELESS.has(e2.code))) throw e2;
        await discard(assetId); // it never arrived
      }
    }
  }
  stored.remove(key);
  return null;
}

interface Begun { assetId: string; resume?: boolean; uploadUrl?: string; headers?: Record<string, string>; multipart?: { partSize: number; parts: number } }

/** A record for this file: a new one, or (`earlier`) the unfinished upload of the same bytes the server already has. */
async function begin(key: string, projectId: string, file: File, contentType: string): Promise<Begun | { earlier: { assetId: string; state: Parts } }> {
  const ask = (fingerprint: string | null) => api<Begun>(`/api/projects/${projectId}/uploads`, {
    method: "POST", body: { filename: file.name, contentType, size: file.size, resumable: true, ...(fingerprint ? { fingerprint } : {}) },
  });
  const u = await ask(await fingerprintOf(file));
  if (!u.resume) return u;
  // Continued as if this browser had remembered it.
  stored.set(key, u.assetId);
  const found = await unfinished(key, file);
  if (found && found !== "done") return { earlier: found };
  // It finished or went while we were asking: send it as a new file only if it went.
  return found === "done" ? { earlier: { assetId: u.assetId, state: { partSize: file.size, parts: 1, done: [1] } } } : ask(null);
}

export class UploadStopped extends ApiError {
  /** What arrived is kept: choosing the same file again continues. */
  constructor(cause: ApiError) { super(cause.status, cause.code); }
}

/**
 * One tab at a time sends a given file: a second one would share the first one's record, and cancelling there would
 * remove what the first is sending. (A browser without locks goes ahead as before.)
 */
function alone<T>(name: string, run: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) return run();
  return locks.request(name, { ifAvailable: true }, (lock) => {
    if (!lock) throw new ApiError(409, "upload_elsewhere");
    return run();
  }) as Promise<T>;
}

/**
 * Tells the server now and then that a file is still being sent. It otherwise hears only when more part links are asked
 * for, which on a slow connection is many minutes apart, and another device would take the upload for a stopped one.
 * Asking for one link is the cheapest request that says so. A failure is ignored: the next one may get through.
 */
function heartbeat() {
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => clearInterval(timer);
  return {
    stop,
    start(assetId: string) {
      stop();
      timer = setInterval(() => { void api(`/api/assets/${assetId}/parts`, { method: "POST", body: { numbers: [1] } }).catch(() => {}); }, BEAT_MS);
    },
  };
}
type Heartbeat = ReturnType<typeof heartbeat>;

/** Upload one file into a project and hand it to processing. Throws ApiError. */
export function uploadFile(projectId: string, file: File, contentType: string, hooks: UploadHooks): Promise<void> {
  const key = resumeKey(projectId, file);
  return alone(key, async () => {
    const beat = heartbeat();
    try { await send(key, projectId, file, contentType, hooks, beat); } finally { beat.stop(); }
  });
}

async function send(key: string, projectId: string, file: File, contentType: string, hooks: UploadHooks, beat: Heartbeat): Promise<void> {
  let assetId = stored.get(key) ?? "";
  let inParts = false, created = false;
  const giveUp = async () => { if (assetId) await discard(assetId); stored.remove(key); };
  try {
    let found = await unfinished(key, file);
    if (found === "done") return;
    if (!found) {
      assetId = "";
      throwIfCancelled(hooks.signal);
      const u = await begin(key, projectId, file, contentType);
      if ("earlier" in u) found = u.earlier;
      else {
        assetId = u.assetId; created = true;
        // In parts, the record is made now, to continue from. In one piece only once the file has arrived: until then
        // another tab choosing this file must not find it, take it for a lost one and remove it.
        if (u.multipart) stored.set(key, assetId); else stored.remove(key);
        hooks.onAsset?.(assetId);
        throwIfCancelled(hooks.signal);
        if (u.multipart) found = { assetId, state: { ...u.multipart, done: [] } };
        else {
          await putFile(u.uploadUrl!, file, u.headers ?? {}, hooks.onProgress, hooks.signal);
          stored.set(key, assetId);
          throwIfCancelled(hooks.signal);
        }
      }
    }
    if (found) {
      assetId = found.assetId; inParts = true;
      hooks.onAsset?.(assetId);
      beat.start(assetId); // until the call ends: putting the parts together can take a while too
      await sendParts(assetId, file, found.state, hooks);
      throwIfCancelled(hooks.signal);
    }
  } catch (e) {
    const err = hooks.signal?.aborted ? new ApiError(0, "cancelled") : e instanceof ApiError ? e : new ApiError(0, "network");
    // Cancelled, or a file sent in one piece that did not arrive: nothing worth keeping.
    // Only what this call made, or found still unfinished, may be removed: a recorded upload that is only being asked
    // about may well be a finished clip.
    if (inParts ? err.code === "cancelled" : created) { await giveUp(); throw err; }
    throw inParts ? new UploadStopped(err) : err;
  }
  // The file is up. Only the server saying it can never be used throws it away; anything else (no answer, signed out,
  // too busy) keeps it, and choosing the same file again finishes the job.
  try { await orStop(complete(assetId, hooks), hooks.signal); } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(0, "network");
    if (err.code === "cancelled" || HOPELESS.has(err.code)) { await giveUp(); throw err; }
    throw new UploadStopped(err);
  }
  stored.remove(key);
}
