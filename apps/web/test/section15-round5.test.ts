// @vitest-environment jsdom
// Section 15, round 5: face ranges on the wire, a signed-out draft, whose browser copies are whose, a lost answer to
// account deletion, and fetching a finished video.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyProject } from "@reelwright/core";

const world = vi.hoisted(() => ({
  session: true,
  user: null as null | { data: { user: unknown }; error: unknown },
  signedOut: 0,
}));
vi.mock("../lib/supabase", () => ({
  supabase: () => ({
    auth: {
      getSession: async () => ({ data: { session: world.session ? { access_token: "t" } : null }, error: null }),
      refreshSession: async () => { world.session = false; return { data: { session: null }, error: { name: "AuthApiError" } }; },
      getUser: async () => world.user ?? { data: { user: { id: "u1" } }, error: null },
      signOut: async () => { world.signedOut++; world.session = false; return { error: null }; },
    },
    from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: null, error: { code: "42501" } }) }) }) }),
  }),
}));

import { deleteAccount, pendingDeletions, settleDeletion } from "../lib/account";
import { liveDraftDeps } from "../lib/draft";
import { liveDeps } from "../lib/faces";
import { fetchVideo } from "../lib/publish";
import { clearRecoveries, hasRecoveries, keepRecovery, setBigStore, signedIn } from "../lib/recovery";

const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const gone = { data: { user: null }, error: { code: "user_not_found" } };
const keep = (project: string, owner: string | null) => keepRecovery(project, "s", emptyProject(), 1, Date.now(), owner);

beforeEach(() => { world.session = true; world.user = null; world.signedOut = 0; setBigStore(null); localStorage.clear(); });
afterEach(() => { vi.unstubAllGlobals(); setBigStore(undefined); });

describe("finding faces", () => {
  it("sends the ranges as the object the server reads, not as a string of it", async () => {
    let sent: unknown;
    vi.stubGlobal("fetch", async (_u: string, i: RequestInit) => { sent = JSON.parse(String(i.body)); return new Response("{}", { status: 202 }); });
    await liveDeps.start("a", [[0, 1000]]);
    expect(sent).toEqual({ ranges: [[0, 1000]] });
  });
});

describe("the draft, signed out", () => {
  it("says to sign in rather than blaming the network", async () => {
    world.session = false;
    await expect(liveDraftDeps.hasTranscript("a")).rejects.toMatchObject({ status: 401, code: "unauthorized" });
    world.session = true;
    await expect(liveDraftDeps.hasTranscript("a")).rejects.toMatchObject({ code: "network" });
  });
});

describe("browser copies on a shared browser", () => {
  it("signing out removes your own and untagged copies, and leaves another person's", async () => {
    await keep("A", "u1");
    await keep("B", "u2");
    await keep("C", null);
    await clearRecoveries("u1");
    expect(Object.keys(localStorage).filter((k) => k.startsWith("rw-recovery:"))).toEqual(["rw-recovery:B:s"]);
    expect(await hasRecoveries("u1")).toBe(false);
    expect(await hasRecoveries("u2")).toBe(true);
    signedIn("u1");
  });
});

describe("deleting the account", () => {
  const copyLeft = () => hasRecoveries("u1");

  it("clears up when it worked", async () => {
    await keep("A", "u1");
    vi.stubGlobal("fetch", answer(200, { deleted: true }));
    await deleteAccount("u1");
    expect(await copyLeft()).toBe(false);
    expect(pendingDeletions()).toEqual([]);
  });
  it("finds out that it worked when the answer is lost", async () => {
    await keep("A", "u1");
    vi.stubGlobal("fetch", async () => { throw new TypeError("dropped"); });
    world.user = gone;
    await deleteAccount("u1");
    expect(await copyLeft()).toBe(false);
    expect(world.signedOut).toBe(1);
  });
  it("settles it at the next visit when it could not be found out", async () => {
    await keep("A", "u1");
    vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
    world.user = { data: { user: null }, error: { name: "AuthRetryableFetchError" } };
    await expect(deleteAccount("u1")).rejects.toMatchObject({ code: "network" });
    expect(await copyLeft()).toBe(true);
    expect(pendingDeletions()).toEqual(["u1"]);
    await settleDeletion("u2"); // someone else is signed in: not theirs to settle
    expect(await copyLeft()).toBe(true);
    world.user = gone;
    await settleDeletion("u1");
    expect(await copyLeft()).toBe(false);
    expect(pendingDeletions()).toEqual([]);
  });
  it("keeps the copies when the account is still there", async () => {
    await keep("A", "u1");
    vi.stubGlobal("fetch", answer(500, { error: "internal" }));
    await expect(deleteAccount("u1")).rejects.toMatchObject({ status: 500 });
    await settleDeletion("u1");
    expect(await copyLeft()).toBe(true);
    expect(pendingDeletions()).toEqual([]);
  });
  it("keeps nothing pending after a clear refusal", async () => {
    vi.stubGlobal("fetch", answer(429, { error: "rate_limited" }));
    await expect(deleteAccount("u1")).rejects.toMatchObject({ status: 429 });
    expect(pendingDeletions()).toEqual([]);
  });
  it("a first refused sign-in is not taken for a deletion", async () => {
    await keep("A", "u1");
    vi.stubGlobal("fetch", answer(401, { error: "unauthorized" }));
    await expect(deleteAccount("u1")).rejects.toMatchObject({ status: 401 });
    expect(await copyLeft()).toBe(true);
    expect(pendingDeletions()).toEqual([]);
  });
});

describe("fetching a finished video", () => {
  const streamed = (chunks: string[], length: number) => async () => new Response(new ReadableStream({
    start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); },
  }), { headers: { "content-length": String(length) } });

  it("says how far it is and returns the whole file", async () => {
    vi.stubGlobal("fetch", streamed(["ab", "cd"], 4));
    const seen: number[] = [];
    const blob = await fetchVideo("u", { onProgress: (f) => seen.push(f) });
    expect([seen, blob.size, blob.type]).toEqual([[0.5, 1], 4, "video/mp4"]);
  });
  /** A download that never brings anything, and ends only when stopped. */
  const silent = async (_u: string, i: RequestInit) => new Response(new ReadableStream({
    start(c) { i.signal!.addEventListener("abort", () => c.error(new DOMException("stopped", "AbortError"))); },
  }));
  it("gives up when nothing arrives", async () => {
    vi.stubGlobal("fetch", silent);
    await expect(fetchVideo("u", { stallMs: 20 })).rejects.toThrow("stopped");
  });
  it("can be cancelled", async () => {
    vi.stubGlobal("fetch", silent);
    const stop = new AbortController();
    const got = fetchVideo("u", { signal: stop.signal });
    setTimeout(() => stop.abort(), 5);
    await expect(got).rejects.toThrow("stopped");
  });
});
