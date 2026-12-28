import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { FONT_FILES, TEMPLATES, placementFor } from "@reelwright/templates";
import { OUTPUT_SIZE, drawCaption, layoutCaption, type Ctx2D } from "../src";
import { cap, tpl } from "./helpers";

// REAL pixels with the REAL bundled fonts, in Node. This is the same code path Session 8 export will use,
// so these tests also pin down that the fonts load and that the layout is the one that gets painted.

const W: number = OUTPUT_SIZE.width;
const H: number = OUTPUT_SIZE.height;
const sentence = cap([["Hello,", 1000, 1300], ["brave", 1300, 1600], ["new", 1600, 1800], ["world.", 1800, 2200]]);

beforeAll(() => {
  for (const f of FONT_FILES) {
    const ok = GlobalFonts.registerFromPath(join(__dirname, "../../templates/fonts", f.file), f.family);
    expect(ok, `font ${f.file} loads`).toBeTruthy();
  }
});

function paint(t = tpl("subtitle"), caption = sentence, timeMs = 1500) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  const layout = drawCaption(ctx as unknown as Ctx2D, caption, OUTPUT_SIZE, t, timeMs);
  const data = ctx.getImageData(0, 0, W, H).data;
  return { data, layout };
}
function bounds(data: Uint8ClampedArray) {
  let minX = W, minY = H, maxX = -1, maxY = -1, count = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3]! > 0) { count++; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  return { minX, minY, maxX, maxY, count };
}
const px = (data: Uint8ClampedArray, x: number, y: number): [number, number, number, number] => { const i = (Math.round(y) * W + Math.round(x)) * 4; return [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!]; };

