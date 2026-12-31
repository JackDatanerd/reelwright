import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mfcc } from "./mfcc";

// Which face is talking. LR-ASD (MIT; see models/README.md) watches one face at 25 pictures a second together with the
// sound, and scores every picture: above zero = this face is speaking what is heard. It is an outside component, kept
// behind this interface.

/** Pictures a second the model was trained on; each goes with 4 rows of audio features (one per 10 ms). */
export const MODEL_FPS = 25;
export const CROP = 112;

export interface SpeakerModel {
  readonly name: string;
  init(): Promise<void>;
  /** `faces` is n grey CROP×CROP pictures in a row, the first being picture number `from` of the video. One score each. */
  score(faces: Uint8Array, from: number, audio: Int16Array): Promise<Float32Array>;
}

interface Ort {
  InferenceSession: { create(path: string, o?: object): Promise<{ run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array }>> }> };
  Tensor: new (type: "float32", data: Float32Array, dims: number[]) => unknown;
}

const here = dirname(fileURLToPath(import.meta.url));
const modelPath = (): string => [process.env.MODEL_DIR, join(here, "models"), join(here, "..", "models")]
  .filter((d): d is string => !!d).map((d) => join(d, "lr-asd.onnx")).find((p) => existsSync(p)) ?? join(here, "models", "lr-asd.onnx");

export class LrAsdModel implements SpeakerModel {
  readonly name = "lr-asd";
  private ort: Ort | null = null;
  private session: Awaited<ReturnType<Ort["InferenceSession"]["create"]>> | null = null;

  async init(): Promise<void> {
    this.ort = createRequire(import.meta.url)("onnxruntime-node") as Ort;
    this.session = await this.ort.InferenceSession.create(modelPath(), { logSeverityLevel: 3 });
  }

  async score(faces: Uint8Array, from: number, audio: Int16Array): Promise<Float32Array> {
    if (!this.ort || !this.session) throw new Error("model_not_ready");
    const n = Math.floor(faces.length / (CROP * CROP));
    const video = new Float32Array(n * CROP * CROP);
    video.set(faces.subarray(0, video.length));
    const out = await this.session.run({
      audio: new this.ort.Tensor("float32", mfcc(audio, from * 4, n * 4), [1, n * 4, 13]),
      video: new this.ort.Tensor("float32", video, [1, n, CROP, CROP]),
    });
    return out.score!.data;
  }
}

/**
 * The square the model looks at, around one face, as grey CROP×CROP: 1.4 times the face box, a little below its centre
 * (the training recipe's crop). Outside the picture is mid-grey. `box` is in pixels of the frame.
 */
export function cropFace(rgb: Uint8Array, width: number, height: number, box: { x: number; y: number; w: number; h: number }, out: Uint8Array): void {
  const half = Math.max(box.w, box.h) / 2;
  const side = half * 2.8 / 2;
  const left = box.x + box.w / 2 - side / 2;
  const top = box.y + box.h / 2 + half * 0.4 - side / 2;
  const step = side / CROP;
  const grey = (x: number, y: number): number => {
    if (x < 0 || y < 0 || x >= width || y >= height) return 110;
    const i = (y * width + x) * 3;
    return 0.299 * rgb[i]! + 0.587 * rgb[i + 1]! + 0.114 * rgb[i + 2]!;
  };
  for (let r = 0; r < CROP; r++) {
    const fy = top + (r + 0.5) * step - 0.5, y = Math.floor(fy), v = fy - y;
    for (let c = 0; c < CROP; c++) {
      const fx = left + (c + 0.5) * step - 0.5, x = Math.floor(fx), u = fx - x;
      out[r * CROP + c] = Math.round((grey(x, y) * (1 - u) + grey(x + 1, y) * u) * (1 - v) + (grey(x, y + 1) * (1 - u) + grey(x + 1, y + 1) * u) * v);
    }
  }
}
