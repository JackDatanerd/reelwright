import { describe, expect, it } from "vitest";
import { ZONE_IDS, resolveTemplate, zoneById } from "@reelwright/templates";
import { BOX_MAX_W, BOX_MIN_W, fixForZone, frameRect, moveBox, nudgeBox, ownBox, placedRect, resizeBox, toShares, touchesZone } from "../lib/caption-box";

const t = resolveTemplate({ templateId: "subtitle" });
const worst = { width: 700, height: 160 };

describe("moving and resizing the caption box", () => {
  it("starts from the template's own place", () => {
    expect(ownBox(t)).toEqual({ cx: 0.4167, cy: t.clearCenterYRatio, w: t.position.maxWidthRatio });
    // Another shape, or a box the user placed, is exactly what the template or the user says.
    expect(ownBox(t, { width: 1080, height: 1080 }).cy).toBe(t.position.centerYRatio);
  });
  it("a drag moves the centre by the shares the pointer moved and keeps the width", () => {
    expect(moveBox({ cx: 0.5, cy: 0.5, w: 0.8 }, 0.1, -0.2)).toEqual({ cx: 0.6, cy: 0.3, w: 0.8 });
  });
  it("cannot be dragged out of the picture", () => {
    expect(moveBox({ cx: 0.5, cy: 0.5, w: 0.8 }, 5, -5)).toEqual({ cx: 1, cy: 0, w: 0.8 });
  });
  it("dragging an edge moves that edge and leaves the other where it was", () => {
    const r = resizeBox({ cx: 0.5, cy: 0.5, w: 0.6 }, "right", 0.1); // 0.2..0.8 -> 0.2..0.9
    expect(r.w).toBeCloseTo(0.7, 6);
    expect(r.cx - r.w / 2).toBeCloseTo(0.2, 6);
    const l = resizeBox({ cx: 0.5, cy: 0.5, w: 0.6 }, "left", -0.1); // 0.2..0.8 -> 0.1..0.8
    expect(l.cx + l.w / 2).toBeCloseTo(0.8, 6);
    expect(l.w).toBeCloseTo(0.7, 6);
  });
  it("keeps the width between its limits and the fixed edge still", () => {
    const small = resizeBox({ cx: 0.5, cy: 0.5, w: 0.5 }, "right", -0.9);
    expect(small.w).toBe(BOX_MIN_W);
    expect(small.cx - small.w / 2).toBeCloseTo(0.25, 6);
    const big = resizeBox({ cx: 0.5, cy: 0.5, w: 0.5 }, "left", -5);
    expect(big.w).toBeLessThanOrEqual(BOX_MAX_W);
    expect(big.cx + big.w / 2).toBeCloseTo(0.75, 6);
  });
  it("nudge buttons move 1 % and change the width by 2 %", () => {
    const b = { cx: 0.5, cy: 0.5, w: 0.8 };
    expect(nudgeBox(b, "up").cy).toBe(0.49);
    expect(nudgeBox(b, "down").cy).toBe(0.51);
    expect(nudgeBox(b, "left").cx).toBe(0.49);
    expect(nudgeBox(b, "right").cx).toBe(0.51);
    expect(nudgeBox(b, "narrower").w).toBe(0.78);
    expect(nudgeBox({ ...b, w: BOX_MIN_W }, "narrower").w).toBe(BOX_MIN_W);
  });
  it("converts pointer pixels to shares of the picture", () => {
    expect(toShares(50, 100, { width: 200, height: 400 })).toEqual({ dx: 0.25, dy: 0.25 });
    expect(toShares(5, 5, { width: 0, height: 0 })).toEqual({ dx: 0, dy: 0 });
  });
  it("the frame is centred on the box", () => {
    expect(frameRect({ cx: 0.5, cy: 0.5, w: 0.6 }, 0.1)).toEqual({ x: 0.2, y: 0.45, w: 0.6, h: 0.1 });
  });
});

describe("keeping the biggest caption out of a platform's covered area", () => {
  it("a box in the frame's middle reaches Reels' button column; the fix moves it clear and keeps the width", () => {
    const z = zoneById("reels")!;
    const box = { ...ownBox(resolveTemplate({ templateId: "first-pop" })), cx: 0.5 };
    expect(touchesZone(z, box, worst, t)).toBe(true);
    const fix = fixForZone(z, box, worst, t);
    expect(fix.ok).toBe(true);
    if (fix.ok) { expect(fix.box.w).toBe(box.w); expect(touchesZone(z, fix.box, worst, t)).toBe(false); }
  });
  it("changes nothing when the captions are already clear", () => {
    const z = zoneById("reels")!;
    const box = { cx: 0.4, cy: 0.35, w: 0.8 };
    expect(fixForZone(z, box, worst, t)).toEqual({ ok: true, box });
  });
  it("says 'too big' instead of lying when the biggest caption cannot fit", () => {
    expect(fixForZone(zoneById("reels")!, { cx: 0.5, cy: 0.5, w: 0.9 }, { width: 1050, height: 900 }, t)).toEqual({ ok: false, reason: "too_big" });
  });
  it("Grid (a crop) is fixed by moving toward the middle", () => {
    const z = zoneById("grid")!;
    const fix = fixForZone(z, { cx: 0.5, cy: 0.05, w: 0.8 }, worst, { ...t, safeZone: { top: 0, bottom: 0, left: 0.05, right: 0.05 } });
    expect(fix.ok).toBe(true);
    if (fix.ok) expect(fix.box.cy).toBeGreaterThan(0.1);
  });
  it("PROPERTY: when the fix says ok, the biggest caption touches nothing, for every platform (2000 seeded random cases)", () => {
    let seed = 20261221;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    let okCount = 0;
    for (let n = 0; n < 2000; n++) {
      const z = zoneById(ZONE_IDS[Math.floor(rnd() * ZONE_IDS.length)])!;
      const box = { cx: rnd(), cy: rnd(), w: 0.3 + rnd() * 0.7 };
      const big = { width: 200 + Math.floor(rnd() * 700), height: 60 + Math.floor(rnd() * 340) };
      const fix = fixForZone(z, box, big, t);
      if (fix.ok) { okCount++; expect(touchesZone(z, fix.box, big, t), JSON.stringify({ z: z.id, box, big })).toBe(false); }
    }
    expect(okCount).toBeGreaterThan(500); // the property was really exercised, not vacuous
  });
  it("PROPERTY: a caption that clearly fits is NEVER reported as too big (rounding must not turn a fix into a refusal)", () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    for (let n = 0; n < 3000; n++) {
      const z = zoneById(ZONE_IDS[Math.floor(rnd() * ZONE_IDS.length)])!;
      const box = { cx: rnd(), cy: rnd(), w: 0.3 + rnd() * 0.7 };
      const small = { width: 200 + Math.floor(rnd() * 440), height: 60 + Math.floor(rnd() * 300) }; // up to 0.6 of the width, 0.2 of the height
      const fix = fixForZone(z, box, small, t);
      expect(fix.ok, JSON.stringify({ z: z.id, box, small })).toBe(true);
      if (fix.ok) expect(touchesZone(z, fix.box, small, t)).toBe(false);
    }
  });
  it("placedRect holds the block inside the template's own safe zone, like the renderer", () => {
    const r = placedRect({ cx: 0, cy: 0, w: 0.5 }, worst, t);
    expect(r.x).toBeGreaterThanOrEqual(t.safeZone.left - 1e-9);
    expect(r.y).toBeGreaterThanOrEqual(t.safeZone.top - 1e-9);
  });
});
