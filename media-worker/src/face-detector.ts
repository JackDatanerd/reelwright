import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { FaceBox } from "@reelwright/core";

/** Finds faces in one picture. Boxes are 1/1000 of the frame; scores 0..1. The model is an outside component, kept behind this. */
export interface FaceDetector {
  readonly name: string;
  init(): Promise<void>;
  /** `rgb` is width*height*3 bytes, row by row. */
  detect(rgb: Uint8Array, width: number, height: number): Promise<FaceBox[]>;
}

interface FaceApiBox { x: number; y: number; width: number; height: number }
interface FaceApiLike {
  tf: {
    setWasmPaths(dir: string): void;
    setBackend(name: string): Promise<boolean>;
    ready(): Promise<void>;
    tensor3d(data: Uint8Array, shape: [number, number, number], dtype: "int32"): { dispose(): void };
  };
  nets: { tinyFaceDetector: { loadFromDisk(dir: string): Promise<void> } };
  TinyFaceDetectorOptions: new (o: { inputSize: number; scoreThreshold: number }) => unknown;
  detectAllFaces(input: unknown, options: unknown): Promise<Array<{ score: number; box: FaceApiBox }>>;
}

const permille = (v: number, of: number) => Math.round((v / of) * 1000);

/**
 * @vladmandic/face-api (MIT) with its small "tiny face detector" model, run on the WASM backend of TensorFlow.js: no native code,
 * no GPU, no network. The model files ship inside the npm package. About 140 ms a frame at input size 416 on one core.
 * Measured on ONE public-domain portrait (not a general claim): it finds a face from about 12% of the picture's height up
 * (16% at input 320, 9% at 512 with lower confidence). A smaller face, a profile or a hidden one gives "no face" for that frame,
 * and the planner holds still.
 */
export class TinyFaceDetector implements FaceDetector {
  readonly name = "face-api-1.7.15-tiny";
  private api: FaceApiLike | null = null;
  private options: unknown = null;

  async init(): Promise<void> {
    const require = createRequire(import.meta.url);
    const faceDir = dirname(require.resolve("@vladmandic/face-api/package.json"));
    const wasmDir = join(dirname(require.resolve("@tensorflow/tfjs-backend-wasm/package.json")), "dist") + "/";
    require("@tensorflow/tfjs");
    require("@tensorflow/tfjs-backend-wasm");
    const api = require("@vladmandic/face-api/dist/face-api.node-wasm.js") as FaceApiLike;
    api.tf.setWasmPaths(wasmDir);
    await api.tf.setBackend("wasm");
    await api.tf.ready();
    await api.nets.tinyFaceDetector.loadFromDisk(join(faceDir, "model"));
    this.options = new api.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.4 });
    this.api = api;
  }

  async detect(rgb: Uint8Array, width: number, height: number): Promise<FaceBox[]> {
    if (!this.api) throw new Error("detector_not_ready");
    const t = this.api.tf.tensor3d(rgb, [height, width, 3], "int32");
    try {
      const found = await this.api.detectAllFaces(t, this.options);
      return found
        .map((d) => {
          const x = Math.max(0, d.box.x); const y = Math.max(0, d.box.y);
          const w = Math.min(width, d.box.x + d.box.width) - x; const h = Math.min(height, d.box.y + d.box.height) - y;
          return { x: permille(x, width), y: permille(y, height), w: Math.max(1, permille(w, width)), h: Math.max(1, permille(h, height)), s: Math.min(1, Math.max(0, d.score)) };
        })
        .filter((b) => b.w >= 1 && b.h >= 1);
    } finally { t.dispose(); }
  }
}
