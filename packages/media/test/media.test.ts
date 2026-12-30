import { describe, expect, it } from "vitest";
import {
  LIMITS, assetPrefix, checkUploadRequest, keyAllowed, keys, parseProbe, pcmToPeaks, proxyArgs, audioArgs, ffprobeArgs, isUuid,
} from "../src";

const U = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const A = "33333333-3333-4333-8333-333333333333";

describe("upload request checks", () => {
  it("accepts mp4, mov, webm", () => {
    expect(checkUploadRequest("a.MP4", "video/mp4", 10).ok).toBe(true);
    expect(checkUploadRequest("a.mov", "video/quicktime", 10).ok).toBe(true);
    expect(checkUploadRequest("a.webm", "video/webm", 10).ok).toBe(true);
  });
  it("rejects bad extension, type, size", () => {
    expect(checkUploadRequest("a.exe", "video/mp4", 10)).toEqual({ ok: false, reason: "unsupported_extension" });
    expect(checkUploadRequest("a.mp4", "text/html", 10)).toEqual({ ok: false, reason: "unsupported_content_type" });
    expect(checkUploadRequest("a.mp4", "video/mp4", 0)).toEqual({ ok: false, reason: "bad_size" });
    expect(checkUploadRequest("a.mp4", "video/mp4", 1.5)).toEqual({ ok: false, reason: "bad_size" });
    expect(checkUploadRequest("a.mp4", "video/mp4", LIMITS.maxUploadBytes + 1)).toEqual({ ok: false, reason: "too_large" });
    expect(checkUploadRequest("noext", "video/mp4", 10)).toEqual({ ok: false, reason: "unsupported_extension" });
  });
});

describe("keys", () => {
  it("builds a prefix from three uuids and rejects anything else", () => {
    expect(assetPrefix(U, P, A)).toBe(`u/${U}/${P}/${A}/`);
    expect(() => assetPrefix("../x", P, A)).toThrow();
    expect(isUuid(U)).toBe(true);
  });
  it("keyAllowed enforces the prefix and blocks traversal", () => {
    const pre = assetPrefix(U, P, A);
    expect(keyAllowed(pre, keys.proxy(pre))).toBe(true);
    expect(keyAllowed(pre, `u/${U}/${P}/other/proxy.mp4`)).toBe(false);
    expect(keyAllowed(pre, `${pre}../x`)).toBe(false);
    expect(keyAllowed(pre, `${pre}a//b`)).toBe(false);
    expect(keyAllowed("", "anything")).toBe(false);
    expect(keyAllowed("u/x", "u/x/a")).toBe(false); // prefix must end with /
  });
});

