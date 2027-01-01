import { describe, expect, it } from "vitest";
import { LIMITS, assetPrefix, chunkFilterGraph, handleStorageGate, keys, parseAudioProbe, parseProbe, proxyArgs, type BucketLike } from "../src";

const video = (format: Record<string, string>, stream: Record<string, unknown> = {}) => parseProbe({
  format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", ...format },
  streams: [{ codec_type: "video", codec_name: "h264", width: 1280, height: 720, ...stream }],
});
const sound = (duration: string, format = "wav") => parseAudioProbe({ format: { format_name: format, duration }, streams: [{ codec_type: "audio", codec_name: "pcm_s16le" }] });

describe("the early length check", () => {
  it("allows the same margin as the check on what decoded", () => {
    const max = LIMITS.maxDurationSec;
    expect(video({ duration: `${max}.200000` }).ok).toBe(true);
    expect(video({ duration: `${max}.600000` })).toEqual({ ok: false, error: "too_long" });
    expect(sound("600.200000").ok).toBe(true); // music has its own, shorter limit
    expect(sound("600.600000")).toEqual({ ok: false, error: "too_long" });
  });
  it("takes off the time a file's clock starts at", () => {
    const r = video({ duration: "1003.000000", start_time: "1000.000000" });
    expect(r.ok && r.info.durationMs).toBe(3000);
    expect(video({ duration: `${1000 + LIMITS.maxDurationSec + 100}.000000`, start_time: "1000.000000" })).toEqual({ ok: false, error: "too_long" });
    // A negative start (priming) takes nothing off.
    const p = video({ duration: "3.000000", start_time: "-0.023000" });
    expect(p.ok && p.info.durationMs).toBe(3000);
  });
  it("leaves a stream's own duration as it is", () => {
    const r = video({ start_time: "1000.000000" }, { duration: "3.000000" });
    expect(r.ok && r.info.durationMs).toBe(3000);
  });
});

describe("proxy and export arguments", () => {
  const vf = (a: string[]) => a[a.indexOf("-vf") + 1]!;
  it("maps real video only, never a cover picture", () => {
    expect(proxyArgs("i", "o")).toContain("0:V:0");
    const g = chunkFilterGraph([{ path: "a", hasAudio: true, srcStartMs: 0, leadMs: 0, tailMs: 0, frames: 30 }], { width: 1080, height: 1920, fps: 30 });
    expect(g).toContain("[0:V:0]");
  });
  it("converts colours that are not BT.709 and leaves the rest alone", () => {
    expect(vf(proxyArgs("i", "o"))).not.toMatch(/colormatrix|out_color_matrix/);
    expect(vf(proxyArgs("i", "o", { matrix: "rgb" }))).toMatch(/^fps=fps=30:start_time=0,scale=out_color_matrix=bt709/);
    expect(vf(proxyArgs("i", "o", { matrix: "bt601" }))).toContain("colormatrix=bt601:bt709");
    expect(proxyArgs("i", "o", { matrix: "rgb" })).toContain("-colorspace");
  });
  it("holds the last frame only when asked", () => {
    expect(vf(proxyArgs("i", "o"))).not.toContain("tpad");
    expect(vf(proxyArgs("i", "o", { holdSec: 6 }))).toContain("tpad=stop_mode=clone:stop_duration=6.000");
    const seg = { path: "a", hasAudio: true, srcStartMs: 0, leadMs: 0, tailMs: 0, frames: 30 };
    const shape = { width: 1080, height: 1920, fps: 30 };
    expect(chunkFilterGraph([seg], shape)).not.toContain("tpad=stop_mode=clone:stop=1,");
    expect(chunkFilterGraph([{ ...seg, hold: { lastMs: 500, forMs: 2000 } }], shape)).toContain("tpad=stop_mode=clone:stop=1,");
  });
});

describe("the media job's gate", () => {
  it("lets the container write its progress report, and only a small one", async () => {
    const prefix = assetPrefix("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333");
    const written: string[] = [];
    const bucket = { async put(k: string) { written.push(k); } } as unknown as BucketLike;
    const put = (body: string) => handleStorageGate(new Request(`http://s/o/${keys.mediaProgress(prefix)}`, { method: "PUT", body }), bucket, prefix, keys.original(prefix, "mp4"));
    expect((await put('{"percent":40}')).status).toBe(200);
    expect((await put("x".repeat(70_000))).status).toBe(413);
    expect(written).toEqual([keys.mediaProgress(prefix)]);
  });
});
