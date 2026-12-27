// Sending a file to storage. A small one goes in one request; a large one goes in parts, so that a dropped connection,
// or a closed tab, costs the part in flight and not the whole file: choosing the same file again sends what is missing.
import { ApiError, api, putFile } from "./api";

const PARALLEL = 3;
const LINKS_AT_ONCE = 6;
/** Waits between attempts at one part. */
export const PART_WAITS_MS = [1000, 3000, 10_000, 20_000, 30_000];
/** Putting the parts together takes storage a while for a large file. */
const COMPLETE_TIMEOUT_MS = 120_000;

interface Parts { partSize: number; parts: number; done: number[] }
export interface UploadHooks {
  onProgress: (fraction: number) => void;
  /** The file record this upload fills, as soon as it is known. */
  onAsset?: (assetId: string) => void;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
}

/** Repeats a call that did not get through (no connection, or the server failed). */
export async function retrying<T>(call: () => Promise<T>, tries = 3, sleep: (ms: number) => Promise<void> = wait): Promise<T> {
  for (let n = 1; ; n++) {
    try { return await call(); } catch (e) {
      if (n >= tries || (e instanceof ApiError && e.status !== 0 && e.status < 500)) throw e;
      await sleep(1000 * n);
    }
  }
}
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Which unfinished upload belongs to this file on this device: same name, size and time of last change. */
export const resumeKey = (projectId: string, f: File) => `rw-upload:${projectId}:${f.size}:${f.lastModified}:${f.name}`;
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
  async function one(n: number): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      throwIfCancelled(stop.signal);
      try {
        const url = await linkFor(n);
        await putFile(url, file.slice((n - 1) * state.partSize, (n - 1) * state.partSize + sizeOf(n)), {}, (f) => { moving.set(n, f * sizeOf(n)); report(); }, stop.signal);
        moving.delete(n); sent += sizeOf(n); report();
        return;
      } catch (e) {
        moving.delete(n);
        links.delete(n); // it may have expired: ask for a new one
        const status = e instanceof ApiError ? e.status : 0;
        const final = stop.signal.aborted || status === 404 || status === 409 || status === 401;
        if (final || attempt >= PART_WAITS_MS.length) throw e;
        await sleep(PART_WAITS_MS[attempt]!);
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
      // It arrived and only the answer was lost: sending it again would make a second copy.
      const { status } = await api<{ status: string }>(`/api/assets/${assetId}/complete`, { method: "POST" });
      if (status !== "failed") { stored.remove(key); return "done"; }
    }
  }
  stored.remove(key);
  return null;
}

export class UploadStopped extends ApiError {
  /** What arrived is kept: choosing the same file again continues. */
  constructor(cause: ApiError) { super(cause.status, cause.code); }
}

/** Upload one file into a project and hand it to processing. Throws ApiError. */
export async function uploadFile(projectId: string, file: File, contentType: string, hooks: UploadHooks): Promise<void> {
  const key = resumeKey(projectId, file);
  let assetId = "";
  let inParts = false;
  try {
    let found = await unfinished(key, file);
    if (found === "done") return;
    if (!found) {
      throwIfCancelled(hooks.signal);
      const u = await api<{ assetId: string; uploadUrl?: string; headers?: Record<string, string>; multipart?: { partSize: number; parts: number } }>(
        `/api/projects/${projectId}/uploads`, { method: "POST", body: { filename: file.name, contentType, size: file.size, resumable: true } });
      assetId = u.assetId;
      hooks.onAsset?.(assetId);
      if (u.multipart) { stored.set(key, assetId); found = { assetId, state: { ...u.multipart, done: [] } }; }
      else {
        await putFile(u.uploadUrl!, file, u.headers ?? {}, hooks.onProgress, hooks.signal);
        throwIfCancelled(hooks.signal);
      }
    }
    if (found) {
      assetId = found.assetId; inParts = true;
      hooks.onAsset?.(assetId);
      await sendParts(assetId, file, found.state, hooks);
      throwIfCancelled(hooks.signal);
    }
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(0, "network");
    if (err.code === "cancelled" || (assetId && !inParts)) { if (assetId) await discard(assetId); stored.remove(key); throw err; }
    throw inParts ? new UploadStopped(err) : err;
  }
  // The file is up. A lost answer here must not strand it, and the call is safe to repeat.
  try { await complete(assetId, hooks); } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(0, "network");
    if (inParts && (err.status === 0 || err.status >= 500 || err.code === "upload_incomplete")) throw new UploadStopped(err);
    stored.remove(key);
    await discard(assetId);
    throw err;
  }
  stored.remove(key);
}
