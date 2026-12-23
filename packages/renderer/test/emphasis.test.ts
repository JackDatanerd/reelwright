import { describe, expect, it } from "vitest";
import { resolveTemplate, sameStyle, withEmphasis, TEMPLATES } from "@reelwright/templates";
import { paintKey, stressScale } from "../src";
import { drawFrame } from "../src/node";

const size = { width: 540, height: 960 };
const caption = (emphasis: boolean) => [{ start: 0, end: 2000, text: "pay 500 now", words: [
  { tokenId: "a", text: "pay", start: 0, end: 400 },
  { tokenId: "b", text: "500", start: 600, end: 1000, ...(emphasis ? { emphasis: true as const } : {}) },
  { tokenId: "c", text: "now", start: 1200, end: 1500 },
] }];
const count = (rgba: Uint8ClampedArray, r: number, g: number, b: number) => {
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4) if (rgba[i + 3]! > 250 && Math.abs(rgba[i]! - r) < 8 && Math.abs(rgba[i + 1]! - g) < 8 && Math.abs(rgba[i + 2]! - b) < 8) n++;
  return n;
};

describe("marked words", () => {
  it("are highlighted unless the switch is off, in every template", () => {
    for (const t of TEMPLATES) {
      const style = { templateId: t.id };
      const fill = resolveTemplate(style).emphasis!.fill!;
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(fill.slice(i, i + 2), 16)) as [number, number, number];
      const on = drawFrame(caption(true), style, 1900, size).rgba;
      const off = drawFrame(caption(true), withEmphasis(style, { highlight: false }), 1900, size).rgba;
      expect(count(on, r, g, b), t.id).toBeGreaterThan(count(off, r, g, b) + 50);
      expect(Buffer.from(off).equals(Buffer.from(drawFrame(caption(false), style, 1900, size).rgba)), t.id).toBe(true);
    }
  });
  it("pop as they are spoken only when that switch is on", () => {
    const style = { templateId: "subtitle" };
    const popping = withEmphasis(style, { popStress: true });
    const at = 710;
    expect(Buffer.from(drawFrame(caption(true), popping, at, size).rgba).equals(Buffer.from(drawFrame(caption(true), style, at, size).rgba))).toBe(false);
    expect(Buffer.from(drawFrame(caption(true), popping, 1100, size).rgba).equals(Buffer.from(drawFrame(caption(true), style, 1100, size).rgba))).toBe(true);
    expect(paintKey(caption(true)[0]!, resolveTemplate(popping), 650)).not.toBe(paintKey(caption(true)[0]!, resolveTemplate(popping), 710));
    expect(stressScale(0)).toBe(1);
    expect(stressScale(110)).toBeCloseTo(1.2);
    expect(stressScale(220)).toBe(1);
  });
  it("keeps the switches small and comparable", () => {
    expect(withEmphasis({}, { highlight: true, popStress: false })).toEqual({ templateId: "subtitle" });
    expect(sameStyle({}, { highlight: false })).toBe(false);
    expect(withEmphasis({ popStress: true }, { highlight: false })).toEqual({ templateId: "subtitle", highlight: false, popStress: true });
  });
});
