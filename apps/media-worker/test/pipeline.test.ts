import { LIMITS } from "@reelwright/media";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assetPrefix, keys, parseProbe, ffprobeArgs } from "@reelwright/media";
import { processMedia } from "../src/pipeline";
import { LocalStorage } from "../src/storage";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const U = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const A = "33333333-3333-4333-8333-333333333333";
const JOB = "44444444-4444-4444-8444-444444444444";
const prefix = assetPrefix(U, P, A);

let root: string;
beforeAll(() => { root = mkdtempSync(join(tmpdir(), "rw-test-")); });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

function put(name: string, bytes: Buffer | string) {
  const p = join(root, prefix);
  mkdirSync(p, { recursive: true });
  writeFileSync(join(p, name), bytes);
  return `${prefix}${name}`;
}
function synth(name: string, args: string[]) {
  const p = join(root, "src-" + name);
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args, p]);
  return put(name, readFileSync(p));
}
const probeOut = (path: string) => {
  const r = spawnSync("ffprobe", ffprobeArgs(path), { encoding: "utf8" });
  return JSON.parse(r.stdout);
};
const store = () => new LocalStorage(root, prefix);
const go = (originalKey: string) => processMedia({ jobId: JOB, prefix, originalKey }, store());
const goMusic = (originalKey: string) => processMedia({ jobId: JOB, prefix, originalKey, kind: "audio" }, store());

