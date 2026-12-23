import { describe, expect, it, vi } from "vitest";
import { beatCacheKey, findBeats, type BeatDeps } from "../lib/beats";

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const deps = (over: Partial<BeatDeps> = {}): BeatDeps => ({ fetchUrl: async () => "u", decode: async () => new Float32Array(4), detect: async () => ({ grid: { beats: [0, 500], bpm: 120 }, hits: [40] }), store: memory(), ...over });

describe("findBeats", () => {
  it("remembers a grid and a 'no beat' answer per file", async () => {
    for (const answer of [{ beats: [0, 500], bpm: 120 }, null]) {
      const detect = vi.fn(async () => ({ grid: answer, hits: [40] }));
      const d = deps({ detect });
      const first = await findBeats("M", d);
      expect(await findBeats("M", d)).toEqual(first);
      expect(detect).toHaveBeenCalledTimes(1);
      expect(first.kind).toBe(answer ? "ready" : "none");
    }
  });

  it("ignores a damaged or blocked cache", async () => {
    const store = memory();
    store.setItem(beatCacheKey("M"), '{"beats":[5,1],"bpm":120}');
    expect(await findBeats("M", deps({ store }))).toEqual({ kind: "ready", grid: { beats: [0, 500], bpm: 120 }, hits: [40] });
    const blocked = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } };
    expect((await findBeats("M", deps({ store: blocked }))).kind).toBe("ready");
  });

  it("reports a failure and does not remember it", async () => {
    const store = memory();
    expect(await findBeats("M", deps({ store, decode: async () => { throw new Error("bad"); } }))).toEqual({ kind: "error" });
    expect(store.getItem(beatCacheKey("M"))).toBeNull();
  });
});
