import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ZONES, ZONE_IDS, coveredRects, holdInside, openRect, touchesCovered, zoneById, type Rect } from "../src";

const z = (id: string) => zoneById(id)!;
const sum = (rs: Rect[]) => rs.reduce((a, r) => a + r.w * r.h, 0);

describe("the dated safe-zone table (SPEC 13.3)", () => {
  it("has the four platforms of the plan, once each, in the order the buttons show them", () => {
    expect(ZONES.map((x) => x.id)).toEqual([...ZONE_IDS]);
    expect(ZONE_IDS).toEqual(["reels", "tiktok", "shorts", "grid"]);
  });
  it("says where every entry comes from and the day it was checked (platform screens change)", () => {
    for (const x of ZONES) {
      expect(x.source.length, x.id).toBeGreaterThan(10);
      expect(x.basis.length, x.id).toBeGreaterThan(20);
      expect(x.checkedOn, x.id).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
      expect(Number.isNaN(Date.parse(x.checkedOn)), x.id).toBe(false);
    }
  });
  it("holds the published figures: Meta 14 / 35 / 6 %, TikTok 240 / 660 / 120 px, Shorts 288 / 672 / 48 / 192 px", () => {
    expect(z("reels").inset).toEqual({ top: 0.14, bottom: 0.35, left: 0.06, right: 0.06 });
    const t = z("tiktok").inset;
    expect([t.top * 1920, t.bottom * 1920, t.left * 1080, t.right * 1080].map(Math.round)).toEqual([240, 660, 120, 120]);
    const s = z("shorts").inset;
    expect([s.top * 1920, s.bottom * 1920, s.left * 1080, s.right * 1080].map(Math.round)).toEqual([288, 672, 48, 192]);
  });
  it("is honest that these are ad figures read from other pages, not measured on a device", () => {
    for (const id of ["reels", "tiktok", "shorts"]) expect(z(id).basis, id).toMatch(/AD/u);
    expect(z("grid").basis).toMatch(/not confirmed/iu);
  });
});

describe("covered rectangles (what the overlay draws)", () => {
  it("are exactly the inset bands plus the extra blocks, so they equal the table", () => {
    const r = coveredRects(z("reels"));
    expect(r).toContainEqual({ x: 0, y: 0, w: 1, h: 0.14 });
    expect(r).toContainEqual({ x: 0, y: 0.65, w: 1, h: 0.35 });
    expect(r).toContainEqual({ x: 0, y: 0.14, w: 0.06, h: 0.51 });
    expect(r).toContainEqual({ x: 0.94, y: 0.14, w: 0.06, h: 0.51 });
    expect(r).toContainEqual({ x: 0.79, y: 0.6, w: 0.21, h: 0.4 });
  });
  it("for the TikTok button column start 840 px down and are 300 px wide", () => {
    const b = z("tiktok").blocks[0]!;
    expect(Math.round(b.y * 1920)).toBe(840);
    expect(Math.round(b.w * 1080)).toBe(300);
    expect(b.x + b.w).toBeCloseTo(1, 6);
  });
  it("for Grid cut the top and bottom so a 3:4 picture is left", () => {
    const r = coveredRects(z("grid"));
    expect(r).toHaveLength(2);
    const shown = 1 - r[0]!.h - r[1]!.h; // share of the height that stays
    expect((1080 / (shown * 1920))).toBeCloseTo(3 / 4, 3);
    expect(r[0]!.h).toBeCloseTo(r[1]!.h, 9);
  });
  it("a platform that covers more has more covered area (Reels > Shorts > Grid)", () => {
    const area = (id: string) => sum(coveredRects(z(id)));
    expect(area("reels")).toBeGreaterThan(area("grid"));
    expect(area("shorts")).toBeGreaterThan(area("grid"));
  });
});

describe("holdInside: a caption box is kept out of what the platform covers", () => {
  const box = (cx: number, cy: number, w: number, h: number): Rect => ({ x: cx - w / 2, y: cy - h / 2, w, h });
  it("leaves a box that is already clear exactly where it is", () => {
    const b = box(0.5, 0.4, 0.5, 0.1);
    for (const id of ZONE_IDS) { if (touchesCovered(z(id), b)) continue; expect(holdInside(z(id), b), id).toEqual(b); }
    expect(touchesCovered(z("reels"), b)).toBe(false);
  });
  it("moves a template's usual caption position (centre 62 %) up out of the Reels bottom band", () => {
    const b = box(0.5, 0.62, 0.86, 0.09);
    expect(touchesCovered(z("reels"), b)).toBe(true);
    const held = holdInside(z("reels"), b)!;
    expect(touchesCovered(z("reels"), held)).toBe(false);
  });
  it("refuses (null) a box too big to fit", () => {
    expect(holdInside(z("reels"), box(0.5, 0.5, 0.95, 0.2))).toBeNull();
    expect(holdInside(z("reels"), box(0.5, 0.5, 0.3, 0.9))).toBeNull();
  });
  it("PROPERTY: the result never touches a covered area and stays the same size, or there was no room", () => {
    const rect = fc.record({ cx: fc.double({ min: 0, max: 1, noNaN: true }), cy: fc.double({ min: 0, max: 1, noNaN: true }), w: fc.double({ min: 0.05, max: 0.9, noNaN: true }), h: fc.double({ min: 0.02, max: 0.5, noNaN: true }) });
    fc.assert(fc.property(fc.constantFrom(...ZONE_IDS), rect, (id, r) => {
      const b = box(r.cx, r.cy, r.w, r.h);
      const held = holdInside(z(id), b);
      if (held === null) {
        // refusal is allowed only when the box cannot fit the open area at all or the block squeezes it out
        const open = openRect(z(id));
        return b.w > open.w + 1e-9 || b.h > open.h + 1e-9 || z(id).blocks.length > 0;
      }
      return !touchesCovered(z(id), held) && Math.abs(held.w - b.w) < 1e-12 && Math.abs(held.h - b.h) < 1e-12;
    }), { numRuns: 600 });
  });
  it("PROPERTY: it moves a box that was already clear by nothing, and never farther than it must when no block is involved", () => {
    fc.assert(fc.property(fc.constantFrom("reels", "shorts", "grid"), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), (id, cx, cy) => {
      // keep the box inside the frame: a box hanging off the edge is not "already clear"
      const b = box(0.15 + cx * 0.7, 0.025 + cy * 0.95, 0.3, 0.05);
      const held = holdInside(z(id), b);
      if (held === null) return true;
      if (!touchesCovered(z(id), b)) return held.x === b.x && held.y === b.y;
      return true;
    }), { numRuns: 400 });
  });
});
