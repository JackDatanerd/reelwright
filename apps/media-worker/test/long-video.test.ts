import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, copyFileSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseFaceTrack, trackCovers, type FaceBox } from "@reelwright/core";
import { LIMITS, assetPrefix, audioKbps, keys } from "@reelwright/media";
import { analyzeFaces } from "../src/faces";
import type { FaceDetector } from "../src/face-detector";
import { processMedia } from "../src/pipeline";
import { LocalStorage } from "../src/storage";

// A recording of over an hour goes through the same processing as a short one. The picture is tiny so that the test
// stays quick; what is checked is length, the sound the transcriber gets, and searching only parts for faces.

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const prefix = assetPrefix("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333");
const J = "44444444-4444-4444-8444-444444444444";
const MINUTES = 65;

class One implements FaceDetector {
  name = "one";
  async init() {}
  async detect(): Promise<FaceBox[]> { return [{ x: 100, y: 100, w: 100, h: 200, s: 0.9 }]; }
}

describe.skipIf(!hasFfmpeg)("a long recording", () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "long-"));
    mkdirSync(join(root, prefix), { recursive: true });
    const made = join(root, "in.mp4");
    const r = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=black:s=160x90:r=5:d=${MINUTES * 60}`, "-f", "lavfi", "-i", `anoisesrc=r=48000:a=0.2:d=${MINUTES * 60}`, "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-b:a", "64k", made]);
    if (r.status !== 0) throw new Error(r.stderr.toString());
    copyFileSync(made, join(root, prefix, "original.mp4"));
  }, 600_000);
  afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }); });

  it("is processed whole, with sound small enough to transcribe in one piece", async () => {
    const r = await processMedia({ jobId: J, prefix, originalKey: `${prefix}original.mp4` }, new LocalStorage(root, prefix));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Math.abs(r.info.durationMs - MINUTES * 60_000)).toBeLessThan(500);
    const size = statSync(join(root, r.outputs.audioKey!)).size;
    console.log(`audio ${(size / 1e6).toFixed(1)} MB at ${audioKbps(r.info.durationMs)}k`);
    expect(size).toBeLessThan(LIMITS.maxTranscribeAudioBytes);
  }, 600_000);

  it("is searched for faces only in the parts asked for", async () => {
    const ranges: Array<[number, number]> = [[60_100, 70_000], [3_000_000, 3_010_000]];
    const r = await analyzeFaces({ jobId: J, prefix, proxyKey: keys.proxy(prefix), sampleMs: 200, durationMs: MINUTES * 60_000, ranges }, new LocalStorage(root, prefix), { detector: new One(), log: () => {} });
    expect(r.ok).toBe(true);
    const t = parseFaceTrack(JSON.parse(readFileSync(join(root, keys.faces(prefix)), "utf8")));
    if (!t.ok) throw new Error(t.reason);
    expect(trackCovers(t.track, ranges)).toBe(true);
    expect(t.track.frames.length).toBeLessThan(110);
    expect(t.track.frames.every((f) => (f.t >= 60_000 && f.t <= 70_200) || (f.t >= 3_000_000 && f.t <= 3_010_200))).toBe(true);
  }, 600_000);
});
