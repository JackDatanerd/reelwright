// @vitest-environment jsdom
// Section 15 audit: the saver, the API client, uploads in parts and the kept copy of unsaved edits.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyProject, renderKey, serializeDocument, type Project } from "@reelwright/core";
import { createSaver, type SaveState } from "../lib/editor";
import { keepRecovery, readRecoveries, clearRecoveries } from "../lib/recovery";
import { breakWords, exportIsStale } from "../lib/publish";

const session = vi.hoisted(() => ({ token: "old" as string | null, renews: true }));
vi.mock("../lib/supabase", () => ({
  supabase: () => ({ auth: {
    getSession: async () => ({ data: { session: session.token ? { access_token: session.token } : null } }),
    refreshSession: async () => { if (session.renews) session.token = "new"; return { data: { session: session.renews ? {} : null } }; },
  } }),
}));
const sent = vi.hoisted(() => ({ parts: [] as { url: string; size: number }[], fail: new Map<string, number>() }));
vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    putFile: async (url: string, blob: Blob, _h: unknown, onProgress: (f: number) => void) => {
      const left = sent.fail.get(url) ?? 0;
      if (left) { sent.fail.set(url, left - 1); throw new actual.ApiError(0, "network"); }
      sent.parts.push({ url, size: blob.size }); onProgress(1);
    },
  };
});
const { api, ApiError, REQUEST_TIMEOUT_MS } = await import("../lib/api");
const { uploadFile, resumeKey, UploadStopped, PART_WAITS_MS } = await import("../lib/upload");

const at = (version: number, extra: Partial<Project> = {}): Project => ({ ...emptyProject(), version, ...extra });
const fail = (status: number) => Object.assign(new Error("x"), { status });
const reply = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

beforeEach(() => { session.token = "old"; session.renews = true; sent.parts = []; sent.fail.clear(); localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("saver", () => {
  const make = (put: () => Promise<void>) => {
    vi.useFakeTimers();
    const states: SaveState[] = [], kept: (number | null)[] = [];
    const saver = createSaver(null, put, (s) => states.push(s), 10, 100, (p) => kept.push(p?.version ?? null));
    return { saver, states, kept };
  };

  it("says signed out, keeps a copy, and saves once signed in again", async () => {
    let status = 401;
    const { saver, states, kept } = make(async () => { if (status) throw fail(status); });
    saver.schedule(at(1));
    await vi.advanceTimersByTimeAsync(20);
    expect([states.at(-1), kept.at(-1)]).toEqual(["signedout", 1]);
    status = 0;
    await vi.advanceTimersByTimeAsync(200);
    expect([states.at(-1), kept.at(-1), saver.version()]).toEqual(["saved", null, 1]);
  });

  it("tries a request that timed out at the server (408) again", async () => {
    let calls = 0;
    const { saver, states } = make(async () => { if (++calls === 1) throw fail(408); });
    saver.schedule(at(1));
    await vi.advanceTimersByTimeAsync(300);
    expect([calls, states.at(-1)]).toEqual([2, "saved"]);
  });

  it("keeps the newest edits after a conflict, without sending them", async () => {
    let calls = 0;
    const { saver, kept } = make(async () => { calls++; throw fail(409); });
    saver.schedule(at(1));
    await vi.advanceTimersByTimeAsync(20);
    saver.schedule(at(2));
    await vi.advanceTimersByTimeAsync(500);
    expect([calls, kept.at(-1)]).toEqual([1, 2]);
  });

  it("keeps a copy of unsent edits when the page is hidden", async () => {
    const { saver, kept } = make(async () => {});
    saver.schedule(at(3));
    saver.stash();
    expect(kept).toEqual([3]);
  });

  it("tries a failed last save a few times after the editor closed, then stops", async () => {
    let calls = 0;
    const { saver } = make(async () => { calls++; throw fail(500); });
    saver.schedule(at(1));
    saver.dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(3);
  });
});

describe("api", () => {
  it("gives up on a request that is never answered", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (_u: string, i: RequestInit) => new Promise((_r, reject) => i.signal!.addEventListener("abort", () => reject(new Error("aborted")))));
    const p = expect(api("/x")).rejects.toMatchObject({ status: 0, code: "network" });
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1);
    await p;
  });

  it("does not take a reply that is not ours for success", async () => {
    vi.stubGlobal("fetch", async () => reply(200, "<html>sign in to the wifi</html>"));
    await expect(api("/x")).rejects.toMatchObject({ code: "bad_response" });
  });

  it("renews a refused sign-in once and sends the request again", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, i: RequestInit) => {
      const auth = (i.headers as Record<string, string>).authorization!;
      seen.push(auth);
      return auth === "Bearer new" ? reply(200, { ok: true }) : reply(401, { error: "unauthorized" });
    });
    expect(await api("/x")).toEqual({ ok: true });
    expect(seen).toEqual(["Bearer old", "Bearer new"]);
    session.token = "old"; session.renews = false;
    await expect(api("/x")).rejects.toMatchObject({ status: 401 });
  });
});

