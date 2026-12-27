// Section 12 audit: the voice and music mix keeps peaks above full scale for the loudness step to bring down.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { musicMixArgs } from "@reelwright/media";
import { expect, it } from "vitest";

it("does not flatten a mix that passes full scale", () => {
  const dir = mkdtempSync(join(tmpdir(), "headroom-"));
  const at = (name: string) => join(dir, name);
  const ffmpeg = (args: string[]) => execFileSync("ffmpeg", args, { stdio: "pipe" });
  for (const name of ["voice.wav", "music.wav"]) ffmpeg(["-y", "-f", "lavfi", "-i", "aevalsrc=0.8*sin(2*PI*200*t)|0.8*sin(2*PI*200*t):s=48000:d=1", "-c:a", "pcm_s24le", at(name)]);
  writeFileSync(at("curve.f32"), Buffer.from(new Float32Array(1001).fill(1).buffer));
  ffmpeg(musicMixArgs(at("voice.wav"), at("music.wav"), at("curve.f32"), at("out.wav"), { totalMs: 1000, curveHz: 1000 }));
  ffmpeg(["-y", "-i", at("out.wav"), "-f", "f32le", at("out.f32")]);
  const bytes = readFileSync(at("out.f32"));
  const out = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  expect(out.reduce((peak, v) => Math.max(peak, Math.abs(v)), 0)).toBeGreaterThan(1.5);
});
