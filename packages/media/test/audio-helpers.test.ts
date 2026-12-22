import { describe, expect, it } from "vitest";
import { mixArgs, muxArgs, parseDenoiseDelay, parseLoudness } from "../src";

const report = (i: string) => `[Parsed_loudnorm_0 @ 0x1] \n{\n\t"input_i" : "${i}",\n\t"input_tp" : "-3.10",\n\t"input_lra" : "4.20",\n\t"input_thresh" : "-33.00",\n\t"output_i" : "-14.1",\n\t"target_offset" : "0.10"\n}\n`;

describe("loudness report", () => {
  it("reads the numbers FFmpeg prints", () => {
    expect(parseLoudness(report("-23.50"))).toEqual({ i: -23.5, tp: -3.1, lra: 4.2, thresh: -33, offset: 0.1 });
  });
  it("gives null for silence, nonsense or no report, so nothing is normalised", () => {
    expect(parseLoudness(report("-inf"))).toBeNull();
    expect(parseLoudness(report("-91.00"))).toBeNull();
    expect(parseLoudness("error")).toBeNull();
  });
  it("is applied in one linear pass with the measured values", () => {
    const args = muxArgs("l.txt", "m.wav", "o.mp4", { totalMs: 1000, loudness: { i: -23.5, tp: -3.1, lra: 4.2, thresh: -33, offset: 0.1 } });
    expect(args[args.indexOf("-af") + 1]).toContain("measured_I=-23.5");
    expect(args[args.indexOf("-af") + 1]).toContain("linear=true");
    expect(muxArgs("l.txt", "m.wav", "o.mp4", { totalMs: 1000, loudness: null }).join(" ")).not.toContain("loudnorm");
  });
});

describe("noise filter delay", () => {
  const pcm = (at: number, n = 96000) => { const b = new DataView(new ArrayBuffer(n * 4)); b.setFloat32(at * 4, 0.8, true); return new Uint8Array(b.buffer); };
  it("is where the click comes out, minus where it went in", () => {
    expect(parseDenoiseDelay(pcm(48000 + 1200))).toBe(1200);
    expect(parseDenoiseDelay(pcm(48000))).toBe(0);
  });
  it("refuses a missing, early or very late click", () => {
    expect(parseDenoiseDelay(new Uint8Array(96000 * 4))).toBeNull();
    expect(parseDenoiseDelay(pcm(100))).toBeNull();
    expect(parseDenoiseDelay(pcm(48000 + 20000, 90000))).toBeNull();
  });
  it("is cut from the front of the mixed sound, and not at all when off", () => {
    const on = mixArgs([{ path: "a.wav", leadMs: 0, tailMs: 0 }], "o.wav", { totalMs: 1000, denoiseDelay: 1200 }).join(" ");
    expect(on).toContain("afftdn");
    expect(on).toContain("atrim=start_sample=1200");
    expect(mixArgs([{ path: "a.wav", leadMs: 0, tailMs: 0 }], "o.wav", { totalMs: 1000, denoiseDelay: null }).join(" ")).not.toContain("afftdn");
  });
});
