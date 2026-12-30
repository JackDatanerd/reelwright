// @vitest-environment jsdom
// Section 15, round 4: posting checks, sign-out across tabs, refusals that are not ours, cover titles, browser copies.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, type Project } from "@reelwright/core";
import { createSaver, emptyProject, type SaveState } from "../lib/editor";
import { clearRecoveries, keepRecovery, readRecoveries, setBigStore, signedIn, type BigStore } from "../lib/recovery";
import { breakWords, postProjectChecks } from "../lib/publish";

const edited = (version: number): Project => ({ ...emptyProject(), version });
beforeEach(() => { localStorage.clear(); setBigStore(null); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("before you post", () => {
  it("says when the video runs on long after the last word", () => {
    const video = (durationMs: number) => addTranscript(emptyProject(), "A", buildTokens({ assetId: "A", words: [{ text: "hello", startMs: 0, endMs: 500 }, { text: "there", startMs: 600, endMs: 1000 }], durationMs })).project;
    const long = video(5000);
    const trailing = { ...long, sequence: [{ ...long.sequence[0]!, spanEnd: 5000 }] } as Project;
    const lateCheck = (p: Project) => postProjectChecks(p, "tiktok").find((c) => c.id === "late-cuts")?.status;
    expect(lateCheck(trailing)).toBe("fail");
    expect(lateCheck(video(1000))).toBe("pass");
  });
});

describe("signing out with an editor open in another tab", () => {
  const offlineSaver = (status: () => number, kept: boolean[]) => createSaver(1, async () => { throw { status: status() }; }, () => {}, 800, 5000,
    (u, base) => void keepRecovery("p", "tab2", u, base, Date.now(), "me").then((k) => kept.push(k)));

  it("does not write the copy back, until the same person signs in again", async () => {
    vi.useFakeTimers();
    let status = 0;
    const kept: boolean[] = [];
    const saver = offlineSaver(() => status, kept);
    saver.schedule(edited(2));
    await vi.advanceTimersByTimeAsync(900);
    expect(Object.keys(localStorage)).toContain("rw-recovery:p:tab2");
    status = 401;
    await clearRecoveries("me");
    await vi.advanceTimersByTimeAsync(20_000);
    saver.stash();
    expect(Object.keys(localStorage).filter((k) => k.startsWith("rw-recovery:"))).toEqual([]);
    expect(kept.at(-1)).toBe(false);
    signedIn("someone else");
    await vi.advanceTimersByTimeAsync(5000);
    expect(Object.keys(localStorage)).not.toContain("rw-recovery:p:tab2");
    signedIn("me");
    await vi.advanceTimersByTimeAsync(5000);
    expect(Object.keys(localStorage)).toContain("rw-recovery:p:tab2");
    saver.dispose();
  });

  it("forgets the sign-out as soon as the real client finds that person signed in", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    localStorage.setItem("rw-left:u1", "1");
    localStorage.setItem("sb-x-auth-token", JSON.stringify({ access_token: "a.b.c", refresh_token: "r", token_type: "bearer", expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: "u1", aud: "authenticated" } }));
    const { supabase } = await import("../lib/supabase");
    supabase();
    await vi.waitFor(() => expect(localStorage.getItem("rw-left:u1")).toBeNull());
    vi.unstubAllEnvs();
  });

  it("still keeps the copy when a sign-in merely expired", async () => {
    vi.useFakeTimers();
    const saver = offlineSaver(() => 401, []);
    saver.schedule(edited(2));
    await vi.advanceTimersByTimeAsync(900);
    expect(Object.keys(localStorage)).toContain("rw-recovery:p:tab2");
    saver.dispose();
  });

  it("takes back a large copy that was being written as the person signed out", async () => {
    const held = new Map<string, string>();
    const store: BigStore = {
      put: async (k, v) => { held.set(k, v); localStorage.setItem("rw-left:me", "1"); },
      delete: async (k) => { held.delete(k); },
      entries: async () => [...held],
    };
    setBigStore(store);
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("full"); });
    expect(await keepRecovery("p", "s", edited(2), 1, 1, "me")).toBe(false);
    expect(held.size).toBe(0);
    vi.restoreAllMocks();
  });
});

describe("a refusal that did not come from our server", () => {
  const run = async (error: { status: number; code: string }) => {
    vi.useFakeTimers();
    const states: SaveState[] = [];
    let calls = 0;
    const saver = createSaver(1, async () => { if (++calls === 1) throw error; }, (s) => states.push(s));
    saver.schedule(edited(2));
    await vi.advanceTimersByTimeAsync(10_000);
    return { calls, last: states.at(-1) };
  };
  it.each([400, 403, 404, 407, 409, 422])("tries the save again after a %i", async (status) => {
    expect(await run({ status, code: "error" })).toEqual({ calls: 2, last: "saved" });
  });
  it("still believes our own server, and anyone who says it is too large", async () => {
    expect(await run({ status: 404, code: "not_found" })).toEqual({ calls: 1, last: "rejected" });
    expect(await run({ status: 409, code: "conflict" })).toEqual({ calls: 1, last: "conflict" });
    expect(await run({ status: 413, code: "error" })).toEqual({ calls: 1, last: "rejected" });
  });
});

describe("cover title", () => {
  const measure = (s: string) => [...s].length * 100;
  const whole = (s: string) => Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s), (x) => x.segment);
  it("breaks a long word only between whole characters", () => {
    for (const word of ["abcdefgh👨‍👩‍👧‍👦xyz", "नमस्तेदुनियानमस्ते", "cafe\u0301cafe\u0301cafe\u0301"]) {
      for (const width of [300, 500, 900]) {
        const pieces = breakWords(measure, word, width).split(" ");
        expect(pieces.flatMap(whole)).toEqual(whole(word));
      }
    }
  });
});

describe("large copies when the browser drops its database", () => {
  it("opens it again", async () => {
    const rows = new Map<string, string>();
    let opens = 0;
    let dead = false;
    vi.stubGlobal("indexedDB", {
      open: () => {
        const mine = ++opens;
        const db = {
          createObjectStore: () => {}, close: () => {}, onclose: null, onversionchange: null,
          transaction: () => {
            if (dead && mine === 1) throw new Error("InvalidStateError");
            const tx: { oncomplete?: () => void; objectStore: () => unknown } = {
              objectStore: () => ({
                put: (v: string, k: string) => { rows.set(k, v); }, delete: (k: string) => { rows.delete(k); },
                getAllKeys: () => ({ result: [...rows.keys()] }), getAll: () => ({ result: [...rows.values()] }),
              }),
            };
            setTimeout(() => tx.oncomplete?.(), 0);
            return tx;
          },
        };
        const request: { result: unknown; onsuccess?: () => void } = { result: db };
        setTimeout(() => request.onsuccess?.(), 0);
        return request;
      },
    });
    setBigStore(undefined);
    await readRecoveries("p", emptyProject());
    dead = true;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(await keepRecovery("p", "s", edited(2), 1)).toBe(true);
    expect(opens).toBe(2);
    expect(rows.size).toBe(1);
    vi.restoreAllMocks();
  });
});
