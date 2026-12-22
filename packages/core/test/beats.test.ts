import { describe, expect, it } from "vitest";
import { detectBeats, matchBeats } from "../src";
import { drumTrack, hit, rand } from "./synth";

const SR = 22050;

describe("beat detection on invented tracks", () => {
  for (const bpm of [72, 90, 100, 120, 128, 140, 174]) {
    it(`finds the beats of a ${bpm} BPM drum pattern within 50 ms`, () => {
      const { samples, beatsSec } = drumTrack(bpm, 30, SR);
      const grid = detectBeats(samples, SR)!;
      expect(grid).not.toBeNull();
      expect(Math.abs(grid.bpm - bpm)).toBeLessThan(bpm * 0.02);
      const truth = beatsSec.map((s) => Math.round(s * 1000));
      const m = matchBeats(grid.beats, truth, 50);
      expect(m.matched / truth.length).toBeGreaterThanOrEqual(0.95);
      expect(m.extra).toBeLessThanOrEqual(1);
    });
  }

  it("works at 44.1 kHz too", () => {
    const { samples } = drumTrack(110, 20, 44100);
    expect(Math.abs(detectBeats(samples, 44100)!.bpm - 110)).toBeLessThan(2.5);
  });

  it("does not invent beats in a silent lead-in", () => {
    const { samples } = drumTrack(120, 30, SR, 8);
    const grid = detectBeats(samples, SR)!;
    expect(grid.beats[0]!).toBeGreaterThan(7900);
  });

  it("says there is no beat for silence, noise, a held tone, random hits and a very short file", () => {
    const n = SR * 30;
    const r = rand(5);
    expect(detectBeats(new Float32Array(n), SR)).toBeNull();
    expect(detectBeats(Float32Array.from({ length: n }, () => (r() - 0.5) * 0.5), SR)).toBeNull();
    expect(detectBeats(Float32Array.from({ length: n }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 440 * i) / SR)), SR)).toBeNull();
    for (const seed of [1, 2, 3, 4, 5]) {
      const q = rand(seed);
      const x = new Float32Array(n);
      for (let t = q() * 2; t < 29; t += 0.15 + q() * 2) hit(x, SR, t, 300 + q() * 3000, 0.2 + q() * 0.6, 0.01);
      expect(detectBeats(x, SR), `random hits ${seed}`).toBeNull();
    }
    expect(detectBeats(drumTrack(120, 3, SR).samples, SR)).toBeNull();
  });
});

describe("matching hand labels", () => {
  it("matches one to one, closest first", () => {
    expect(matchBeats([100, 130, 900], [120, 500], 50)).toEqual({ matched: 1, missed: 1, extra: 2, offsets: [10] });
  });
});
