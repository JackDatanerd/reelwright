// @vitest-environment jsdom
// Section 15 audit, round 2: kept copies, uploads that have arrived, being offline, cancel, and slow connections.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyProject, type Project } from "@reelwright/core";
import { createSaver } from "../lib/editor";
import { clearRecoveries, dropProjectRecoveries, hasRecoveries, keepRecovery, readRecoveries, recoveryKey, setBigStore, type BigStore } from "../lib/recovery";

const auth = vi.hoisted(() => ({ state: "in" as "in" | "out" | "unreachable", refresh: "ok" as "ok" | "unreachable" | "refused" }));
const offline = { name: "AuthRetryableFetchError" };
vi.mock("../lib/supabase", () => ({
  supabase: () => ({
    auth: {
      getSession: async () => (auth.state === "in" ? { data: { session: { access_token: "t" } }, error: null }
        : { data: { session: null }, error: auth.state === "unreachable" ? offline : null }),
      refreshSession: async () => ({ data: { session: auth.refresh === "ok" ? {} : null }, error: auth.refresh === "unreachable" ? offline : null }),
    },
    from: () => { const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok) }; for (const k of ["select", "eq", "order", "limit"]) q[k] = () => q; return q; },
  }),
}));
const { api, ApiError } = await import("../lib/api");
const { uploadFile, resumeKey, UploadStopped } = await import("../lib/upload");
const { liveDraftDeps, prepareDraft } = await import("../lib/draft");

const at = (version: number, style: Record<string, unknown> = {}): Project => ({ ...emptyProject(), version, captionStyle: style });
const memory = () => {
  const map = new Map<string, string>();
  const store: BigStore = { put: async (k, v) => void map.set(k, v), delete: async (k) => void map.delete(k), entries: async () => [...map] };
  return { map, store };
};
const names = async (server = at(1)) => (await readRecoveries("p", server)).map((r) => r.project?.captionStyle.n ?? null);

beforeEach(() => { auth.state = "in"; auth.refresh = "ok"; localStorage.clear(); setBigStore(null); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setBigStore(undefined); });

describe("kept copies", () => {
  it("an editor cannot write over, or remove, a copy made by another", async () => {
    await keepRecovery("p", "old", at(5, { n: "two hours of work" }), 1, 100);
    const saver = createSaver(1, async () => {}, () => {}, 800, 5000, (u, b) => void keepRecovery("p", "new", u, b, 200));
    saver.schedule(at(2, { n: "one keystroke" }));
    saver.stash(); // the tab is hidden before the save has gone
    await saver.flush();
    expect(await names(at(2, { n: "one keystroke" }))).toEqual(["two hours of work"]);
  });

  it("offers one for each tab, newest first, and none twice", async () => {
    await keepRecovery("p", "a", at(2, { n: "a" }), 1, 100);
    await keepRecovery("p", "b", at(2, { n: "b" }), 1, 200);
    await keepRecovery("p", "c", at(9, { n: "a" }), 1, 50); // the same content under another version
    expect(await names()).toEqual(["b", "a"]);
  });

  it("does not offer what the server already has, whatever order it sends the keys in", async () => {
    await keepRecovery("p", "a", at(3, { template: "x", case: "upper" }), 2);
    expect(await readRecoveries("p", at(3, { case: "upper", template: "x" }))).toEqual([]);
  });

  it("puts a copy too large for localStorage in the large store, and forgets it once saved", async () => {
    const big = memory();
    setBigStore(big.store);
    await keepRecovery("p", "a", at(2, { n: "small" }), 1);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    expect(await keepRecovery("p", "a", at(3, { n: "large" }), 1)).toBe(true);
    expect(localStorage.length).toBe(0);
    expect(await names()).toEqual(["large"]);
    expect(await hasRecoveries()).toBe(true);
    await keepRecovery("p", "a", null, null);
    expect(big.map.size).toBe(0);
  });

  it("says when it could not keep one", async () => {
    setBigStore({ ...memory().store, put: async () => { throw new Error("full"); } });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    expect(await keepRecovery("p", "a", at(2), 1)).toBe(false);
  });

  it("keeps one it cannot open", async () => {
    localStorage.setItem(recoveryKey("p", "a"), JSON.stringify({ base: 1, at: 1, document: { schemaVersion: 1, project: { ...emptyProject(), version: -1 } } }));
    expect(await readRecoveries("p", at(1))).toMatchObject([{ project: null, document: { schemaVersion: 1 } }]);
    expect(localStorage.length).toBe(1);
  });

  it("removes a deleted project's copies, and everyone's on signing out", async () => {
    const big = memory();
    setBigStore(big.store);
    await keepRecovery("p", "a", at(2), 1);
    await keepRecovery("q", "a", at(2), 1);
    await big.store.put(recoveryKey("q", "b"), "{}");
    await dropProjectRecoveries("p");
    expect(Object.keys(localStorage)).toEqual([recoveryKey("q", "a")]);
    await clearRecoveries();
    expect([localStorage.length, big.map.size]).toEqual([0, 0]);
  });
});

