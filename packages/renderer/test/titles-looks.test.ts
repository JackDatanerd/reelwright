import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { DEFAULT_TITLE_STYLE, resolveTemplate, resolveTitle } from "@reelwright/templates";
import { layoutCaption, OUTPUT_SIZE, titlesKey } from "../src";
import { captionFrames, registerFonts } from "../src/node";

registerFonts(fileURLToPath(new URL("../../templates/fonts", import.meta.url)));
const measure = (text: string, px: number, weight = 400) => [...text].length * px * (weight >= 900 ? 0.6 : 0.5);
const t = resolveTemplate({});
const said = (looks: Array<object | undefined>, breaks: number[] = []) => looks.map((look, i) => ({ text: "word", start: 0, end: 1, ...(look ? { look } : {}), ...(breaks.includes(i) ? { newLine: true } : {}) }));

describe("layout with looks and line breaks", () => {
  it("is unchanged without them", () => {
    expect(layoutCaption(measure, ["aa", "bb"], OUTPUT_SIZE, t, said([undefined, undefined]))).toEqual(layoutCaption(measure, ["aa", "bb"], OUTPUT_SIZE, t));
  });
  it("makes a larger word wider and its line taller, and a bold one wider", () => {
    const plain = layoutCaption(measure, ["aa", "bb"], OUTPUT_SIZE, t);
    const big = layoutCaption(measure, ["aa", "bb"], OUTPUT_SIZE, t, said([{ scale: 1.5 }, undefined]));
    expect(big.lines[0]!.words[0]!.width).toBeCloseTo(plain.lines[0]!.words[0]!.width * 1.5);
    expect(big.lines[0]!.height).toBeCloseTo(plain.lines[0]!.height * 1.5);
    const bold = layoutCaption(measure, ["aa", "bb"], OUTPUT_SIZE, t, said([{ bold: true }, undefined]));
    expect(bold.lines[0]!.words[0]!.width).toBeGreaterThan(plain.lines[0]!.words[0]!.width);
  });
  it("starts a new line where asked, also when that word shows as nothing", () => {
    expect(layoutCaption(measure, ["a", "b", "c"], OUTPUT_SIZE, t, said([undefined, undefined, undefined], [1])).lines.map((l) => l.words.map((w) => w.text))).toEqual([["a"], ["b", "c"]]);
    expect(layoutCaption(measure, ["a", "", "c"], OUTPUT_SIZE, t, said([undefined, undefined, undefined], [1])).lines).toHaveLength(2);
  });
});

describe("titles in the exported frames", () => {
  const size = { width: 270, height: 480 };
  const title = { start: 0, end: 500, words: [{ text: "Hello" }], style: DEFAULT_TITLE_STYLE };
  const captions = [{ start: 600, end: 900, words: [{ text: "spoken", start: 600, end: 900 }] }];
  const frames = [...captionFrames({ captions, captionStyle: {}, titles: [title], fps: 10, frames: 10, size })];
  const ink = (d: Uint8ClampedArray) => d.some((v, i) => i % 4 === 3 && v > 0);
  it("draws a title with no caption, then nothing, then the caption alone", () => {
    expect(frames.map((f) => !f.blank)).toEqual([true, true, true, true, true, false, true, true, true, false]);
    expect(ink(frames[4]!.rgba)).toBe(true);
    expect(titlesKey([{ ...title, template: resolveTitle(title.style) }], 550)).toBe("");
  });
  it("draws both when both are on screen", () => {
    const both = [...captionFrames({ captions: [{ start: 0, end: 900, words: [{ text: "spoken", start: 0, end: 900 }] }], captionStyle: {}, titles: [{ ...title, end: 900 }], fps: 10, frames: 6, size })][5]!;
    const alone = [...captionFrames({ captions: [{ start: 0, end: 900, words: [{ text: "spoken", start: 0, end: 900 }] }], captionStyle: {}, fps: 10, frames: 6, size })][5]!;
    const count = (d: Uint8ClampedArray) => d.reduce((n, v, i) => n + (i % 4 === 3 && v > 0 ? 1 : 0), 0);
    expect(count(both.rgba)).toBeGreaterThan(count(alone.rgba));
  });
});
