import { buildTokens, createClip, createTimeMap, emptyProject, removeTokens, splitClip, type Project, type SnapPoint } from "@reelwright/core";
import { describe, expect, it } from "vitest";
import { clipLabel, newClipId, rulerText, rulerTicks, sectionRuns, snapClick, stepTrim, stripMs, stripScale, stripX, timelineMessage } from "../lib/timeline";
import { parseWaveform } from "../lib/waveform";

const project = (): Project => {
  const words = ["one", "two", "three", "four", "five", "six"].map((text, i) => ({ text, startMs: i * 400, endMs: i * 400 + 350 }));
  const tokens = buildTokens({ assetId: "A", words, durationMs: 2400 });
  return createClip({ ...emptyProject(), tokens }, { id: "c0", firstTokenId: tokens[0]!.id, lastTokenId: tokens[5]!.id });
};

describe("timeline helpers", () => {
  it("newClipId never collides, even after clips are removed", () => {
    let p = project();
    expect(newClipId(p)).toBe("clip-2");
    p = { ...p, sequence: [...p.sequence, { ...p.sequence[0]!, id: "clip-2" }] };
    expect(newClipId(p)).toBe("clip-3");
    p = { ...p, sequence: [{ ...p.sequence[0]!, id: "clip-2" }, { ...p.sequence[0]!, id: "c0" }] };
    expect(newClipId(p)).toBe("clip-3");
  });

  it("clipLabel shows the first words that survive", () => {
    let p = project();
    expect(clipLabel(p, "c0")).toBe("one two three four…");
    p = removeTokens(p, "c0", [p.tokens[0]!.id, p.tokens[1]!.id]);
    expect(clipLabel(p, "c0")).toBe("three four five six");
    p = removeTokens(p, "c0", p.tokens.map((t) => t.id));
    expect(clipLabel(p, "c0")).toBe("(no words)");
    expect(clipLabel(p, "nope")).toBe("");
  });

  it("stepTrim moves an edge one token, both ways, and says so at the end of the video", () => {
    const p = project();
    const w = p.tokens;
    const shorter = stepTrim(p, "c0", "end", "shorter");
    expect(shorter.project.sequence[0]!.lastTokenId).toBe(w[4]!.id);
    expect(stepTrim(shorter.project, "c0", "end", "longer").project.sequence[0]!.lastTokenId).toBe(w[5]!.id);
    expect(stepTrim(p, "c0", "end", "longer")).toMatchObject({ changed: false, note: "no_change" });
    expect(stepTrim(p, "c0", "start", "longer")).toMatchObject({ changed: false, note: "no_change" });
    expect(stepTrim(p, "c0", "start", "shorter").project.sequence[0]!.firstTokenId).toBe(w[1]!.id);
    expect(stepTrim(p, "nope", "start", "shorter").note).toBe("unknown_clip");
  });

  it("stepTrim does not cross into another video's tokens", () => {
    const p = project();
    const other = { ...p, tokens: [{ id: "x", assetId: "B", kind: "word" as const, start: 0, end: 10, text: "x" }, ...p.tokens] };
    expect(stepTrim(other, "c0", "start", "longer").changed).toBe(false);
  });

  it("timelineMessage gives the reason, or nothing", () => {
    const p = project();
    const r = splitClip(p, "c0", p.tokens[0]!.id, "c1");
    expect(timelineMessage(r)).toMatch(/already starts/);
    expect(timelineMessage({ project: p, changed: true })).toBe("");
  });
});

describe("trimming a clip that begins or ends with cut words", () => {
  const length = (p: Project) => createTimeMap(p).duration;
  for (const edge of ["start", "end"] as const) {
    it(`every press changes what plays (${edge})`, () => {
      let p = project();
      p = removeTokens(p, "c0", [p.tokens[edge === "start" ? 0 : p.tokens.length - 1]!.id]);
      const shorter = stepTrim(p, "c0", edge, "shorter");
      expect(shorter.changed).toBe(true);
      expect(length(shorter.project)).toBeLessThan(length(p));
    });
  }
});

