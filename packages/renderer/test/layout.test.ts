import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { TEMPLATES, placementFor } from "@reelwright/templates";
import { activeWordIndex, animationAt, layoutCaption } from "../src";
import { mono, plain, size } from "./helpers";

const words = (s: string) => s.split(" ");

describe("layoutCaption", () => {
  it("keeps a short caption on one line, centred, word by word", () => {
    const l = layoutCaption(mono, words("hello world"), size, plain);
    expect(l.lines).toHaveLength(1);
    // 200 + 40 (space) + 200 = 440 wide, centred in 1000.
    expect(l.lines[0]!.words.map((w) => [w.text, w.x, w.width])).toEqual([["hello", 280, 200], ["world", 520, 200]]);
    expect(l.lines[0]!.y).toBe(1000);
  });
  it("wraps at the width limit and centres the block on the template's centre line", () => {
    // 800 px of text fits: "aaaaaaaaaa bbbbbbbbbb" is 840.
    const l = layoutCaption(mono, ["aaaaaaaaaa", "bbbbbbbbbb"], size, plain);
    expect(l.lines.map((x) => x.words.map((w) => w.text))).toEqual([["aaaaaaaaaa"], ["bbbbbbbbbb"]]);
    expect(l.lines[0]!.y).toBe(1000 - 60);
    expect(l.lines[1]!.y).toBe(1000 + 60);
  });
  it("shrinks the text when one word is wider than a line, but never below the minimum", () => {
    const l = layoutCaption(mono, ["x".repeat(40)], size, plain);
    expect(l.fontPx).toBe(50);
    expect(l.overflow).toBe(false);
    const tiny = layoutCaption(mono, ["x".repeat(400)], size, plain);
    expect(tiny.fontPx).toBe(20);
    // Too long even at the smallest size: cut across lines and reported, never drawn past the edges.
    expect(tiny.brokenWord).toBe(true);
    expect(tiny.overflow).toBe(false);
  });
  it("skips words with nothing to show but keeps the others' numbers", () => {
    const l = layoutCaption(mono, ["a", "", "b"], size, plain);
    expect(l.lines[0]!.words.map((w) => w.index)).toEqual([0, 2]);
    expect(layoutCaption(mono, ["", ""], size, plain).lines).toEqual([]);
    expect(layoutCaption(mono, [], size, plain).lines).toEqual([]);
  });
  it("a box adds its padding around the text and moves the text inside it", () => {
    const boxed = { ...plain, box: { enabled: true, fill: "#000000", padX: 30, padY: 20, radius: 10 } };
    const l = layoutCaption(mono, words("hello world"), size, boxed);
    expect(l.block.right - l.block.left).toBe(440 + 60);
    expect(l.block.bottom - l.block.top).toBe(120 + 40);
    expect(l.lines[0]!.words[0]!.x).toBe(l.block.left + 30);
  });
  it("makes room for the box behind the spoken word, so it cannot stick out of the safe zone", () => {
    const t = { ...plain, activeWord: { ...plain.activeWord, mode: "box" as const, boxPadX: 25 } };
    const l = layoutCaption(mono, words("hello world"), size, t);
    expect(l.block.right - l.block.left).toBe(440 + 50);
  });
  it("without a box the outline still counts toward the block", () => {
    const l = layoutCaption(mono, words("hello world"), size, { ...plain, strokePx: 20 });
    expect(l.block.right - l.block.left).toBe(440 + 20);
  });
  it("moves a caption that is too low or too high back inside the safe zone", () => {
    const low = layoutCaption(mono, words("hello world"), size, { ...plain, position: { ...plain.position, centerYRatio: 0.99 } });
    expect(low.block.bottom).toBe(2000 * 0.9);
    const high = layoutCaption(mono, words("hello world"), size, { ...plain, position: { ...plain.position, centerYRatio: 0.01 } });
    expect(high.block.top).toBe(2000 * 0.1);
  });
  it("shrinks a tall block until it fits between the safe zones", () => {
    const many = words(Array.from({ length: 60 }, () => "wordword").join(" "));
    const l = layoutCaption(mono, many, size, plain);
    expect(l.fontPx).toBeLessThan(100);
    if (!l.overflow) {
      expect(l.block.top).toBeGreaterThanOrEqual(2000 * 0.1 - 0.001);
      expect(l.block.bottom).toBeLessThanOrEqual(2000 * 0.9 + 0.001);
    }
  });
  it("uses the narrower of the width ratio and the side safe zones", () => {
    const narrow = { ...plain, position: { ...plain.position, maxWidthRatio: 1 }, safeZone: { ...plain.safeZone, left: 0.2, right: 0.1 } };
    const l = layoutCaption(mono, ["x".repeat(60)], size, narrow);
    expect(l.block.left).toBeGreaterThanOrEqual(1000 * 0.2 - 0.001);
    expect(l.block.right).toBeLessThanOrEqual(1000 * 0.9 + 0.001);
  });
});

