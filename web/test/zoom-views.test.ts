import { describe, expect, it } from "vitest";
import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, clampZoom, scrollToShow, zoomText } from "../lib/zoom";
import { DEFAULT_VIEW, VIEWS, showsScript, showsTimeline } from "../lib/views";

describe("zoom", () => {
  it("Fit is 1, the range is 1 to 8, and anything else is pulled into it and onto a step", () => {
    expect([ZOOM_MIN, ZOOM_MAX, ZOOM_STEP]).toEqual([1, 8, 0.25]);
    expect(clampZoom(0)).toBe(1);
    expect(clampZoom(-5)).toBe(1);
    expect(clampZoom(99)).toBe(8);
    expect(clampZoom(2.3)).toBe(2.25);
    expect(clampZoom(NaN)).toBe(1);
    expect(clampZoom(Infinity)).toBe(1);
    for (let z = 0; z < 12; z += 0.07) { const c = clampZoom(z); expect(c).toBeGreaterThanOrEqual(1); expect(c).toBeLessThanOrEqual(8); expect(clampZoom(c)).toBe(c); }
  });
  it("says Fit at 1 and a percentage above it", () => {
    expect(zoomText(1)).toBe("Fit");
    expect(zoomText(2)).toBe("200%");
    expect(zoomText(1.25)).toBe("125%");
  });
  it("scrolls only when the playhead is out of view, and then puts it a quarter of the way in", () => {
    const view = { left: 1000, width: 800 };
    expect(scrollToShow(view, 1400)).toBeNull();
    expect(scrollToShow(view, 1000 + 24)).toBeNull(); // exactly at the margin: still fine
    expect(scrollToShow(view, 1000 + 23)).toBe(1023 - 200);
    expect(scrollToShow(view, 1800 - 23)).toBe(1777 - 200);
    expect(scrollToShow(view, 3000)).toBe(2800);
    expect(scrollToShow(view, 50)).toBe(0); // never negative
    expect(scrollToShow({ left: 0, width: 0 }, 500)).toBeNull(); // not laid out yet
  });
});

describe("views", () => {
  it("Script, Timeline and Split, with Split as the default", () => {
    expect(VIEWS.map((v) => v.id)).toEqual(["script", "timeline", "split"]);
    expect(DEFAULT_VIEW).toBe("split");
  });
  it("Split shows both; Script hides the timeline; Timeline hides the script", () => {
    expect([showsScript("split"), showsTimeline("split")]).toEqual([true, true]);
    expect([showsScript("script"), showsTimeline("script")]).toEqual([true, false]);
    expect([showsScript("timeline"), showsTimeline("timeline")]).toEqual([false, true]);
  });
});
