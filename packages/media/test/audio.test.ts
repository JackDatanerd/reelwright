import { describe, expect, it } from "vitest";
import { AUDIO_LIMITS, LIMITS, checkUploadRequest, ffprobeArgs, kindOfExt, musicMixArgs, musicPreviewArgs, parseAudioProbe, parseProbe } from "../src";

const probe = (o: { format?: string; streams?: unknown[]; duration?: string } = {}) => ({
  streams: o.streams ?? [{ codec_type: "audio", codec_name: "mp3", duration: "10.0" }],
  format: { duration: o.duration ?? "10.0", format_name: o.format ?? "mp3" },
});

describe("music upload checks (Session 13)", () => {
  it("accepts mp3, m4a, wav and ogg and says they are audio; video stays video", () => {
    expect(checkUploadRequest("song.MP3", "audio/mpeg", 10)).toMatchObject({ ok: true, ext: "mp3", kind: "audio" });
    expect(checkUploadRequest("song.m4a", "audio/mp4", 10)).toMatchObject({ ok: true, kind: "audio" });
    expect(checkUploadRequest("song.m4a", "audio/x-m4a", 10)).toMatchObject({ ok: true, kind: "audio" });
    expect(checkUploadRequest("song.wav", "audio/wav", 10)).toMatchObject({ ok: true, kind: "audio" });
    expect(checkUploadRequest("song.ogg", "audio/ogg", 10)).toMatchObject({ ok: true, kind: "audio" });
    expect(checkUploadRequest("clip.mp4", "video/mp4", 10)).toMatchObject({ ok: true, kind: "video" });
    expect(kindOfExt("mp3")).toBe("audio");
    expect(kindOfExt("mov")).toBe("video");
    expect(kindOfExt("exe")).toBeNull();
  });
  it("the kind comes from the extension: a video type on an audio name, or the reverse, is refused", () => {
    expect(checkUploadRequest("song.mp3", "video/mp4", 10)).toEqual({ ok: false, reason: "unsupported_content_type" });
    expect(checkUploadRequest("clip.mp4", "audio/mpeg", 10)).toEqual({ ok: false, reason: "unsupported_content_type" });
    expect(checkUploadRequest("song.mp3", "text/html", 10)).toEqual({ ok: false, reason: "unsupported_content_type" });
    expect(checkUploadRequest("song.flac", "audio/flac", 10)).toEqual({ ok: false, reason: "unsupported_extension" });
  });
  it("music files are limited to 50 MB, videos keep their own limit", () => {
    expect(checkUploadRequest("s.mp3", "audio/mpeg", AUDIO_LIMITS.maxUploadBytes)).toMatchObject({ ok: true });
    expect(checkUploadRequest("s.mp3", "audio/mpeg", AUDIO_LIMITS.maxUploadBytes + 1)).toEqual({ ok: false, reason: "too_large" });
    expect(checkUploadRequest("s.mp3", "audio/mpeg", 0)).toEqual({ ok: false, reason: "bad_size" });
    expect(checkUploadRequest("v.mp4", "video/mp4", AUDIO_LIMITS.maxUploadBytes + 1)).toMatchObject({ ok: true });
    expect(checkUploadRequest("v.mp4", "video/mp4", LIMITS.maxUploadBytes + 1)).toEqual({ ok: false, reason: "too_large" });
  });
});

describe("parseAudioProbe", () => {
  it("accepts the four containers", () => {
    for (const format of ["mp3", "mov,mp4,m4a,3gp,3g2,mj2", "wav", "ogg"]) expect(parseAudioProbe(probe({ format }))).toMatchObject({ ok: true, info: { durationMs: 10000, hasAudio: true } });
  });
  it("accepts a cover picture, refuses a moving picture, a missing audio stream, other containers and long files", () => {
    const cover = { codec_type: "video", codec_name: "mjpeg", disposition: { attached_pic: 1 } };
    const audio = { codec_type: "audio", codec_name: "aac" };
    expect(parseAudioProbe(probe({ streams: [audio, cover] })).ok).toBe(true);
    expect(parseAudioProbe(probe({ streams: [audio, { codec_type: "video", codec_name: "h264", width: 10, height: 10 }] }))).toEqual({ ok: false, error: "not_audio" });
    expect(parseAudioProbe(probe({ streams: [cover] }))).toEqual({ ok: false, error: "no_audio_stream" });
    expect(parseAudioProbe(probe({ format: "hls" }))).toEqual({ ok: false, error: "not_audio" });
    expect(parseAudioProbe(probe({ format: "matroska,webm" }))).toEqual({ ok: false, error: "not_audio" });
    expect(parseAudioProbe(probe({ format: "wav", duration: String(AUDIO_LIMITS.maxDurationSec + 1) }))).toEqual({ ok: false, error: "too_long" });
    // An mp3's claimed length can be a guess, and none may be claimed: the worker measures the sound.
    expect(parseAudioProbe(probe({ duration: String(AUDIO_LIMITS.maxDurationSec + 1) }))).toMatchObject({ ok: true });
    expect(parseAudioProbe(probe({ duration: "N/A" }))).toMatchObject({ ok: true, info: { durationMs: 0 } });
    expect(parseAudioProbe(probe({ duration: "0" }))).toMatchObject({ ok: true, info: { durationMs: 0 } });
    expect(parseAudioProbe(null)).toEqual({ ok: false, error: "probe_failed" });
    expect(parseAudioProbe({})).toEqual({ ok: false, error: "probe_failed" });
  });
  it("a music file is not a video and a video is not music", () => {
    expect(parseProbe(probe())).toEqual({ ok: false, error: "not_video" });
    const v = { streams: [{ codec_type: "video", width: 10, height: 10, avg_frame_rate: "30/1" }, { codec_type: "audio" }], format: { duration: "5", format_name: "mov,mp4,m4a,3gp,3g2,mj2" } };
    expect(parseAudioProbe(v)).toEqual({ ok: false, error: "not_audio" });
  });
});

describe("music FFmpeg arguments", () => {
  it("only read files, never the network", () => {
    for (const args of [musicPreviewArgs("/w/in", "/w/a.m4a"), musicMixArgs("/w/v.wav", "/w/m", "/w/c.f32", "/w/o.wav", { totalMs: 5000, curveHz: 1000 }), ffprobeArgs("/w/in")]) {
      const w = args.reduce<number[]>((acc, a, i) => (a === "-protocol_whitelist" ? [...acc, i] : acc), []);
      expect(w.length).toBeGreaterThan(0);
      for (const i of w) expect(args[i + 1]).toBe("file");
      // every -i is preceded by a whitelist
      args.forEach((a, i) => { if (a === "-i") expect(args.slice(0, i)).toContain("-protocol_whitelist"); });
    }
  });
  it("the mix has the exact length, does not rescale the voice, and multiplies by the curve", () => {
    const a = musicMixArgs("/w/v.wav", "/w/m", "/w/c.f32", "/w/o.wav", { totalMs: 5000, curveHz: 1000 }).join(" ");
    expect(a).toContain("amix=inputs=2:duration=first:normalize=0");
    expect(a).toContain("amultiply");
    expect(a).toContain("pan=stereo|c0=c0|c1=c0");
    expect(a).toContain("atrim=end_sample=240000");
    expect(a).toContain("-f f32le -ar 1000 -ac 1");
  });
});
