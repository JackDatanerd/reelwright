import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { HOOK_CHECK_LIMITS as L, firstSoundHit, hookChecks, meanAbsDiff, pacingReport, preflight, summarize, type HookInput, type PacingSegment } from "../src";

const good: HookInput = { captionStartMs: 200, voiceStartMs: 100, faceFirstMs: 300, soundHitMs: 0, motion: 10, loop: 3 };
const byId = (i: HookInput, id: string) => hookChecks(i).find((c) => c.id === id)!;

describe("hook checks (SPEC 13.2): each fails on an input made to fail it, and passes its control", () => {
  it("a good opening passes all six, in the order of the plan", () => {
    const r = hookChecks(good);
    expect(r.map((c) => c.id)).toEqual(["motion", "caption", "face", "voice", "sound", "loop"]);
    expect(r.every((c) => c.status === "pass")).toBe(true);
    expect(summarize(r)).toEqual({ pass: 6, fail: 0, unknown: 0, total: 6 });
  });
  it.each([
    ["motion", { motion: 0.4 }, "almost still"],
    ["caption", { captionStartMs: 1200 }, "1.20 s"],
    ["caption", { captionStartMs: null }, "no caption"],
    ["face", { faceFirstMs: 1500 }, "1.50 s"],
    ["face", { faceFirstMs: null }, "No face"],
    ["voice", { voiceStartMs: 900 }, "0.90 s"],
    ["voice", { voiceStartMs: null }, "Nobody speaks"],
    ["sound", { soundHitMs: 2200 }, "2.20 s"],
    ["sound", { soundHitMs: null }, "No sound"],
    ["loop", { loop: 80 }, "will jump"],
  ] as const)("%s fails for %j", (id, change, text) => {
    const c = byId({ ...good, ...change }, id);
    expect(c.status).toBe("fail");
    expect(c.detail.toLowerCase()).toContain(text.toLowerCase());
    // and ONLY that one fails: the others still pass
    expect(summarize(hookChecks({ ...good, ...change })).fail).toBe(1);
  });
  it("the limits are exactly 0.4 s, 0.3 s, 0.8 s and 1 s: on the limit passes, one ms over fails", () => {
    expect(byId({ ...good, captionStartMs: L.captionByMs }, "caption").status).toBe("pass");
    expect(byId({ ...good, captionStartMs: L.captionByMs + 1 }, "caption").status).toBe("fail");
    expect(byId({ ...good, voiceStartMs: L.voiceByMs }, "voice").status).toBe("pass");
    expect(byId({ ...good, voiceStartMs: L.voiceByMs + 1 }, "voice").status).toBe("fail");
    expect(byId({ ...good, faceFirstMs: L.faceByMs }, "face").status).toBe("pass");
    expect(byId({ ...good, faceFirstMs: L.faceByMs + 1 }, "face").status).toBe("fail");
    expect(byId({ ...good, soundHitMs: L.soundByMs }, "sound").status).toBe("pass");
    expect(byId({ ...good, soundHitMs: L.soundByMs + 1 }, "sound").status).toBe("fail");
    expect(byId({ ...good, motion: L.motionMin }, "motion").status).toBe("pass");
    expect(byId({ ...good, motion: L.motionMin - 0.01 }, "motion").status).toBe("fail");
    expect(byId({ ...good, loop: L.loopMax }, "loop").status).toBe("pass");
    expect(byId({ ...good, loop: L.loopMax + 0.01 }, "loop").status).toBe("fail");
  });
  it("what was not measured is 'unknown' with the reason, never a pass and never a fail", () => {
    const r = hookChecks({ captionStartMs: 100, voiceStartMs: 100, why: { face: "Find faces first.", sound: "No waveform.", motion: "Cannot read the picture.", loop: "Cannot read the picture." } });
    expect(r.filter((c) => c.status === "unknown").map((c) => c.id)).toEqual(["motion", "face", "sound", "loop"]);
    expect(r.find((c) => c.id === "face")!.detail).toBe("Find faces first.");
    expect(summarize(r)).toEqual({ pass: 2, fail: 0, unknown: 4, total: 6 });
  });
  it("every rule is written in the text a person reads, with the number", () => {
    for (const c of hookChecks({ ...good, motion: 0, loop: 99, captionStartMs: 5000 })) expect(c.detail).toMatch(/\d/u);
  });
});

