import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { resolveTemplate, withBox } from "@reelwright/templates";
import { layoutCaption, paintKey } from "../src";
import { cap, mono, plain, size } from "./helpers";

const at = (cx: number, cy = 0.5, w = 0.8) => ({ ...plain, position: { centerYRatio: cy, maxWidthRatio: w, centerXRatio: cx } });
const words = (s: string) => s.split(" ");

describe("a moved caption block (Session 16)", () => {
  it("without a horizontal centre the block sits in the middle of any shape but 9:16", () => {
    const square = { width: 1000, height: 1000 };
    const a = layoutCaption(mono, words("hello world"), square, plain);
    const b = layoutCaption(mono, words("hello world"), square, { ...plain, position: { centerYRatio: 0.5, maxWidthRatio: 0.8 } });
    expect(b).toEqual(a);
    expect(a.lines[0]!.words.map((w) => w.x)).toEqual([280, 520]);
  });
  it("cx = 0.5 gives the same picture as no cx at all", () => {
    expect(layoutCaption(mono, words("hello world"), size, at(0.5))).toEqual(layoutCaption(mono, words("hello world"), size, plain));
  });
  it("puts the block's centre on cx and every line on it", () => {
    const l = layoutCaption(mono, words("hello world"), size, at(0.3));
    // block 440 wide centred on 300
    expect(l.block.left).toBe(80);
    expect(l.block.right).toBe(520);
    expect(l.lines[0]!.words.map((w) => w.x)).toEqual([80, 320]);
  });
  it("holds the block inside the left and right safe margins (5 % of 1000 = 50 px)", () => {
    const l = layoutCaption(mono, words("hello world"), size, at(0));
    expect(l.block.left).toBe(50);
    const r = layoutCaption(mono, words("hello world"), size, at(1));
    expect(r.block.right).toBe(950);
  });
  it("centres each wrapped line on the same vertical axis", () => {
    const l = layoutCaption(mono, ["aaaaaaaaaa", "bbbbbbbbbb"], size, at(0.4));
    const mids = l.lines.map((ln) => (ln.words[0]!.x + ln.words.at(-1)!.x + ln.words.at(-1)!.width) / 2);
    expect(mids[0]).toBeCloseTo(400, 6);
    expect(mids[1]).toBeCloseTo(400, 6);
  });
  it("a narrower width wraps sooner (resize) and the words do not change", () => {
    const wide = layoutCaption(mono, words("aaaaa bbbbb ccccc"), size, at(0.5, 0.5, 0.9));
    const narrow = layoutCaption(mono, words("aaaaa bbbbb ccccc"), size, at(0.5, 0.5, 0.4));
    expect(narrow.lines.length).toBeGreaterThan(wide.lines.length);
    expect(narrow.lines.flatMap((l) => l.words.map((w) => w.text))).toEqual(["aaaaa", "bbbbb", "ccccc"]);
  });
  it("PROPERTY: wherever it is asked to go, the block stays inside the template's safe zone", () => {
    fc.assert(fc.property(fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0.3, max: 1, noNaN: true }), fc.integer({ min: 1, max: 8 }), (cx, cy, w, n) => {
      const l = layoutCaption(mono, Array.from({ length: n }, (_, i) => "w".repeat(2 + (i % 4))), size, at(cx, cy, w));
      const z = plain.safeZone;
      return l.block.left >= size.width * z.left - 1e-6 && l.block.right <= size.width * (1 - z.right) + 1e-6 && l.block.top >= size.height * z.top - 1e-6 && l.block.bottom <= size.height * (1 - z.bottom) + 1e-6;
    }), { numRuns: 500 });
  });
});

describe("redraw key", () => {
  const c = cap([["hi", 0, 100]]);
  it("changes when the block is moved or resized, so the preview repaints", () => {
    const base = resolveTemplate({ templateId: "subtitle" });
    const keys = new Set([
      paintKey(c, base, 0),
      paintKey(c, resolveTemplate(withBox({ templateId: "subtitle" }, { cx: 0.3, cy: 0.4, w: 0.8 })), 0),
      paintKey(c, resolveTemplate(withBox({ templateId: "subtitle" }, { cx: 0.5, cy: 0.4, w: 0.8 })), 0),
      paintKey(c, resolveTemplate(withBox({ templateId: "subtitle" }, { cx: 0.5, cy: 0.5, w: 0.8 })), 0),
      paintKey(c, resolveTemplate(withBox({ templateId: "subtitle" }, { cx: 0.5, cy: 0.5, w: 0.7 })), 0),
    ]);
    expect(keys.size).toBe(5);
  });
});

import { worstBlock } from "../src";
describe("worstBlock", () => {
  it("is the widest and the tallest block over all captions, not the first", () => {
    const caps = [cap([["hi", 0, 100]]), cap([["aaaaaaaaaa", 200, 300], ["bbbbbbbbbb", 300, 400]]), cap([["hello", 500, 600], ["world", 600, 700]])];
    const w = worstBlock(mono, caps, size, plain)!;
    const two = layoutCaption(mono, ["aaaaaaaaaa", "bbbbbbbbbb"], size, plain);
    expect(w.height).toBe(two.block.bottom - two.block.top);
    // the widest block is a different caption ("hello world", 440 px) from the tallest (the two-line one, 400 px wide)
    expect(w.width).toBe(440);
    expect(w.height).toBeGreaterThan(layoutCaption(mono, ["hi"], size, plain).block.bottom - layoutCaption(mono, ["hi"], size, plain).block.top);
  });
  it("is null when nothing is shown", () => {
    expect(worstBlock(mono, [], size, plain)).toBeNull();
  });
});
