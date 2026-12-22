import { describe, expect, it } from "vitest";
import { normalizeBox, normalizeCaptionStyle, resolveTemplate, sameStyle, validateTemplate, withBox, withTemplate } from "../src";


describe("the caption box override (Session 16)", () => {
  it("is saved as three shares of the frame and nothing else", () => {
    const s = withBox({ templateId: "subtitle" }, { cx: 0.5, cy: 0.4, w: 0.8 });
    expect(s).toEqual({ templateId: "subtitle", box: { cx: 0.5, cy: 0.4, w: 0.8 } });
  });
  it("moves the resolved template's block and leaves every other look alone", () => {
    const base = resolveTemplate({ templateId: "first-pop" });
    const moved = resolveTemplate(withBox({ templateId: "first-pop" }, { cx: 0.3, cy: 0.4, w: 0.7 }));
    expect(moved.position).toEqual({ centerYRatio: 0.4, maxWidthRatio: 0.7, centerXRatio: 0.3 });
    expect({ ...moved, position: base.position }).toEqual(base);
  });
  it("no box means no horizontal centre at all (the template as before)", () => {
    expect("centerXRatio" in resolveTemplate({ templateId: "subtitle" }).position).toBe(false);
  });
  it("null goes back to the template's own place; switching template keeps the user's box", () => {
    const placed = withBox({ templateId: "subtitle" }, { cx: 0.5, cy: 0.3, w: 0.6 });
    expect(withBox(placed, null)).toEqual({ templateId: "subtitle" });
    expect(withTemplate(placed, "boxed-word").box).toEqual({ cx: 0.5, cy: 0.3, w: 0.6 });
  });
  it("reads a damaged saved box as 'not set' instead of throwing", () => {
    for (const bad of [null, 5, "x", [], { cx: 2, cy: 0.5, w: 0.5 }, { cx: 0.5, cy: -1, w: 0.5 }, { cx: 0.5, cy: 0.5, w: 0.1 }, { cx: NaN, cy: 0.5, w: 0.5 }, { cx: 0.5, cy: 0.5 }]) {
      expect(normalizeBox(bad), JSON.stringify(bad)).toBeUndefined();
      expect(normalizeCaptionStyle({ templateId: "subtitle", box: bad }).box).toBeUndefined();
    }
  });
  it("a box change counts as a different style, and the same box as the same", () => {
    const a = withBox({ templateId: "subtitle" }, { cx: 0.5, cy: 0.3, w: 0.6 });
    expect(sameStyle(a, { templateId: "subtitle" })).toBe(false);
    expect(sameStyle(a, withBox({}, { cx: 0.5, cy: 0.3, w: 0.6 }))).toBe(true);
  });
  it("rounds to 4 decimals so a drag does not fill the document with long numbers", () => {
    expect(withBox({}, { cx: 0.123456789, cy: 0.5, w: 0.5 }).box!.cx).toBe(0.1235);
  });
  it("a template with a horizontal centre is still valid", () => {
    expect(validateTemplate({ ...resolveTemplate(withBox({}, { cx: 0.3, cy: 0.4, w: 0.7 })) })).toEqual([]);
  });
});