describe("firstSoundHit", () => {
  const PER = 50;
  const silent = (s: number) => Array<number>(Math.round(s * PER)).fill(0.01);
  it("is null for a quiet first second even if a sound starts at 1.5 s", () => {
    const peaks = [...silent(1.5), ...Array<number>(50).fill(0.8)];
    expect(firstSoundHit(peaks, PER, 0, 1000)).toBeNull();
    expect(firstSoundHit(peaks, PER, 0, 2000)).toBe(1500);
  });
  it("finds a sound that starts at 0.5 s", () => {
    expect(firstSoundHit([...silent(0.5), ...Array<number>(100).fill(0.7)], PER, 0, 1000)).toBe(500);
  });
  it("counts sound that is already loud at the first sample as a hit at 0", () => {
    expect(firstSoundHit(Array<number>(100).fill(0.6), PER, 0, 1000)).toBe(0);
  });
  it("a slow swell is not a hit until a jump, a sudden bang is", () => {
    const swell = [0.01, 0.02, 0.04, 0.07, 0.09, 0.11, 0.12, 0.13];
    expect(firstSoundHit([...swell, ...silent(1)], PER, 0, 1000)).toBeNull();
    expect(firstSoundHit([...silent(0.3), 0.9, 0.8, 0.7], PER, 0, 1000)).toBe(300);
  });
  it("a quiet but real recording (peaks 0.125, like a 440 Hz test tone at -18 dBFS) is a sound; a noisy room (0.03) is not", () => {
    expect(firstSoundHit(Array<number>(100).fill(0.125), PER, 0, 1000)).toBe(0);
    expect(firstSoundHit(Array<number>(100).fill(0.03), PER, 0, 3000)).toBeNull();
  });
  it("reads from where the first piece starts in the source (fromMs)", () => {
    const peaks = [...Array<number>(100).fill(0.9), ...silent(1.2)]; // loud for the first 2 s of the source, then quiet
    expect(firstSoundHit(peaks, PER, 2000, 3000)).toBeNull();
    expect(firstSoundHit(peaks, PER, 0, 1000)).toBe(0);
  });
  it("PROPERTY: a bang placed anywhere in a silent file is found within one peak of where it is", () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 140 }), (at) => {
      const peaks = Array<number>(200).fill(0.005);
      peaks[at] = 0.9;
      const got = firstSoundHit(peaks, PER, 0, 3000);
      return got === Math.round((at / PER) * 1000);
    }), { numRuns: 140 });
  });
});

describe("meanAbsDiff", () => {
  const px = (v: number, n = 16) => { const a = new Uint8ClampedArray(n * 4); for (let i = 0; i < a.length; i += 4) { a[i] = a[i + 1] = a[i + 2] = v; a[i + 3] = 255; } return a; };
  it("is 0 for the same picture, 255 for black against white, and ignores alpha", () => {
    expect(meanAbsDiff(px(10), px(10))).toBe(0);
    expect(meanAbsDiff(px(0), px(255))).toBe(255);
    const a = px(40); const b = px(40); b[3] = 0;
    expect(meanAbsDiff(a, b)).toBe(0);
  });
  it("is the mean over colour values", () => { expect(meanAbsDiff(px(100), px(110))).toBe(10); });
});