describe("layoutCaption on every built-in template (property)", () => {
  const word = fc.stringOf(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz'ABCDEFGHIJ"), { minLength: 1, maxLength: 14 });
  const text = fc.array(fc.oneof({ weight: 8, arbitrary: word }, { weight: 1, arbitrary: fc.constant("") }), { minLength: 1, maxLength: 12 });
  const measure = (t: string, px: number) => [...t].length * px * 0.56;
  for (const t of TEMPLATES) {
    it(`${t.name}: inside the frame and the safe zone, words in order and not overlapping, size within limits`, () => {
      fc.assert(fc.property(text, (ws) => {
        const frame = { width: 1080, height: 1920 };
        const l = layoutCaption(measure, ws, frame, t);
        const shown = ws.filter((w) => w !== "").length;
        expect(l.lines.flatMap((x) => x.words)).toHaveLength(shown);
        if (shown === 0) return;
        expect(l.fontPx).toBeLessThanOrEqual(t.font.px);
        expect(l.fontPx).toBeGreaterThanOrEqual(t.font.minPx);
        const idx = l.lines.flatMap((x) => x.words.map((w) => w.index));
        expect(idx).toEqual([...idx].sort((a, b) => a - b));
        for (const line of l.lines) {
          for (let i = 1; i < line.words.length; i++) expect(line.words[i]!.x).toBeGreaterThanOrEqual(line.words[i - 1]!.x + line.words[i - 1]!.width - 0.001);
        }
        const z = placementFor(t, frame).zone;
        if (!l.overflow) {
          expect(l.block.left).toBeGreaterThanOrEqual(frame.width * z.left - 0.001);
          expect(l.block.right).toBeLessThanOrEqual(frame.width * (1 - z.right) + 0.001);
          expect(l.block.top).toBeGreaterThanOrEqual(frame.height * z.top - 0.001);
          expect(l.block.bottom).toBeLessThanOrEqual(frame.height * (1 - z.bottom) + 0.001);
          // Centred, or shifted only as far as the margins require.
          const half = (l.block.right - l.block.left) / 2;
          const wanted = Math.min(frame.width * (1 - z.right) - half, Math.max(frame.width * z.left + half, frame.width * placementFor(t, frame).cx));
          expect(Math.abs((l.block.left + l.block.right) / 2 - wanted)).toBeLessThan(0.001);
        }
      }), { numRuns: 300 });
    });
  }
});

describe("activeWordIndex", () => {
  const ws = [{ start: 100 }, { start: 300 }, { start: 500 }];
  it("is the last word that has started", () => {
    expect(activeWordIndex(ws, 99)).toBe(-1);
    expect(activeWordIndex(ws, 100)).toBe(0);
    expect(activeWordIndex(ws, 299)).toBe(0);
    expect(activeWordIndex(ws, 300)).toBe(1);
    expect(activeWordIndex(ws, 9999)).toBe(2);
    expect(activeWordIndex([], 5)).toBe(-1);
  });
});

describe("animationAt", () => {
  it("none and zero-length animations are always fully shown", () => {
    expect(animationAt({ kind: "none", durationMs: 500 }, 0)).toEqual({ alpha: 1, scale: 1 });
    expect(animationAt({ kind: "pop", durationMs: 0 }, 0)).toEqual({ alpha: 1, scale: 1 });
  });
  it("pop starts small and invisible and ends at exactly full size", () => {
    const a = { kind: "pop", durationMs: 200 } as const;
    expect(animationAt(a, 0)).toEqual({ alpha: 0, scale: expect.closeTo(0.7, 6) });
    expect(animationAt(a, 200)).toEqual({ alpha: 1, scale: expect.closeTo(1, 6) });
    expect(animationAt(a, 5000)).toEqual({ alpha: 1, scale: expect.closeTo(1, 6) });
    expect(animationAt(a, -50).alpha).toBe(0);
    const mid = animationAt(a, 60);
    expect(mid.scale).toBeGreaterThan(0.7);
  });
  it("fade goes from 0 to 1 and never changes the size", () => {
    const a = { kind: "fade", durationMs: 100 } as const;
    expect(animationAt(a, 0)).toEqual({ alpha: 0, scale: 1 });
    expect(animationAt(a, 50)).toEqual({ alpha: 0.5, scale: 1 });
    expect(animationAt(a, 100)).toEqual({ alpha: 1, scale: 1 });
  });
});
