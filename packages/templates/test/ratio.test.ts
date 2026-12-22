import { OTHER_RATIOS } from "@reelwright/core";
import { describe, expect, it } from "vitest";
import { BOX_RATIOS, normalizeCaptionStyle, resolveTemplate, sameStyle, styleForRatio, withBox, withCase, withTemplate } from "../src";

const A = { cx: 0.5, cy: 0.3, w: 0.8 };
const B = { cx: 0.4, cy: 0.8, w: 0.6 };

describe("a caption box per output shape", () => {
  it("lists the same shapes as core", () => expect([...BOX_RATIOS]).toEqual([...OTHER_RATIOS]));
  it("4:5 and 1:1 use the 9:16 box until given their own", () => {
    const s = withBox({}, A);
    for (const r of BOX_RATIOS) expect(styleForRatio(s, r).box).toEqual(A);
    const t = withBox(s, B, "1:1");
    expect(styleForRatio(t, "1:1").box).toEqual(B);
    expect(styleForRatio(t, "4:5").box).toEqual(A);
    expect(styleForRatio(t, "9:16").box).toEqual(A);
    expect(styleForRatio(t, "1:1")).not.toHaveProperty("boxes");
    expect(resolveTemplate(styleForRatio(t, "1:1")).position).toMatchObject({ centerXRatio: 0.4, centerYRatio: 0.8 });
    expect(styleForRatio(withBox(t, null, "1:1"), "1:1").box).toEqual(A);
    expect(withBox(t, null, "1:1")).toEqual(s);
  });
  it("resetting the 9:16 box leaves another shape's own box", () => {
    const s = withBox(withBox(withBox({}, A), B, "4:5"), null);
    expect(s.box).toBeUndefined();
    expect(s.boxes).toEqual({ "4:5": B });
  });
  it("survives template and case changes, counts as a different style, and junk is dropped", () => {
    const s = withBox({}, B, "4:5");
    expect(withCase(withTemplate(s, "boxed-word"), "upper").boxes).toEqual({ "4:5": B });
    expect(sameStyle(s, {})).toBe(false);
    expect(normalizeCaptionStyle({ boxes: { "4:5": { cx: 9, cy: 0, w: 1 }, "16:9": A } }).boxes).toBeUndefined();
  });
});
