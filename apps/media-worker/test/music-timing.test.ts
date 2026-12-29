// The music's start point and repeat, run through real FFmpeg.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { musicMixArgs } from "@reelwright/media";
import { expect, it } from "vitest";

it("starts part-way into the track, and repeats it when asked", () => {
  const dir = mkdtempSync(join(tmpdir(), "music-timing-"));
  const at = (name: string) => join(dir, name);
  const ffmpeg = (args: string[]) => execFileSync("ffmpeg", args, { stdio: "pipe" });
  ffmpeg(["-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "1", "-c:a", "pcm_s24le", at("voice.wav")]);
  // Two seconds of track: quiet in the first, loud in the second.
  ffmpeg(["-y", "-f", "lavfi", "-i", "aevalsrc=if(lt(t\\,1)\\,0.1\\,0.6)*sin(2*PI*200*t):s=48000:d=2", "-c:a", "pcm_s16le", at("music.wav")]);
  writeFileSync(at("curve.f32"), Buffer.from(new Float32Array(5001).fill(1).buffer));
  const levels = (o: { startMs?: number; loop?: boolean }) => {
    ffmpeg(["-y", ...musicMixArgs(at("voice.wav"), at("music.wav"), at("curve.f32"), at("out.wav"), { totalMs: 5000, curveHz: 1000, ...o }).filter((a) => a !== "-y")]);
    ffmpeg(["-y", "-i", at("out.wav"), "-ac", "1", "-f", "f32le", at("out.f32")]);
    const bytes = readFileSync(at("out.f32"));
    const out = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
    expect(out.length).toBe(5 * 48000);
    return [0, 1, 2, 3, 4].map((s) => Math.round(10 * out.subarray(s * 48000 + 4800, (s + 1) * 48000 - 4800).reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
  };
  const [quiet, loud] = levels({}) as [number, number];
  expect(loud).toBeGreaterThan(quiet * 3);
  expect(levels({})).toEqual([quiet, loud, 0, 0, 0]);
  expect(levels({ startMs: 1000 })).toEqual([loud, 0, 0, 0, 0]);
  expect(levels({ loop: true })).toEqual([quiet, loud, quiet, loud, quiet]);
  expect(levels({ startMs: 1000, loop: true })).toEqual([loud, quiet, loud, quiet, loud]);
}, 60_000);