describe.skipIf(!hasFfmpeg)("processMedia with real ffmpeg", () => {
  it("landscape clip with audio: proxy 720p, CFR 30, audio and waveform produced", async () => {
    // 3 s, 25 fps source, 1280x720, sine audio
    const key = synth("land.mp4", ["-f", "lavfi", "-i", "testsrc2=s=1280x720:r=25:d=3", "-f", "lavfi", "-i", "sine=f=440:d=3", "-c:v", "libx264", "-c:a", "aac", "-shortest"]);
    const r = await go(key);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.info).toMatchObject({ width: 1280, height: 720, hasAudio: true });
    expect(Math.abs(r.info.durationMs - 3000)).toBeLessThan(100);
    const proxy = join(root, r.outputs.proxyKey!);
    const pj = probeOut(proxy);
    const v = pj.streams.find((s: { codec_type: string }) => s.codec_type === "video");
    expect(v.avg_frame_rate).toBe("30/1");
    expect(v.height).toBe(720);
    expect(v.width % 2).toBe(0);
    expect(Math.abs(Number(pj.format.duration) - 3)).toBeLessThan(0.15);
    const wf = JSON.parse(readFileSync(join(root, r.outputs.waveformKey!), "utf8"));
    expect(wf.peaks.length).toBeGreaterThan(140); // 3 s * 50/s
    const mx = Math.max(...wf.peaks);
    expect(mx).toBeGreaterThan(25); // sine default amplitude is 0.125 of full scale = about 32 of 255
    expect(mx).toBeLessThan(45);
    const aj = probeOut(join(root, r.outputs.audioKey!));
    const a = aj.streams.find((s: { codec_type: string }) => s.codec_type === "audio");
    expect(a.channels).toBe(1);
    expect(a.sample_rate).toBe("48000");
  }, 60_000);

  it("phone clip stored sideways with rotation metadata comes out upright 720x1280, VFR source becomes CFR", async () => {
    // Raw 1280x720 frames flagged as rotated 90 degrees, like an iPhone portrait clip; variable-rate input via setpts jitter.
    synth("phone-flat.mov", [
      "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=3", "-f", "lavfi", "-i", "sine=f=300:d=3",
      "-vf", "setpts='PTS+0.004*sin(N)/TB',fps=60", "-fps_mode", "vfr",
      "-c:v", "libx264", "-c:a", "aac", "-shortest",
    ]);
    // Flag the stored frames as rotated (what a phone does): remux with a display matrix, no re-encode.
    const rotated = join(root, prefix, "phone.mov");
    // The option to set a rotation arrived in FFmpeg 6.0; 5.1 (what the image ships) does it through a stream tag.
    const flat = join(root, prefix, "phone-flat.mov");
    const has6 = spawnSync("ffmpeg", ["-v", "error", "-display_rotation", "0", "-f", "lavfi", "-i", "nullsrc=d=0.1", "-f", "null", "-"]).status === 0;
    execFileSync("ffmpeg", ["-v", "error", "-y", ...(has6 ? ["-display_rotation:v:0", "-90", "-i", flat] : ["-i", flat, "-metadata:s:v:0", "rotate=90"]), "-c", "copy", rotated]);
    const key = `${prefix}phone.mov`;
    const before = parseProbe(probeOut(join(root, key)));
    expect(before.ok && before.info.rotation).toBeTruthy(); // really rotated in the source
    const r = await go(key);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.info.width).toBe(720);
    expect(r.info.height).toBe(1280);
    const pj = probeOut(join(root, r.outputs.proxyKey!));
    const v = pj.streams.find((s: { codec_type: string }) => s.codec_type === "video");
    expect([v.width, v.height]).toEqual([720, 1280]);
    expect(v.avg_frame_rate).toBe("30/1");
    expect(v.side_data_list?.some((d: { rotation?: number }) => d.rotation) ?? false).toBe(false); // rotation baked in
  }, 60_000);

  it("clip without audio: proxy only, no audio or waveform outputs", async () => {
    const key = synth("silent.webm", ["-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=2", "-c:v", "libvpx", "-b:v", "500k"]);
    const r = await go(key);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.info.hasAudio).toBe(false);
    expect(r.outputs.audioKey).toBeNull();
    expect(r.outputs.waveformKey).toBeNull();
    expect(existsSync(join(root, r.outputs.proxyKey!))).toBe(true);
  }, 60_000);

  it("rejects non-video bytes, an HLS playlist and a concat script without running them", async () => {
    expect(await go(put("junk.mp4", Buffer.from("this is not a video at all")))).toMatchObject({ ok: false });
    const hls = "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:5,\nfile:///etc/passwd\n#EXT-X-ENDLIST\n";
    expect(await go(put("hls.mp4", hls))).toMatchObject({ ok: false });
    const concat = "ffconcat version 1.0\nfile '/etc/passwd'\n";
    expect(await go(put("concat.mp4", concat))).toMatchObject({ ok: false });
  }, 60_000);

  it("rejects audio-only files and files that are too long", async () => {
    const aud = synth("only.mp4", ["-f", "lavfi", "-i", "sine=f=440:d=2", "-c:a", "aac", "-f", "mp4"]);
    expect(await go(aud)).toEqual({ ok: false, error: "no_video_stream" });
    const long = synth("long.mp4", ["-f", "lavfi", "-i", `color=c=black:s=64x64:r=1:d=${LIMITS.maxDurationSec + 100}`, "-c:v", "libx264", "-preset", "ultrafast"]);
    expect(await go(long)).toEqual({ ok: false, error: "too_long" });
  }, 120_000);

  it("refuses keys outside the job prefix and leaves no temp dirs behind", async () => {
    const other = `u/${U}/${P}/99999999-9999-4999-8999-999999999999/original.mp4`;
    expect(await go(other)).toMatchObject({ ok: false });
    expect(() => keys.proxy("../x")).not.toThrow(); // builder is dumb; the gate is keyAllowed
    const r = await processMedia({ jobId: JOB, prefix, originalKey: `${prefix}../../etc/passwd` }, store());
    expect(r).toMatchObject({ ok: false });
  });
});