describe("pacing (a rule, labelled as one)", () => {
  const seg = (clipId: string, a: number, b: number, centre = 5000): PacingSegment => ({ clipId, tlStart: a, tlEnd: b, centre });
  it("one 8 s still shot is flagged; its length is reported", () => {
    const r = pacingReport([seg("c1", 0, 8000)]);
    expect(r.shots).toBe(1);
    expect(r.meanShotMs).toBe(8000);
    expect(r.longShots).toEqual([{ startMs: 0, endMs: 8000, lengthMs: 8000 }]);
  });
  it("4 shots of 2.5 s: mean 2.5 s and nothing flagged (different clips are different shots)", () => {
    const r = pacingReport([seg("a", 0, 2500), seg("b", 2500, 5000), seg("c", 5000, 7500), seg("d", 7500, 10000)]);
    expect(r.meanShotMs).toBe(2500);
    expect(r.longShots).toEqual([]);
  });
  it("exactly 5 s is not flagged; 5.001 s is", () => {
    expect(pacingReport([seg("a", 0, 5000)]).longShots).toEqual([]);
    expect(pacingReport([seg("a", 0, 5001)]).longShots).toHaveLength(1);
  });
  it("jump cuts inside one clip at the same framing stay ONE shot, so cutting words does not hide a still shot", () => {
    const r = pacingReport([seg("a", 0, 2500), seg("a", 2500, 5000), seg("a", 5000, 7000)]);
    expect(r.shots).toBe(1);
    expect(r.longShots[0]!.lengthMs).toBe(7000);
  });
  it("a move of the crop by more than 3 % of the width starts a new shot; a smaller drift does not", () => {
    expect(pacingReport([seg("a", 0, 3000, 5000), seg("a", 3000, 6000, 5301)]).shots).toBe(2);
    expect(pacingReport([seg("a", 0, 3000, 5000), seg("a", 3000, 6000, 5300)]).shots).toBe(1);
  });
  it("an empty timeline has no shots and no mean", () => { expect(pacingReport([])).toEqual({ shots: 0, meanShotMs: 0, longShots: [], totalMs: 0 }); });
  it("PROPERTY: the shot lengths add up to the whole timeline", () => {
    fc.assert(fc.property(fc.array(fc.record({ clip: fc.constantFrom("a", "b"), len: fc.integer({ min: 100, max: 4000 }), centre: fc.integer({ min: 0, max: 10000 }) }), { minLength: 1, maxLength: 30 }), (xs) => {
      let t = 0;
      const segs = xs.map((x) => { const s = seg(x.clip, t, t + x.len, x.centre); t += x.len; return s; });
      return pacingReport(segs).totalMs === t;
    }), { numRuns: 300 });
  });
});

describe("pre-flight list", () => {
  const plat = [{ id: "reels", label: "Reels", maxSeconds: 180, captionsTouch: false }, { id: "grid", label: "Grid", maxSeconds: null, captionsTouch: true }];
  const base = { fillersLeft: 0, pausesLeft: 0, durationMs: 30_000, platforms: plat };
  it("a clean 30 s video passes everything it can check, and Grid has no length", () => {
    const r = preflight({ ...base, platforms: [plat[0]!] });
    expect(r.every((c) => c.status === "pass")).toBe(true);
    expect(r.map((c) => c.id)).toEqual(["fillers", "pauses", "zone-reels", "length-reels"]);
  });
  it("fillers and pauses left fail, with the count", () => {
    const r = preflight({ ...base, fillersLeft: 3, pausesLeft: 1 });
    expect(r.find((c) => c.id === "fillers")).toMatchObject({ status: "fail", detail: expect.stringContaining("3 filler words") });
    expect(r.find((c) => c.id === "pauses")).toMatchObject({ status: "fail", detail: expect.stringContaining("1 long pause ") });
  });
  it("a caption that touches a platform's area fails for that platform only", () => {
    const r = preflight(base);
    expect(r.find((c) => c.id === "zone-reels")!.status).toBe("pass");
    expect(r.find((c) => c.id === "zone-grid")!.status).toBe("fail");
  });
  it("length: exactly the limit passes, a ms over fails and says by how much", () => {
    expect(preflight({ ...base, durationMs: 180_000 }).find((c) => c.id === "length-reels")!.status).toBe("pass");
    const over = preflight({ ...base, durationMs: 190_000 }).find((c) => c.id === "length-reels")!;
    expect(over.status).toBe("fail");
    expect(over.detail).toContain("10.0 s over");
  });
  it("no captions means 'unknown' for the zones, not a pass", () => {
    const r = preflight({ ...base, platforms: [{ ...plat[0]!, captionsTouch: null }] });
    expect(r.find((c) => c.id === "zone-reels")!.status).toBe("unknown");
  });
});

