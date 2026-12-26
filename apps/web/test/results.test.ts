import { describe, expect, it } from "vitest";
import { evaluateResults } from "@reelwright/core";
import { verdict } from "../lib/results";

describe("the words of the Results card", () => {
  it("with too few posts it counts them and shows no percentage", () => {
    const v = verdict(evaluateResults([], "tiktok"), "TikTok", null);
    expect(v.headline).toBe("No estimate yet: 0 of 50 TikTok posts");
    expect(v.lines.join(" ")).not.toContain("%");
  });
  it("when the model loses, it says both errors and from how many posts, with no estimate", () => {
    const v = verdict({ state: "no_better", fewViews: 1, have: 70, nextAt: 90, trained: 50, tested: 20, modelError: 0.08, baselineError: 0.07 }, "Reels", null);
    expect(v.headline).toContain("does not beat");
    expect(v.lines[0]).toContain("50 older Reels posts, tested on the newest 20");
    expect(v.lines[0]).toContain("8.0 points");
    expect(v.lines[1]).toContain("again at 90");
    expect(v.lines[2]).toContain("1 with under 100 views is saved");
    expect(v.headline + v.lines.join(" ")).not.toMatch(/Estimated|%/);
  });
});