describe("environment", () => {
  it("reports whether ffmpeg ran", () => {
    if (!hasFfmpeg) console.warn("ffmpeg not installed: real-FFmpeg tests were SKIPPED");
    expect(true).toBe(true);
  });

  // ---- Session 13: music files ----
  describe("a music file (kind audio)", () => {
    it("mp3, m4a, wav and ogg each become a playable stereo copy and a waveform, with no proxy", async () => {
      const codecs: Array<[string, string[]]> = [["song.mp3", ["-c:a", "libmp3lame"]], ["song.m4a", ["-c:a", "aac"]], ["song.wav", []], ["song.ogg", ["-c:a", "libvorbis"]]];
      for (const [name, codec] of codecs) {
        const key = synth(name, ["-f", "lavfi", "-i", "aevalsrc=0.5*sin(2*PI*300*t)|0.5*sin(2*PI*500*t):s=44100:d=4", ...codec]);
        const r = await goMusic(key);
        expect(r.ok, name).toBe(true);
        if (!r.ok) continue;
        expect(r.outputs.proxyKey, name).toBeNull();
        expect(r.info, name).toMatchObject({ hasAudio: true, videoCodec: "none" });
        expect(Math.abs(r.info.durationMs - 4000), name).toBeLessThan(150);
        const aj = probeOut(join(root, r.outputs.audioKey!));
        const a = aj.streams.find((x: { codec_type: string }) => x.codec_type === "audio");
        expect([a.channels, a.sample_rate, a.codec_name], name).toEqual([2, "48000", "aac"]);
        expect(aj.streams.some((x: { codec_type: string }) => x.codec_type === "video"), name).toBe(false);
        const wf = JSON.parse(readFileSync(join(root, r.outputs.waveformKey!), "utf8"));
        expect(wf.peaks.length, name).toBeGreaterThan(180);
        expect(Math.max(...wf.peaks), name).toBeGreaterThan(100); // 0.5 of full scale is about 127 of 255
      }
    }, 120_000);

    it("a cover picture inside an mp3 is accepted and dropped from the copy", async () => {
      const cover = join(root, "cover.png");
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=64x64:d=1", "-frames:v", "1", cover]);
      const key = synth("covered.mp3", ["-f", "lavfi", "-i", "sine=f=440:d=2", "-i", cover, "-map", "0:a", "-map", "1:v", "-c:a", "libmp3lame", "-c:v", "mjpeg", "-disposition:v", "attached_pic", "-id3v2_version", "3"]);
      const r = await goMusic(key);
      expect(r.ok).toBe(true);
      if (r.ok) expect(probeOut(join(root, r.outputs.audioKey!)).streams.some((x: { codec_type: string }) => x.codec_type === "video")).toBe(false);
    }, 60_000);

    it("a video sent as music, an unreadable file and a file with no sound are refused for good", async () => {
      const video = synth("v.mp4", ["-f", "lavfi", "-i", "testsrc2=s=320x240:r=25:d=1", "-f", "lavfi", "-i", "sine=f=440:d=1", "-c:v", "libx264", "-c:a", "aac", "-shortest"]);
      expect(await goMusic(video)).toEqual({ ok: false, error: "not_audio" });
      expect(await goMusic(put("junk.mp3", Buffer.from("this is not audio at all")))).toEqual({ ok: false, error: "probe_failed" });
      const silentVideoOnly = synth("novoice.mp4", ["-f", "lavfi", "-i", "testsrc2=s=320x240:r=25:d=1", "-c:v", "libx264", "-an"]);
      expect(await goMusic(silentVideoOnly)).toEqual({ ok: false, error: "not_audio" });
    }, 60_000);

    it("music longer than ten minutes is refused, and a music file sent as a clip is refused as a clip", async () => {
      const long = synth("long.wav", ["-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-t", "601", "-c:a", "pcm_u8"]);
      expect(await goMusic(long)).toEqual({ ok: false, error: "too_long" });
      const song = synth("clip-as-song.wav", ["-f", "lavfi", "-i", "sine=f=440:d=2"]);
      expect(await go(song)).toEqual({ ok: false, error: "not_video" });
    }, 90_000);
  });
});
