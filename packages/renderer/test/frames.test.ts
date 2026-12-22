import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { captionAtTime, captionFrames, drawFrame, registerFonts } from "../src/node";
import { cap } from "./helpers";

const fonts = join(__dirname, "../../templates/fonts");
beforeAll(() => registerFonts(fonts));

const captions = [
  cap([["Hello,", 400, 700], ["brave", 700, 1000], ["world.", 1000, 1400]]),
  cap([["Second", 2000, 2300], ["one", 2300, 2600]]),
];
const eq = (a: Uint8ClampedArray, b: Uint8ClampedArray) => Buffer.from(a.buffer, a.byteOffset, a.length).equals(Buffer.from(b.buffer, b.byteOffset, b.length));

describe("captionAtTime", () => {
  it("start is in, end is out, gaps are empty", () => {
    expect(captionAtTime(captions, 399)).toBeNull();
    expect(captionAtTime(captions, 400)).toBe(captions[0]);
    expect(captionAtTime(captions, 1399)).toBe(captions[0]);
    expect(captionAtTime(captions, 1400)).toBeNull();
    expect(captionAtTime(captions, 2300)).toBe(captions[1]);
    expect(captionAtTime(captions, 9999)).toBeNull();
    expect(captionAtTime([], 5)).toBeNull();
  });
});

describe("captionFrames", () => {
  for (const style of [{ templateId: "first-pop" }, { templateId: "boxed-word" }, { templateId: "subtitle" }, {}]) {
    it(`${JSON.stringify(style)}: every frame equals a fresh draw of that moment (reuse never shows a stale picture)`, () => {
      let n = 0;
      // Streamed, never collected: one frame is 8 MB.
      for (const f of captionFrames({ captions, captionStyle: style, fps: 30, frames: 90 })) {
        n++;
        expect(f.timeMs).toBeCloseTo((f.index * 1000) / 30, 9);
        const fresh = drawFrame(captions, style, f.timeMs);
        expect(f.blank, `blank at frame ${f.index}`).toBe(fresh.blank);
        expect(eq(f.rgba, fresh.rgba), `pixels at frame ${f.index} (${f.timeMs.toFixed(1)} ms)`).toBe(true);
      }
      expect(n).toBe(90);
    });
  }

  it("draws nothing before the first caption and in the gap, and reuses one blank buffer", () => {
    const seen: Record<number, Uint8ClampedArray> = {};
    const blank: Record<number, boolean> = {};
    for (const f of captionFrames({ captions, captionStyle: {}, fps: 30, frames: 90 })) {
      if (f.index === 0 || f.index === 51 || f.index === 30) { seen[f.index] = f.rgba; blank[f.index] = f.blank; }
    }
    expect(blank[0]).toBe(true); // 0 ms
    expect(blank[51]).toBe(true); // 1700 ms, between the captions
    expect(seen[0]).toBe(seen[51]);
    expect(blank[30]).toBe(false); // 1000 ms
    expect(seen[30]!.some((v) => v !== 0)).toBe(true);
  });

  it("only redraws when the picture changes (a settled caption is one buffer, a new spoken word is a new one)", () => {
    let last: Uint8ClampedArray | null = null;
    let changes = 0;
    for (const f of captionFrames({ captions, captionStyle: { templateId: "boxed-word" }, fps: 30, frames: 60 })) {
      if (f.rgba !== last) changes++;
      last = f.rgba;
    }
    // blank, pop-in frames, three spoken words, blank again: far fewer than 60.
    expect(changes).toBeLessThan(20);
    expect(changes).toBeGreaterThan(3);
  });

  it("the animation frames are different pictures (pop-in)", () => {
    const style = { templateId: "first-pop" };
    const a = drawFrame(captions, style, 400);
    const b = drawFrame(captions, style, 440);
    const c = drawFrame(captions, style, 650);
    expect(eq(a.rgba, b.rgba)).toBe(false);
    expect(eq(b.rgba, c.rgba)).toBe(false);
  });
});
