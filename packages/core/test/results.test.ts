import { describe, expect, it } from "vitest";
import { RESULT_RULES, baseline, createClip, estimate, evaluateResults, parseFeatures, parseResultEntry, videoFeatures, type ResultPost, type VideoFeatures } from "../src";
import { BASIC } from "./helpers";

// Every number here is invented.
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `effect`: how much cuts move the share watched. 0 = only length matters, plus noise. */
function posts(n: number, effect: number, seed = 1): ResultPost[] {
  const r = random(seed);
  return Array.from({ length: n }, (_, i) => {
    const features: VideoFeatures = {
      lengthSec: 10 + r() * 50, cutsPer10s: r() * 6, wordsPerSec: 2 + r(), voiceStartSec: r(),
      brollShare: r() * 0.5, effectsShare: r(), music: r() < 0.5 ? 1 : 0, soundsPer10s: r() * 2,
    };
    const share = 0.7 - 0.006 * features.lengthSec + effect * features.cutsPer10s + (r() - 0.5) * 0.12;
    return {
      id: `p${String(i).padStart(4, "0")}`, platform: "tiktok", views: 1000, features,
      postedOn: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
      avgWatchMs: Math.max(1, Math.round(share * features.lengthSec * 1000)),
    };
  });
}

describe("parseResultEntry", () => {
  const good = { platform: "reels", postedOn: "2026-12-01", views: 500, avgWatchMs: 12_400 };
  it("takes a well-formed entry and drops anything else in it", () => {
    expect(parseResultEntry({ ...good, extra: 1 }, "2026-12-26")).toEqual(good);
  });
  it.each([
    { platform: "youtube" }, { postedOn: "2026-02-30" }, { postedOn: "2027-01-05" }, { postedOn: "01/12/2026" },
    { views: -1 }, { views: 1.5 }, { avgWatchMs: 0 }, { avgWatchMs: "12" },
  ])("refuses %o", (bad) => {
    expect(parseResultEntry({ ...good, ...bad }, "2026-12-26")).toBeNull();
  });
});

describe("videoFeatures", () => {
  const project = createClip(BASIC(), { id: "c1", firstTokenId: "t0", lastTokenId: "t5" });
  it("measures the project, the same every time, with the end card in the length", () => {
    const f = videoFeatures(project)!;
    expect(f.wordsPerSec).toBeCloseTo(4 / f.lengthSec);
    expect(f).toMatchObject({ voiceStartSec: 0, music: 0, brollShare: 0, cutsPer10s: 0 });
    const carded = videoFeatures({ ...project, brand: { endCard: { lines: ["Bye"], ms: 2000 } } })!;
    expect(carded.lengthSec).toBeCloseTo(f.lengthSec + 2);
    expect(carded.wordsPerSec).toBeCloseTo(f.wordsPerSec); // the card has no speech and is not part of the rate
    expect(parseFeatures(JSON.parse(JSON.stringify(f)))).toEqual(f);
  });
  it("is null for an empty video, and stored features are re-checked", () => {
    expect(videoFeatures(BASIC())).toBeNull();
    expect(parseFeatures({ lengthSec: 10 })).toBeNull();
    expect(parseFeatures({ ...videoFeatures(project), lengthSec: 0 })).toBeNull();
  });
});

describe("the test that gates an estimate", () => {
  it("does not run below the minimum, counting one app and enough views only", () => {
    const some = posts(RESULT_RULES.minPosts, 0.05);
    some[0] = { ...some[0]!, views: RESULT_RULES.minViews - 1 };
    some[1] = { ...some[1]!, platform: "reels" };
    expect(evaluateResults(some, "tiktok")).toEqual({ state: "collecting", have: 48, need: 50, fewViews: 1 });
  });

  it("passes when the editing really does move the results, and says from what", () => {
    const e = evaluateResults(posts(80, 0.05), "tiktok");
    expect(e).toMatchObject({ state: "passes", have: 70, nextAt: 90, trained: 50, tested: 20 }); // 71 to 80 wait for the next check
    if (e.state !== "passes") return;
    expect(e.modelError).toBeLessThan(e.baselineError * RESULT_RULES.maxErrorRatio);
    const f = e.posts[10]!.features;
    const g = estimate(e, f);
    expect("share" in g && g.low <= g.share && g.share <= g.high).toBe(true);
    expect(estimate(e, { ...f, lengthSec: 600 })).toEqual({ outside: ["lengthSec"] });
  });

  it("is run again only every 20 posts, so that luck does not get a new chance with each one", () => {
    const all = posts(70, 0, 3);
    const first = evaluateResults(all.slice(0, 50), "tiktok");
    expect(evaluateResults(all.slice(0, 69), "tiktok")).toEqual(first);
    expect(evaluateResults(all, "tiktok")).toMatchObject({ have: 70, nextAt: 90 });
  });

  it("gives the same answer whatever order the posts arrive in", () => {
    const some = posts(60, 0.05);
    expect(evaluateResults([...some].reverse(), "tiktok")).toEqual(evaluateResults(some, "tiktok"));
  });

  it("stays shut when only length matters: at most 3 of 100 sets of pure noise get through", () => {
    let through = 0;
    for (let seed = 1; seed <= 100; seed++) if (evaluateResults(posts(60, 0, seed), "tiktok").state === "passes") through++;
    expect(through).toBeLessThanOrEqual(3);
  }, 60_000);

  it("baseline goes by videos of similar length", () => {
    const rows = posts(40, 0).map((p) => ({ f: p.features, y: p.features.lengthSec < 30 ? 0.8 : 0.2 }));
    const b = baseline(rows);
    expect(b({ ...rows[0]!.f, lengthSec: 12 })).toBe(0.8);
    expect(b({ ...rows[0]!.f, lengthSec: 58 })).toBe(0.2);
  });
});