import { firstFaceMs } from "../src";
describe("firstFaceMs", () => {
  const fr = (t: number, ...s: number[]) => ({ t, faces: s.map((x) => ({ s: x })) });
  it("is the first sample with a face, counted from where the first piece starts", () => {
    expect(firstFaceMs([fr(5000), fr(5200), fr(5400, 0.9), fr(5600, 0.9)], 5000, 3000)).toBe(400);
  });
  it("is null when the face only comes after the window, or the detector is unsure, or before the piece starts", () => {
    expect(firstFaceMs([fr(0, 0.9), fr(4000, 0.9)], 1000, 3000)).toBe(3000);
    expect(firstFaceMs([fr(0, 0.9), fr(4001, 0.9)], 1000, 3000)).toBeNull();
    expect(firstFaceMs([fr(1000, 0.3), fr(1200, 0.49)], 1000, 3000)).toBeNull();
    expect(firstFaceMs([fr(100, 0.99)], 1000, 3000)).toBeNull(); // before the piece's own start
  });
  it("feeds the 0.8 s check: a face at 0.5 s passes, at 1.5 s fails, never fails to say so", () => {
    const track = [fr(0), fr(500, 0.9)];
    expect(hookChecks({ captionStartMs: 0, voiceStartMs: 0, faceFirstMs: firstFaceMs(track, 0, 3000) }).find((c) => c.id === "face")!.status).toBe("pass");
    expect(hookChecks({ captionStartMs: 0, voiceStartMs: 0, faceFirstMs: firstFaceMs([fr(1500, 0.9)], 0, 3000) }).find((c) => c.id === "face")!.status).toBe("fail");
    expect(hookChecks({ captionStartMs: 0, voiceStartMs: 0, faceFirstMs: firstFaceMs([fr(0), fr(900)], 0, 3000) }).find((c) => c.id === "face")!.detail).toMatch(/No face/);
  });
});

import { loudnessCheck, parseExportLoudness, type ExportLoudness } from "../src";
describe("loudness as exported", () => {
  const ok = { v: 1, silent: false, integratedLufs: -14.1, truePeakDb: -1.6, lra: 6, targetLufs: -14, targetPeakDb: -1.5 };
  it("reads a good report, and silent", () => {
    expect(parseExportLoudness(ok)).toEqual(ok);
    expect(parseExportLoudness({ v: 1, silent: true })).toEqual({ v: 1, silent: true });
  });
  it.each([null, undefined, 3, "x", [], {}, { v: 2, silent: true }, { v: 1 }, { ...ok, silent: "no" }, { ...ok, integratedLufs: NaN }, { ...ok, integratedLufs: "-14" }, { ...ok, integratedLufs: -200 }, { ...ok, truePeakDb: 99 }, { ...ok, lra: -1 }, { ...ok, targetLufs: 5 }])("refuses %j", (bad) => {
    expect(parseExportLoudness(bad)).toBeNull();
  });
  it("not measured yet is 'unknown' and says it is not guessed", () => {
    const c = loudnessCheck(null);
    expect(c.status).toBe("unknown");
    expect(c.detail).toMatch(/not guessed/);
  });
  it("within 1 LU of the target and under the peak limit passes; the numbers are in the text", () => {
    const c = loudnessCheck(parseExportLoudness(ok));
    expect(c.status).toBe("pass");
    expect(c.detail).toContain("-14.1 LUFS");
    expect(c.detail).toContain("-1.6 dBTP");
  });
  it("too quiet, too loud and a hot peak each fail and say which", () => {
    const l = (o: Partial<Extract<ExportLoudness, { silent: false }>>) => loudnessCheck(parseExportLoudness({ ...ok, ...o }));
    expect(l({ integratedLufs: -20 })).toMatchObject({ status: "fail", detail: expect.stringContaining("6.0 LU quieter") });
    expect(l({ integratedLufs: -9 })).toMatchObject({ status: "fail", detail: expect.stringContaining("5.0 LU louder") });
    expect(l({ truePeakDb: -0.2 })).toMatchObject({ status: "fail", detail: expect.stringContaining("peak is above the limit") });
  });
  it("1 LU off is the edge: exactly 1 passes, 1.1 fails", () => {
    expect(loudnessCheck(parseExportLoudness({ ...ok, integratedLufs: -15 })).status).toBe("pass");
    expect(loudnessCheck(parseExportLoudness({ ...ok, integratedLufs: -15.1 })).status).toBe("fail");
  });
  it("a file with no sound is a fail, not a pass", () => {
    expect(loudnessCheck({ v: 1, silent: true }).status).toBe("fail");
  });
});