describe("offline is not signed out", () => {
  it("an expired sign-in that cannot be renewed for lack of a connection is a network problem", async () => {
    auth.state = "unreachable";
    await expect(api("/x")).rejects.toMatchObject({ status: 0, code: "network" });
    auth.state = "out";
    await expect(api("/x")).rejects.toMatchObject({ status: 401 });
  });
  it("so is a renewal that gets no answer", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 401 }));
    auth.refresh = "unreachable";
    await expect(api("/x")).rejects.toMatchObject({ code: "network" });
    auth.refresh = "refused";
    await expect(api("/x")).rejects.toMatchObject({ status: 401 });
  });
  it("a draft waiting on a job says it is signed out", async () => {
    let asked = 0;
    const r = await prepareDraft({ id: "a", hasAudio: true, width: 1, height: 1 }, { mainLanguage: null, secondaryLanguages: [] },
      { ...liveDraftDeps, hasTranscript: async () => false, startTranscribe: async () => { auth.state = "out"; }, sleep: async () => { if (++asked > 3) throw new Error("still waiting"); }, now: () => 0 });
    expect(r).toMatchObject({ ok: false, text: expect.stringMatching(/signed out/) });
  });
});

describe("time allowed for a request", () => {
  it("grows with a large body when asked", async () => {
    vi.useFakeTimers();
    let aborted = false;
    vi.stubGlobal("fetch", (_u: string, i: RequestInit) => new Promise((_r, reject) => i.signal!.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); })));
    const p = api("/x", { method: "PUT", body: "x".repeat(1_000_000), timeoutMs: 30_000, sized: true }).catch(() => {});
    await vi.advanceTimersByTimeAsync(69_000);
    expect(aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(aborted).toBe(true);
    await p;
  });
});

