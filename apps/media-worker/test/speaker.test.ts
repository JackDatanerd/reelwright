import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FaceBox } from "@reelwright/core";
import { faceWatcher, CHUNK_SECONDS } from "../src/face-watch";
import { mfcc } from "../src/mfcc";
import { CROP, LrAsdModel, MODEL_FPS, cropFace, type SpeakerModel } from "../src/speaker";

describe("audio features", () => {
  it("match the library the speaker model was trained with", () => {
    const f = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/mfcc.json"), "utf8")) as { samples: number[]; rows: number[][] };
    const got = mfcc(Int16Array.from(f.samples), 0, 24);
    [0, 1, 7, 20].forEach((row, i) => f.rows[i]!.forEach((v, k) => expect(got[row * 13 + k]!).toBeCloseTo(v, 2)));
  });
});

describe("face crop", () => {
  it("is centred a little below the face, grey outside the picture", () => {
    const rgb = new Uint8Array(100 * 100 * 3).fill(255);
    const out = new Uint8Array(CROP * CROP);
    cropFace(rgb, 100, 100, { x: 40, y: 40, w: 20, h: 20 }, out);
    expect(out.every((v) => v === 255)).toBe(true);
    cropFace(rgb, 100, 100, { x: -10, y: 40, w: 20, h: 20 }, out);
    expect(out[0]).toBe(110);
  });
});

/** Says the face whose picture is bright is talking. */
const brightTalks: SpeakerModel = {
  name: "test",
  async init() {},
  async score(faces) {
    const n = faces.length / (CROP * CROP);
    return Float32Array.from({ length: n }, (_, i) => (faces[i * CROP * CROP + (CROP / 2) * CROP + CROP / 2]! > 128 ? 2 : -2));
  },
};
const W = 640, H = 360;
/** Two squares: the left bright, the right dim. */
const picture = () => {
  const rgb = new Uint8Array(W * H * 3);
  for (let y = 120; y < 240; y++) for (let x = 0; x < W; x++) {
    const v = x >= 100 && x < 220 ? 220 : x >= 420 && x < 540 ? 60 : 0;
    rgb.fill(v, (y * W + x) * 3, (y * W + x) * 3 + 3);
  }
  return rgb;
};
const boxes: FaceBox[] = [{ x: 156, y: 333, w: 187, h: 333, s: 0.9 }, { x: 656, y: 333, w: 187, h: 333, s: 0.9 }];
const detector = { name: "test", async init() {}, async detect(_: Uint8Array, w: number) { return w === W ? boxes : []; } };
const sound = (seconds: number, level: number) => Int16Array.from({ length: 16_000 * seconds }, (_, i) => (i % 2 ? level : -level));

async function watch(model: SpeakerModel | null, audio: Int16Array | null, seconds: number) {
  const w = faceWatcher({ detector, model, audio, width: W, height: H, sampleMs: 200, log: () => {}, judgeUntil: Date.now() + 60_000 });
  const rgb = picture();
  for (let i = 0; i < seconds * (model ? MODEL_FPS : 5); i++) await w.picture(rgb);
  await w.end();
  return w.frames;
}

describe("watching faces", () => {
  it("scores every sample of each face, across the model's stretches", async () => {
    const seconds = CHUNK_SECONDS + 3;
    const frames = await watch(brightTalks, sound(seconds, 3000), seconds);
    expect(frames.length).toBe(seconds * 5);
    frames.forEach((f, i) => {
      expect(f.t).toBe(i * 200);
      expect(f.faces.map((b) => b.v).sort((a, b) => a! - b!)).toEqual([-20, 20]);
      expect(f.faces.find((b) => b.x === 156)!.v).toBe(20);
    });
    expect(boxes[0]!.v).toBeUndefined(); // the detector's own objects are not written on
  });
  it("does not run the model on silence, or without one", async () => {
    for (const frames of [await watch(brightTalks, sound(3, 5), 3), await watch(null, null, 3)]) {
      expect(frames.length).toBe(15);
      expect(frames.flatMap((f) => f.faces).every((b) => b.v === undefined)).toBe(true);
    }
  });
});

describe("the shipped model", () => {
  // Runs wherever onnxruntime-node is installed (it is a dependency), so a broken or missing model file is seen.
  it("loads and gives one score per picture", async () => {
    const m = new LrAsdModel();
    await m.init();
    const scores = await m.score(new Uint8Array(50 * CROP * CROP).fill(90), 0, sound(2, 1000));
    expect(scores).toHaveLength(50);
    expect([...scores].every(Number.isFinite)).toBe(true);
  }, 30_000);
});