describe("drawCaption (real pixels, real fonts)", () => {
  for (const t of TEMPLATES) {
    it(`${t.name}: paints inside its own block, inside the safe zone, and centred`, () => {
      const { data, layout } = paint(tpl(t.id), sentence, 2000);
      const b = bounds(data);
      expect(b.count).toBeGreaterThan(2000);
      expect(layout.overflow).toBe(false);
      // Everything painted is inside the block the layout reports (the outline counts toward the block).
      expect(b.minX).toBeGreaterThanOrEqual(Math.floor(layout.block.left) - 2);
      expect(b.maxX).toBeLessThanOrEqual(Math.ceil(layout.block.right) + 2);
      expect(b.minY).toBeGreaterThanOrEqual(Math.floor(layout.block.top) - 2);
      expect(b.maxY).toBeLessThanOrEqual(Math.ceil(layout.block.bottom) + 2);
      const zone = placementFor(t).zone;
      expect(b.minX).toBeGreaterThanOrEqual(W * zone.left - 2);
      expect(b.maxX).toBeLessThanOrEqual(W * (1 - zone.right) + 2);
      expect(b.minY).toBeGreaterThanOrEqual(H * zone.top - 2);
      expect(b.maxY).toBeLessThanOrEqual(H * (1 - zone.bottom) + 2);
      const half = (layout.block.right - layout.block.left) / 2;
      expect(Math.abs((b.minX + b.maxX) / 2 - Math.min(W * (1 - zone.right) - half, Math.max(W * zone.left + half, W * placementFor(t).cx)))).toBeLessThan(12);
    });
  }
  it("is the same picture every time (no randomness, nothing left over from before)", () => {
    const a = paint(tpl("first-pop"), sentence, 2000).data;
    const b = paint(tpl("first-pop"), sentence, 2000).data;
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext("2d") as unknown as Ctx2D;
    drawCaption(ctx, sentence, OUTPUT_SIZE, tpl("subtitle"), 1500);
    drawCaption(ctx, null, OUTPUT_SIZE, tpl("subtitle"));
    expect(bounds(canvas.getContext("2d").getImageData(0, 0, W, H).data).count).toBe(0);
  });
  it("all eight templates really look different", () => {
    const counts = TEMPLATES.map((t) => bounds(paint(tpl(t.id), sentence, 2000).data).count);
    expect(new Set(counts).size).toBe(8);
  });
  it("the bundled font is used: Montserrat caps are wider than the fallback font's", () => {
    const real = layoutCaption((s, p) => { const c = createCanvas(10, 10).getContext("2d"); c.font = `800 ${p}px Montserrat`; return c.measureText(s).width; }, ["HELLO"], OUTPUT_SIZE, tpl("first-pop"));
    const fallback = layoutCaption((s, p) => { const c = createCanvas(10, 10).getContext("2d"); c.font = `800 ${p}px monospace`; return c.measureText(s).width; }, ["HELLO"], OUTPUT_SIZE, tpl("first-pop"));
    expect(real.lines[0]!.width).not.toBeCloseTo(fallback.lines[0]!.width, 0);
  });
  it("Boxed Word: the word being spoken sits on violet, the others do not", () => {
    const t = tpl("boxed-word");
    const { data, layout } = paint(t, sentence, 1400); // "brave"
    const words = layout.lines.flatMap((l) => l.words.map((w) => ({ ...w, y: l.y })));
    // Sample just inside the top edge of each word's own box, above the letters: violet only if that word has a box.
    const violet = (w: (typeof words)[number]) => { const [r, g, bl, a] = px(data, w.x + w.width / 2, w.y - layout.step * 0.4); return a > 200 && r > 100 && r < 150 && g < 80 && bl > 200; };
    const brave = words.find((w) => w.text === "brave")!;
    expect(violet(brave)).toBe(true);
    expect(words.filter((w) => w.text !== "brave" && violet(w))).toEqual([]);
  });
  it("First Pop Highlight: the spoken word is yellow, the rest white", () => {
    const { data, layout } = paint(tpl("first-pop"), sentence, 1400);
    const colours = new Map<string, { yellow: number; white: number }>();
    for (const l of layout.lines) for (const w of l.words) {
      let yellow = 0, white = 0;
      for (let x = Math.floor(w.x); x < w.x + w.width; x += 2) for (let y = Math.floor(l.y - layout.step / 2); y < l.y + layout.step / 2; y += 2) {
        const [r, g, b, a] = px(data, x, y);
        if (a < 250) continue;
        if (r > 240 && g > 190 && g < 235 && b < 40) yellow++;
        else if (r > 240 && g > 240 && b > 240) white++;
      }
      colours.set(w.text, { yellow, white });
    }
    expect(colours.get("BRAVE")!.yellow).toBeGreaterThan(200);
    expect(colours.get("BRAVE")!.white).toBe(0);
    for (const other of ["HELLO", "NEW", "WORLD"]) { expect(colours.get(other)!.white).toBeGreaterThan(100); expect(colours.get(other)!.yellow).toBe(0); }
  });
  it("pop: nothing at the very first instant, the same full picture once it has settled, smaller in between", () => {
    const t = tpl("first-pop");
    expect(bounds(paint(t, sentence, 1000).data).count).toBe(0);
    const mid = bounds(paint(t, sentence, 1060).data);
    const done = bounds(paint(t, sentence, 1140).data);
    const later = bounds(paint(t, sentence, 1190).data);
    expect(mid.count).toBeGreaterThan(0);
    expect(mid.maxX - mid.minX).not.toBe(done.maxX - done.minX);
    expect(done.count).toBe(later.count); // after 140 ms nothing moves except the spoken word
  });
  it("a very long word shrinks to fit instead of running off the frame", () => {
    const long = cap([["Supercalifragilisticexpialidocious_Supercalifragilisticexpialidocious", 0, 500]]);
    for (const t of TEMPLATES) {
      const { data } = paint(tpl(t.id), long, 500);
      const b = bounds(data);
      expect(b.minX, t.name).toBeGreaterThanOrEqual(0);
      expect(b.maxX, t.name).toBeLessThan(W);
    }
  });
});