const probe = (over: Record<string, unknown> = {}, fmt = "12.5") => ({
  streams: [
    { codec_type: "video", codec_name: "h264", width: 1920, height: 1080, avg_frame_rate: "30000/1001", ...over },
    { codec_type: "audio", codec_name: "aac" },
  ],
  format: { duration: fmt, format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
});

describe("parseProbe", () => {
  it("reads a normal clip", () => {
    const r = parseProbe(probe());
    expect(r).toMatchObject({ ok: true, info: { durationMs: 12500, width: 1920, height: 1080, fps: 29.97, hasAudio: true, rotation: 0 } });
  });
  it("swaps dimensions for 90/270 rotation (side data and legacy tag)", () => {
    const a = parseProbe(probe({ side_data_list: [{ rotation: -90 }] }));
    expect(a).toMatchObject({ ok: true, info: { width: 1080, height: 1920, rotation: 270 } });
    const b = parseProbe(probe({ tags: { rotate: "90" } }));
    expect(b).toMatchObject({ ok: true, info: { width: 1080, height: 1920, rotation: 90 } });
    const c = parseProbe(probe({ side_data_list: [{ rotation: 180 }] }));
    expect(c).toMatchObject({ ok: true, info: { width: 1920, height: 1080, rotation: 180 } });
  });
  it("flags missing audio, no video, too long, too big, garbage", () => {
    expect(parseProbe({ streams: [{ codec_type: "video", codec_name: "vp8", width: 10, height: 10, avg_frame_rate: "30/1" }], format: { duration: "1", format_name: "matroska,webm" } })).toMatchObject({ ok: true, info: { hasAudio: false } });
    expect(parseProbe({ streams: [{ codec_type: "audio" }], format: { duration: "1", format_name: "mov,mp4" } })).toEqual({ ok: false, error: "no_video_stream" });
    expect(parseProbe({ streams: [{ codec_type: "video", width: 10, height: 10, disposition: { attached_pic: 1 } }], format: { duration: "1", format_name: "mov,mp4" } })).toEqual({ ok: false, error: "no_video_stream" });
    expect(parseProbe(probe({}, String(LIMITS.maxDurationSec + 1)))).toEqual({ ok: false, error: "too_long" });
    expect(parseProbe(probe({ width: 9000 }))).toEqual({ ok: false, error: "too_big_dimensions" });
    expect(parseProbe({ ...probe(), format: { duration: "5", format_name: "hls" } })).toEqual({ ok: false, error: "not_video" });
    // No length in the header (a browser recording) is not an error: the worker measures the decoded file.
    expect(parseProbe(probe({}, "N/A"))).toMatchObject({ ok: true, info: { durationMs: 0 } });
    expect(parseProbe(null)).toEqual({ ok: false, error: "probe_failed" });
    expect(parseProbe({})).toEqual({ ok: false, error: "probe_failed" });
  });
});

describe("ffmpeg args", () => {
  it("never include network protocols and always whitelist file only", () => {
    for (const args of [proxyArgs("/w/in", "/w/out.mp4"), audioArgs("/w/in", "/w/a.m4a"), ffprobeArgs("/w/in")]) {
      const i = args.indexOf("-protocol_whitelist");
      expect(i).toBeGreaterThan(-1);
      expect(args[i + 1]).toBe("file");
    }
  });
  it("proxy is constant 30 fps, faststart, strips metadata", () => {
    const a = proxyArgs("/w/in", "/w/out.mp4").join(" ");
    expect(a).toContain("fps=30");
    expect(a).toContain("+faststart");
    expect(a).toContain("-map_metadata -1");
    expect(a).toContain("0:a:0?"); // audio optional
  });
});

describe("pcmToPeaks", () => {
  it("one peak per 20 ms, scaled to 0..255", () => {
    const rate = 8000; // 160 samples per window
    const n = rate; // 1 second
    const buf = new Uint8Array(n * 2);
    const dv = new DataView(buf.buffer);
    dv.setInt16(10 * 2, 16384, true); // window 0, half scale
    dv.setInt16(170 * 2, -32768, true); // window 1, full scale negative
    const peaks = pcmToPeaks(buf, rate, 50);
    expect(peaks.length).toBe(50);
    expect(peaks[0]).toBe(128);
    expect(peaks[1]).toBe(255);
    expect(peaks[2]).toBe(0);
  });
  it("handles empty and odd-length input", () => {
    expect(pcmToPeaks(new Uint8Array(0))).toEqual([]);
    expect(pcmToPeaks(new Uint8Array(3)).length).toBe(1);
  });
});

import { checkTranscribeParams } from "../src";

describe("transcription request", () => {
  it("an empty body means detect the language with no secondary languages", () => {
    expect(checkTranscribeParams(undefined)).toEqual({ ok: true, params: { mainLanguage: null, secondaryLanguages: [] } });
    expect(checkTranscribeParams({})).toEqual({ ok: true, params: { mainLanguage: null, secondaryLanguages: [] } });
  });
  it("accepts en and sw, drops duplicates and the main language from the secondary list", () => {
    expect(checkTranscribeParams({ mainLanguage: "en", secondaryLanguages: ["sw", "sw", "en"] })).toEqual({ ok: true, params: { mainLanguage: "en", secondaryLanguages: ["sw"] } });
    expect(checkTranscribeParams({ mainLanguage: null, secondaryLanguages: ["en", "sw"] })).toEqual({ ok: true, params: { mainLanguage: null, secondaryLanguages: ["en", "sw"] } });
  });
  it("rejects anything else", () => {
    for (const bad of ["en", 5, [], { mainLanguage: "fr" }, { mainLanguage: 1 }, { secondaryLanguages: "sw" }, { secondaryLanguages: ["xx"] }, { secondaryLanguages: Array(9).fill("sw") }]) expect(checkTranscribeParams(bad), JSON.stringify(bad)).toEqual({ ok: false });
  });
  it("the raw transcript key sits under the asset prefix, so the owner prefix check covers it", () => {
    const p = assetPrefix(U, P, A);
    expect(keys.transcriptRaw(p, "en", "job1")).toBe(`${p}transcript.en.job1.raw.json`);
    expect(keyAllowed(p, keys.transcriptRaw(p, "en", "job1"))).toBe(true);
  });
});