describe("lane helpers", () => {
  const boxes = [{ start: 0, end: 1000, left: 0, width: 100 }, { start: 1000, end: 2000, left: 104, width: 300 }];
  it("stripMs is the way back from stripX", () => {
    for (const ms of [0, 500, 1000, 1500, 2000]) expect(stripMs(boxes, stripX(boxes, ms))).toBeCloseTo(ms);
  });
  it("ruler labels stay apart", () => {
    expect(rulerTicks(10_000, 800)).toEqual([0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10_000]);
    expect(rulerTicks(600_000, 300).length).toBeLessThanOrEqual(6);
    expect(rulerTicks(0, 800)).toEqual([]);
    expect([0, 1500, 61_000].map(rulerText)).toEqual(["0:00", "0:01.5", "1:01"]);
  });
  it("joins neighbouring clips with the same label into one section", () => {
    let p = project();
    p = splitClip(p, "c0", p.tokens[2]!.id, "c1").project;
    p = { ...p, sequence: p.sequence.map((c) => ({ ...c, label: "Hook" })) };
    expect(sectionRuns(p, createTimeMap(p)).map((r) => [r.label, r.start, r.end])).toEqual([["Hook", 0, createTimeMap(p).duration]]);
  });
  it("reads the pipeline's 0..255 peaks as 0..1", () => {
    expect(parseWaveform({ version: 1, peaksPerSec: 50, peaks: [0, 51, 255] })!.peaks).toEqual([0, 0.2, 1]);
    expect(parseWaveform({ peaks: "no" })).toBeNull();
  });
});

describe("clicks snap by distance on screen", () => {
  const points: SnapPoint[] = [{ ms: 10_000, kind: "clip_start" }];
  it("reaches the same few pixels at every zoom", () => {
    // 10 minutes across 800 px: one pixel is 750 ms
    expect(snapClick(13_000, 750, points, 0)).toBe(10_000);
    expect(snapClick(16_000, 750, points, 0)).toBe(16_000);
    // zoomed right in: 5 ms a pixel, so 100 ms away is 20 px
    expect(snapClick(10_100, 5, points, 0)).toBe(10_100);
    expect(snapClick(10_020, 5, points, 0)).toBe(10_000);
  });
  it("leaves the playhead only its small reach, so a short hop can be made", () => {
    expect(snapClick(50_050, 750, points, 50_000)).toBe(50_000);
    expect(snapClick(51_500, 750, points, 50_000)).toBe(51_500);
  });
  it("knows what a pixel stands for on a strip with widened clips", () => {
    const boxes = [{ start: 0, end: 100, left: 0, width: 50 }, { start: 100, end: 10_100, left: 50, width: 100 }];
    expect(stripScale(boxes, 10)).toBe(2);
    expect(stripScale(boxes, 90)).toBe(100);
    expect(stripScale(boxes, 9999)).toBe(100);
    expect(stripScale([], 5)).toBe(0);
  });
});

describe("the trim arrows go the way they say", () => {
  it("\"shorter\" never lengthens a line that ends in a shortened pause", () => {
    const tokens = buildTokens({ assetId: "A", words: [{ text: "one", startMs: 0, endMs: 400 }, { text: "two", startMs: 400, endMs: 900 }], durationMs: 2900 });
    let p: Project = createClip({ ...emptyProject(), tokens }, { id: "c0", firstTokenId: tokens[0]!.id, lastTokenId: tokens.at(-1)!.id });
    p = { ...p, sequence: [{ ...p.sequence[0]!, tightened: [tokens.at(-1)!.id] }] };
    const length = (q: Project) => createTimeMap(q).duration;
    for (let i = 0; i < 4; i++) {
      const next = stepTrim(p, "c0", "start", "shorter").project;
      expect(length(next)).toBeLessThanOrEqual(length(p));
      p = next;
    }
  });
});