describe("uploading in parts", () => {
  const file = () => new File([new Uint8Array(25)], "a.mp4", { type: "video/mp4", lastModified: 5 });
  let calls: string[] = [];
  /** A Worker with parts of 10 bytes. `done` is what storage already has. */
  const server = (done: number[] = []) => {
    calls = [];
    vi.stubGlobal("fetch", async (u: string, i: RequestInit) => {
      const path = `${i.method} ${u}`;
      calls.push(path);
      if (path.endsWith("/uploads")) return reply(201, { assetId: "A", multipart: { partSize: 10, parts: 3 } });
      if (path.endsWith("/upload")) return reply(200, { partSize: 10, parts: 3, size: 25, done });
      if (path.endsWith("/parts")) return reply(200, { urls: Object.fromEntries((JSON.parse(i.body as string).numbers as number[]).map((n) => [n, `u${n}`])) });
      return reply(202, {});
    });
  };
  const run = (progress: number[] = [], signal?: AbortSignal) => uploadFile("P", file(), "video/mp4", { onProgress: (f) => progress.push(f), sleep: async () => {}, ...(signal ? { signal } : {}) });

  it("sends every part at its size, finishes, and forgets the record", async () => {
    server();
    const progress: number[] = [];
    await run(progress);
    expect(sent.parts.map((p) => [p.url, p.size]).sort()).toEqual([["u1", 10], ["u2", 10], ["u3", 5]]);
    expect(progress.at(-1)).toBe(1);
    expect(calls.at(-1)).toContain("/api/assets/A/complete");
    expect(localStorage.length).toBe(0);
  });

  it("sends a part again after a dropped connection", async () => {
    server();
    sent.fail.set("u2", 2);
    await run();
    expect(sent.parts).toHaveLength(3);
  });

  it("keeps what arrived when a part fails for good, and only sends the rest next time", async () => {
    server();
    sent.fail.set("u3", PART_WAITS_MS.length + 1);
    await expect(run()).rejects.toBeInstanceOf(UploadStopped);
    expect(calls.some((c) => c.startsWith("DELETE"))).toBe(false);
    expect(localStorage.getItem(resumeKey("P", file()))).toBe("A");
    sent.parts = [];
    server([1, 2]);
    await run();
    expect(sent.parts.map((p) => p.url)).toEqual(["u3"]);
    expect(calls.some((c) => c.endsWith("/uploads"))).toBe(false);
  });

  it("removes the file when the person cancels", async () => {
    server();
    const stop = new AbortController();
    await expect(uploadFile("P", file(), "video/mp4", { onProgress: () => stop.abort(), signal: stop.signal, sleep: async () => {} })).rejects.toMatchObject({ code: "cancelled" });
    expect(calls).toContain("DELETE /api/assets/A");
    expect(localStorage.length).toBe(0);
  });

  it("does not send a second copy of a file that had arrived", async () => {
    server();
    localStorage.setItem(resumeKey("P", file()), "OLD");
    const ok = fetch;
    vi.stubGlobal("fetch", async (u: string, i: RequestInit) => (u.endsWith("/OLD/upload") ? reply(409, { error: "not_uploading" })
      : u.endsWith("/OLD/complete") ? reply(200, { status: "ready" }) : ok(u, i)));
    await run();
    expect(calls).toEqual([]);
    expect(sent.parts).toEqual([]);
    expect(localStorage.length).toBe(0);
  });

  it("starts again when the old upload is gone", async () => {
    server();
    localStorage.setItem(resumeKey("P", file()), "OLD");
    const ok = fetch;
    vi.stubGlobal("fetch", async (u: string, i: RequestInit) => (u.endsWith("/OLD/upload") ? reply(404, { error: "not_found" }) : ok(u, i)));
    await run();
    expect(calls.some((c) => c.endsWith("/uploads"))).toBe(true);
    expect(new ApiError(0, "x")).toBeInstanceOf(Error);
  });
});

describe("kept copy of unsaved edits", () => {
  const styled = (n: number) => at(n, { captionStyle: { templateId: "bold", n } });
  const offer = async (server: Project) => (await readRecoveries("p", server))[0] ?? null;
  it("is offered only when it differs from what the server has", async () => {
    await keepRecovery("p", "a", styled(2), 1);
    expect(await offer(styled(2))).toBeNull();
    expect(localStorage.length).toBe(0);
    await keepRecovery("p", "a", styled(2), 1);
    expect(await offer(at(1))).toMatchObject({ base: 1, project: { captionStyle: { n: 2 } } });
  });
  it("leaves no stale copy when there is no room, and nothing after signing out", async () => {
    await keepRecovery("p", "a", styled(2), 1);
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    expect(await keepRecovery("p", "a", styled(3), 1)).toBe(false);
    set.mockRestore();
    expect(localStorage.length).toBe(0);
    await keepRecovery("p", "a", styled(2), 1);
    await clearRecoveries();
    expect(localStorage.length).toBe(0);
    expect(serializeDocument(at(1))).toBeTruthy();
  });
});

describe("small things", () => {
  it("another shape's caption box does not make a 9:16 video out of date", () => {
    const base = at(1, { captionStyle: { templateId: "bold" } });
    const moved = at(2, { captionStyle: { templateId: "bold", boxes: { "4:5": { cx: 0.5, cy: 0.5, w: 0.8 } } } });
    expect(renderKey(moved)).toBe(renderKey(base));
    expect(renderKey(moved, "4:5")).not.toBe(renderKey(base, "4:5"));
    expect(exportIsStale({ renderKey: renderKey(base), docVersion: 1 }, (r) => renderKey(moved, r), 2)).toBe(false);
    expect(exportIsStale({ renderKey: renderKey(base, "4:5"), docVersion: 1, ratio: "4:5" }, (r) => renderKey(moved, r), 2)).toBe(true);
  });
  it("breaks a word that is wider than the cover", () => {
    expect(breakWords((s) => s.length, "ab abcdefgh", 3)).toBe("ab abc def gh");
  });
});
