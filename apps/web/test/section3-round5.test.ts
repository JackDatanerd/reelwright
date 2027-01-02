import { afterEach, describe, expect, it, vi } from "vitest";

/** Storage audit (Section 3), round 5. */
const calls: { path: string; at: number }[] = [];
let partMs = 0;
vi.mock("../lib/api", () => ({
  ApiError: class extends Error { constructor(public status: number, public code: string) { super(code); } },
  api: vi.fn(async (path: string, init?: { body?: { numbers?: number[] } }) => {
    calls.push({ path, at: Date.now() });
    if (path.endsWith("/uploads")) return { assetId: "a", multipart: { partSize: 10, parts: 12 } };
    if (path.endsWith("/parts")) return { urls: Object.fromEntries(init!.body!.numbers!.map((n) => [n, `u${n}`])) };
    return {};
  }),
  putFile: () => new Promise<void>((r) => setTimeout(r, partMs)),
}));
const { fingerprintOf, uploadFile, BEAT_MS } = await import("../lib/upload");

afterEach(() => { vi.useRealTimers(); calls.length = 0; });

describe("a slow upload", () => {
  it("is never quiet for longer than a beat, and falls silent when it ends", async () => {
    vi.useFakeTimers({ now: 0, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    partMs = 200_000;
    const file = new File(["x".repeat(120)], "v.mp4", { lastModified: 1 });
    let done = false;
    const sending = uploadFile("p", file, "video/mp4", { onProgress: () => {} }).then(() => { done = true; });
    while (!done) { await vi.advanceTimersByTimeAsync(1000); await new Promise((r) => setImmediate(r)); }
    await sending;
    const heard = calls.map((c) => c.at);
    for (let i = 1; i < heard.length; i++) expect(heard[i]! - heard[i - 1]!).toBeLessThanOrEqual(BEAT_MS);
    const count = calls.length;
    await vi.advanceTimersByTimeAsync(10 * BEAT_MS);
    expect(calls).toHaveLength(count);
  });
});

describe("the fingerprint", () => {
  const MB = 1024 * 1024;
  const take = (middle: number) => { const b = new Uint8Array(8 * MB); b.fill(middle, MB, 7 * MB); return new Blob([b]); };
  it("tells apart two files that share a start, an end and a length", async () => {
    expect(await fingerprintOf(take(1))).not.toBe(await fingerprintOf(take(2)));
  });
  it("is the same for the same bytes", async () => {
    expect(await fingerprintOf(take(1))).toBe(await fingerprintOf(take(1)));
  });
});
