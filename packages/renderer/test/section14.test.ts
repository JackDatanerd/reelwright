import { createCanvas } from "@napi-rs/canvas";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { TEMPLATES, ZONES, cssFont, resolveTemplate, touchesCovered } from "@reelwright/templates";
import { OUTPUT_SIZE, drawCaption, drawEndCard, layoutCaption, paintKey, worstBlock, type Ctx2D, type EndCardCtx } from "../src";
import { registerFonts } from "../src/node";
import { cap, mono, plain, recorder, size, tpl } from "./helpers";

// Section 14 audit: caption drawing.

beforeAll(() => { registerFonts(join(__dirname, "../../templates/fonts")); });
const W: number = OUTPUT_SIZE.width, H: number = OUTPUT_SIZE.height;
const measureFor = (t: ReturnType<typeof tpl>) => {
  const ctx = createCanvas(10, 10).getContext("2d");
  return (s: string, px: number) => { ctx.font = cssFont(t.font.family, t.font.weight, px); return ctx.measureText(s).width; };
};

describe("default captions against each platform's screen, with the real fonts", () => {
  const long = [["everything", "happening"], ["WWWWWWWW", "MMMMMMMM", "tonight"], ["a", "much", "longer", "caption", "with", "many", "words", "in", "it"], ["hi"]];
  for (const t of TEMPLATES) {
    it(`${t.name} touches nothing that Reels, TikTok or Shorts cover`, () => {
      const own = tpl(t.id);
      for (const words of long) {
        const b = layoutCaption(measureFor(own), words, OUTPUT_SIZE, own).block;
        const rect = { x: b.left / W, y: b.top / H, w: (b.right - b.left) / W, h: (b.bottom - b.top) / H };
        for (const z of ZONES.filter((z) => z.kind === "ui")) expect(touchesCovered(z, rect), `${z.id} ${words.join(" ")}`).toBe(false);
      }
    });
  }
});

describe("a word too long for a line", () => {
  const url = "https://example.com/a-really-long-path/that-goes-on-and-on-and-on-forever";
  it("is cut across lines, stays on the picture, and is reported", () => {
    for (const t of TEMPLATES) {
      const own = tpl(t.id);
      const l = layoutCaption(measureFor(own), [url], OUTPUT_SIZE, own);
      expect(l.brokenWord, t.id).toBe(true);
      expect(l.block.left, t.id).toBeGreaterThanOrEqual(0);
      expect(l.block.right, t.id).toBeLessThanOrEqual(W);
      expect(l.lines.flatMap((x) => x.words.map((w) => w.text)).join("")).toBe(url);
      expect(new Set(l.lines.flatMap((x) => x.words.map((w) => w.index)))).toEqual(new Set([0]));
      expect(worstBlock(measureFor(own), [cap([[url, 0, 100]])], OUTPUT_SIZE, own)!.broken).toBe(true);
    }
  });
  it("never splits a letter from its accent or an emoji in half", () => {
    const word = "é👨‍👩‍👧‍👦".repeat(60);
    const l = layoutCaption(mono, [word], size, plain);
    const seg = (s: string) => [...new Intl.Segmenter().segment(s)].map((x) => x.segment);
    expect(l.lines.flatMap((x) => x.words.flatMap((w) => seg(w.text)))).toEqual(seg(word));
  });
  it("an ordinary caption is not reported", () => {
    expect(worstBlock(mono, [cap([["hello", 0, 100]])], size, plain)!.broken).toBeUndefined();
  });
});

describe("paused on a caption's first instant", () => {
  for (const t of TEMPLATES) {
    it(`${t.name} shows the caption`, () => {
      const c = cap([["hello", 1000, 1400]]);
      const canvas = createCanvas(W, H), ctx = canvas.getContext("2d");
      drawCaption(ctx as unknown as Ctx2D, c, OUTPUT_SIZE, tpl(t.id), 1000, { settled: true });
      expect(ctx.getImageData(0, 0, W, H).data.some((v, i) => i % 4 === 3 && v === 255)).toBe(true);
    });
  }
  it("redraws when playback starts or stops, since the two pictures differ", () => {
    const t = resolveTemplate({ templateId: "first-pop" }), c = cap([["hello", 1000, 1400]]);
    expect(paintKey(c, t, 1000, { settled: true })).not.toBe(paintKey(c, t, 1000));
  });
});

describe("end card", () => {
  it("an empty first line leaves the second in the second line's style", () => {
    const draw = (lines: string[]) => {
      const fonts: string[] = [];
      const { ctx } = recorder();
      const spy = { ...ctx, fillRect: () => {}, drawImage: () => {}, fillText: function (this: unknown, s: string) { fonts.push(`${s}|${spy.font}`); } } as unknown as EndCardCtx & { font: string };
      drawEndCard(spy, { lines, panel: "#000000", text: "#ffffff", accent: "#ff0000", font: "inter" }, OUTPUT_SIZE, null);
      return fonts;
    };
    const both = draw(["Saltern", "@saltern"]);
    expect(draw(["", "@saltern"])).toEqual([both[1]]);
  });
});
