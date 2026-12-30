import { describe, expect, it } from "vitest";
import { countedPosts, evaluateResults, type ResultPost, type VideoFeatures } from "@reelwright/core";
import { verdict } from "../lib/results";
import { REFRAME_TEXT } from "../lib/reframe";
import { FRAMING_TEXT } from "../app/project/draft-card";

const features = (i: number): VideoFeatures => ({ lengthSec: 20 + (i % 7) * 5, voiceStartSec: 0.2, wordsPerSec: 2, cutsPer10s: i % 5, brollShare: 0, effectsShare: 0, music: 0, soundsPer10s: 0 });
const posts = (n: number): ResultPost[] => Array.from({ length: n }, (_, i) => ({
  id: `p${String(i).padStart(3, "0")}`, platform: "tiktok" as const, postedOn: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), views: 500,
  avgWatchMs: Math.round((0.3 + (i % 5) * 0.1) * features(i).lengthSec * 1000), features: features(i),
}));

describe("Section 13 round 3: what the screens say", () => {
  it("the estimate counts the posts typed in since the last test", () => {
    const all = posts(65);
    const e = evaluateResults(all, "tiktok");
    expect(e.state).toBe("passes");
    const text = verdict(e, "TikTok", features(1), countedPosts(all, "tiktok")).lines.join(" ");
    expect(text).toContain("Based on 65 of your TikTok posts");
  });
  it("says when crop positions did not fit", () => {
    expect(REFRAME_TEXT.allFull(2, 3, "No room.")).toBe("Framed 2 of 3 clips that had no crop here, or had grown past it. No room.");
    expect(FRAMING_TEXT.full).toMatch(/too large/);
  });
});
