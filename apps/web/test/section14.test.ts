import { describe, expect, it } from "vitest";
import { CLEAR_OF_PLATFORMS, TEMPLATES, ZONES, placementFor, resolveTemplate, withBox } from "@reelwright/templates";
import { layoutCaption } from "@reelwright/renderer";
import { fixForZone, holdBox, nudgeBox, ownBox, touchesZone, widestBox } from "../lib/caption-box";

// Section 14 audit: the editor's caption box agrees with where the renderer draws.

const size = { width: 1080, height: 1920 };
const measure = (t: string, px: number) => [...t].length * px * 0.55;
const words = ["everything", "happening", "tonight", "everywhere"];
const blockOf = (style: object) => layoutCaption(measure, words, size, resolveTemplate(style)).block;
const shares = (b: ReturnType<typeof blockOf>) => ({ width: (b.right - b.left) / size.width, height: (b.bottom - b.top) / size.height });

describe("the box and the drawing of an untouched default", () => {
  for (const t of TEMPLATES) {
    it(`${t.name}: the frame is where the words are, and the first nudge moves them one step from there`, () => {
      const style = { templateId: t.id };
      const own = resolveTemplate(style);
      const b = blockOf(style);
      const shown = holdBox(ownBox(own), placementFor(own).zone, shares(b));
      expect(shown.cx).toBeCloseTo((b.left + b.right) / 2 / size.width, 3);
      expect(shown.cy).toBeCloseTo((b.top + b.bottom) / 2 / size.height, 3);
      expect(shown.w).toBeLessThanOrEqual(widestBox(CLEAR_OF_PLATFORMS));
      const next = holdBox(nudgeBox(shown, "up"), own.safeZone, shares(b));
      const moved = blockOf(withBox(style, next));
      expect(moved.top).toBeCloseTo(b.top - 0.01 * size.height, 0);
      expect(moved.left).toBeCloseTo(b.left, 0);
      expect(moved.right).toBeCloseTo(b.right, 0);
    });
  }
  it("moving it clear of a crop does not let the words re-wrap wider than what was checked", () => {
    const t = resolveTemplate({ templateId: "first-pop" });
    const b = blockOf({ templateId: "first-pop" });
    const worst = { width: b.right - b.left, height: b.bottom - b.top };
    for (const z of ZONES) {
      const fix = fixForZone(z, ownBox(t), worst, t);
      expect(fix.ok, z.id).toBe(true);
      if (!fix.ok) continue;
      expect(touchesZone(z, fix.box, worst, t), z.id).toBe(false);
      const own = ownBox(t);
      if (fix.box.cx === own.cx && fix.box.cy === own.cy && fix.box.w === own.w) continue; // already clear: nothing is saved
      const after = blockOf(withBox({ templateId: "first-pop" }, fix.box));
      expect(after.right - after.left, z.id).toBeLessThanOrEqual(worst.width + 0.5);
    }
  });
});