describe("uploads", () => {
  const file = () => new File([new Uint8Array(8)], "a.mp4", { type: "video/mp4", lastModified: 5 });
  let calls: string[] = [];
  let sent = 0;
  const server = (complete: () => Response, o: { multipart?: boolean; onCreate?: () => void; partStatus?: number } = {}) => {
    calls = []; sent = 0;
    vi.stubGlobal("fetch", async (u: string, i: RequestInit) => {
      calls.push(`${i.method} ${u}`);
      if (u.endsWith("/uploads")) { o.onCreate?.(); return Response.json({ assetId: "A", ...(o.multipart === false ? { uploadUrl: "u" } : { multipart: { partSize: 4, parts: 2 } }) }, { status: 201 }); }
      if (u.endsWith("/parts")) return Response.json({ urls: { 1: "u1", 2: "u2" } });
      if (u.endsWith("/complete")) return complete();
      return Response.json({});
    });
    vi.stubGlobal("XMLHttpRequest", class {
      upload = {}; status = o.partStatus ?? 200; onload?: () => void; onabort?: () => void;
      open() {} setRequestHeader() {} abort() { this.onabort?.(); }
      send() { sent++; queueMicrotask(() => this.onload?.()); }
    });
  };
  const done = () => Response.json({}, { status: 202 });
  const refuse = (status: number, error: string) => () => Response.json({ error }, { status });
  const run = (signal?: AbortSignal, sleep: (ms: number) => Promise<void> = async () => {}) =>
    uploadFile("P", file(), "video/mp4", { onProgress: () => {}, sleep, ...(signal ? { signal } : {}) });
  const kept = () => localStorage.getItem(resumeKey("P", file()));

  it.each([[401, "unauthorized", true], [408, "error", true], [429, "daily_limit", true], [503, "auth_unavailable", false]])(
    "keeps a file that arrived when finishing is refused with %i", async (status, error, multipart) => {
      server(refuse(status, error), { multipart });
      await expect(run()).rejects.toBeInstanceOf(UploadStopped);
      expect(calls.some((c) => c.startsWith("DELETE"))).toBe(false);
      expect(kept()).toBe("A");
    });

  it("drops one the server says can never be used", async () => {
    server(refuse(422, "size_mismatch"));
    await expect(run()).rejects.toMatchObject({ code: "size_mismatch" });
    expect(calls).toContain("DELETE /api/assets/A");
    expect(kept()).toBeNull();
  });

  it("starts again when a file sent in one piece never arrived", async () => {
    server(done, { multipart: false });
    localStorage.setItem(resumeKey("P", file()), "OLD");
    const next = fetch;
    vi.stubGlobal("fetch", async (u: string, i: RequestInit) => (u.endsWith("/OLD/upload") ? Response.json({ error: "not_uploading" }, { status: 409 })
      : u.endsWith("/OLD/complete") ? Response.json({ error: "upload_missing" }, { status: 409 }) : next(u, i)));
    await run();
    expect(sent).toBe(1);
    expect(kept()).toBeNull();
  });

  it("leaves no record of a one-piece upload until the file has arrived", async () => {
    let during: string | null = "?";
    server(done, { multipart: false });
    const Sent = XMLHttpRequest as unknown as { prototype: { send: () => void } };
    const send = Sent.prototype.send;
    Sent.prototype.send = function (this: unknown) { during = kept(); send.call(this); };
    await run();
    expect(during).toBeNull(); // another tab choosing the same file now cannot find, and remove, this one
  });

  it("removes nothing when cancelled while only asking about an earlier upload", async () => {
    const stop = new AbortController();
    server(done);
    localStorage.setItem(resumeKey("P", file()), "OLD");
    const next = fetch;
    vi.stubGlobal("fetch", async (u: string, i: RequestInit) => {
      if (u.endsWith("/OLD/upload")) return Response.json({ error: "not_uploading" }, { status: 409 });
      if (u.endsWith("/OLD/complete")) { stop.abort(); throw new Error("offline"); }
      return next(u, i);
    });
    await expect(run(stop.signal)).rejects.toMatchObject({ code: "cancelled" });
    expect(calls.some((c) => c.startsWith("DELETE"))).toBe(false);
    expect(kept()).toBe("OLD");
  });

  it("sends nothing when cancelled while the upload is being set up", async () => {
    const stop = new AbortController();
    server(done, { onCreate: () => stop.abort() });
    await expect(run(stop.signal)).rejects.toMatchObject({ code: "cancelled" });
    expect(sent).toBe(0);
    expect(calls).toContain("DELETE /api/assets/A");
  });

  it("cancels at once during a wait between attempts", async () => {
    const stop = new AbortController();
    server(done, { partStatus: 500 });
    await expect(run(stop.signal, () => { stop.abort(); return new Promise<void>(() => {}); })).rejects.toMatchObject({ code: "cancelled" });
  });

  it("cancels while the file is being put together", async () => {
    const stop = new AbortController();
    server(done);
    const next = fetch;
    vi.stubGlobal("fetch", async (u: string, i: RequestInit) => {
      if (!u.endsWith("/complete")) return next(u, i);
      stop.abort();
      return new Promise<Response>(() => {});
    });
    await expect(run(stop.signal)).rejects.toMatchObject({ code: "cancelled" });
    expect(calls).toContain("DELETE /api/assets/A");
    expect(new ApiError(0, "x")).toBeInstanceOf(Error);
  });
});
