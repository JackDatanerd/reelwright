import { FACE_TRACK_LIMITS, faceLinker, type FaceBox, type FaceFrame } from "@reelwright/core";
import type { FaceDetector } from "./face-detector";
import { CROP, MODEL_FPS, cropFace, type SpeakerModel } from "./speaker";

// Watches the pictures of one video as they arrive: finds the faces every `sampleMs`, and, when a speaker model is given,
// cuts out each face 25 times a second and asks the model which of them is talking. Only a few pictures are ever held.

/** Seconds of video the model judges at once: long enough for it to hear a sentence, short enough to hold in memory. */
export const CHUNK_SECONDS = 10;
/** A face seen for fewer pictures than this in a stretch is not judged. */
const MIN_JUDGED = 12;
/** Every so many samples the picture is also searched in four larger-than-life pieces, for faces too small to see whole. */
export const TILE_EVERY = 10;
const TILE = 0.6;

export interface WatchOptions {
  detector: FaceDetector;
  model: SpeakerModel | null;
  audio: Int16Array | null;
  width: number;
  height: number;
  sampleMs: number;
  log: (m: string) => void;
  /** After this time (ms since the epoch) faces are still found but no longer judged. */
  judgeUntil: number;
}

const inside = (a: FaceBox, b: FaceBox) => {
  const x = a.x + a.w / 2, y = a.y + a.h / 2;
  return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
};
const sameFace = (a: FaceBox, b: FaceBox) => inside(a, b) || inside(b, a);

/** Faces the four tiles see, in whole-picture thousandths. */
async function tileFaces(o: WatchOptions, rgb: Uint8Array): Promise<FaceBox[]> {
  const tw = 2 * Math.round((o.width * TILE) / 2), th = 2 * Math.round((o.height * TILE) / 2);
  const tile = new Uint8Array(tw * th * 3);
  const out: FaceBox[] = [];
  for (const top of [0, o.height - th]) for (const left of [0, o.width - tw]) {
    for (let r = 0; r < th; r++) tile.set(rgb.subarray(((top + r) * o.width + left) * 3, ((top + r) * o.width + left + tw) * 3), r * tw * 3);
    for (const b of await o.detector.detect(tile, tw, th)) {
      // A face cut by the tile's edge is left to the tile that has it whole.
      if ((left > 0 && b.x <= 5) || (left === 0 && b.x + b.w >= 995) || (top > 0 && b.y <= 5) || (top === 0 && b.y + b.h >= 995)) continue;
      const whole = {
        x: Math.round((b.x * tw) / o.width + (left / o.width) * 1000), y: Math.round((b.y * th) / o.height + (top / o.height) * 1000),
        w: Math.max(1, Math.round((b.w * tw) / o.width)), h: Math.max(1, Math.round((b.h * th) / o.height)), s: b.s,
      };
      if (!out.some((x) => sameFace(x, whole))) out.push(whole);
    }
  }
  return out;
}

interface Judged { id: number; box: FaceBox }

export function faceWatcher(o: WatchOptions) {
  const frames: FaceFrame[] = [];
  const link = faceLinker();
  let picture = 0;
  /** Faces only the tiles saw: a meeting tile stays put, so they are kept until the next search of the tiles. */
  let small: FaceBox[] = [];
  let last: Judged[] = [];
  let lastAt = 0;
  /** Pictures since the last sample, waiting for the next one so that the face boxes between the two are known. */
  let held: Array<{ n: number; rgb: Uint8Array }> = [];
  // The stretch being collected for the model.
  let stretch = { from: 0, crops: new Map<number, Array<{ n: number; face: Uint8Array }>>(), samples: [] as Array<{ frame: number; faces: Judged[] }>, crowded: false };

  const judging = () => o.model !== null && o.audio !== null && Date.now() < o.judgeUntil;

  const cut = (n: number, rgb: Uint8Array, id: number, box: FaceBox) => {
    const face = new Uint8Array(CROP * CROP);
    cropFace(rgb, o.width, o.height, { x: (box.x * o.width) / 1000, y: (box.y * o.height) / 1000, w: (box.w * o.width) / 1000, h: (box.h * o.height) / 1000 }, face);
    let list = stretch.crops.get(id);
    if (!list) stretch.crops.set(id, (list = []));
    list.push({ n, face });
  };

  /** Cut the faces out of the pictures between the last sample and this one, each box moving evenly from one to the other. */
  const between = (until: number, now: readonly Judged[]) => {
    for (const p of held) {
      const u = until === lastAt ? 0 : (p.n - lastAt) / (until - lastAt);
      for (const a of last) {
        const b = now.find((x) => x.id === a.id)?.box ?? a.box;
        cut(p.n, p.rgb, a.id, { ...a.box, x: a.box.x + (b.x - a.box.x) * u, y: a.box.y + (b.y - a.box.y) * u, w: a.box.w + (b.w - a.box.w) * u, h: a.box.h + (b.h - a.box.h) * u });
      }
    }
    held = [];
  };

  /** Sound quieter than this over a stretch has no speech to match a face to. */
  const silent = (from: number, to: number): boolean => {
    const a = Math.floor((from * 16_000) / MODEL_FPS), b = Math.min(o.audio!.length, Math.floor((to * 16_000) / MODEL_FPS));
    let sum = 0;
    for (let i = a; i < b; i++) sum += o.audio![i]! * o.audio![i]!;
    return b <= a || Math.sqrt(sum / (b - a)) < 60;
  };

  const judge = async (to: number) => {
    const s = stretch;
    stretch = { from: to, crops: new Map(), samples: [], crowded: false };
    // With one face at a time there is nobody to choose between, and the time is better saved.
    if (!judging() || !s.crowded || silent(s.from, to)) return;
    for (const [id, list] of s.crops) {
      // Unbroken runs of this face.
      for (let a = 0; a < list.length;) {
        let b = a + 1;
        while (b < list.length && list[b]!.n === list[b - 1]!.n + 1) b++;
        if (b - a >= MIN_JUDGED) {
          const n = b - a, faces = new Uint8Array(n * CROP * CROP);
          for (let i = 0; i < n; i++) faces.set(list[a + i]!.face, i * CROP * CROP);
          const from = list[a]!.n;
          const scores = await o.model!.score(faces, from, o.audio!);
          const reach = Math.max(2, Math.round((o.sampleMs * MODEL_FPS) / 2000));
          for (const sample of s.samples) {
            if (sample.frame < from - 1 || sample.frame > from + n) continue;
            const face = sample.faces.find((f) => f.id === id);
            if (!face) continue;
            let sum = 0, count = 0;
            for (let i = Math.max(0, sample.frame - from - reach); i <= Math.min(n - 1, sample.frame - from + reach); i++) { sum += scores[i]!; count++; }
            if (count) face.box.v = Math.max(-100, Math.min(100, Math.round((sum / count) * 10)));
          }
        }
        a = b;
      }
    }
  };

  /** The picture number (at 25 a second) of sample `i`. */
  const pictureOf = (i: number) => Math.round((i * o.sampleMs * MODEL_FPS) / 1000);

  return {
    frames,
    /** The next picture: every 40 ms with a model, else every `sampleMs`. */
    async picture(rgb: Uint8Array): Promise<void> {
      const n = o.model ? picture : pictureOf(picture);
      picture++;
      if (frames.length >= FACE_TRACK_LIMITS.maxFrames) return;
      if (o.model && n < pictureOf(frames.length)) {
        if (judging()) held.push({ n, rgb: Uint8Array.from(rgb) });
        return;
      }
      const found = await o.detector.detect(rgb, o.width, o.height);
      if (o.model && frames.length % TILE_EVERY === 0) small = (await tileFaces(o, rgb)).filter((b) => !found.some((f) => sameFace(f, b)));
      const faces = [...found, ...small.filter((b) => !found.some((f) => sameFace(f, b)))]
        .sort((a, b) => b.w * b.h - a.w * a.h).slice(0, FACE_TRACK_LIMITS.maxFacesPerFrame).map((b) => ({ ...b }));
      const t = frames.length * o.sampleMs;
      frames.push({ t, faces });
      if (!o.model) return;
      const now: Judged[] = link(t, faces).map((id, i) => ({ id, box: faces[i]! }));
      if (judging()) {
        between(n, now);
        for (const f of now) cut(n, rgb, f.id, f.box);
        stretch.samples.push({ frame: n, faces: now });
        if (now.length > 1) stretch.crowded = true;
      } else held = [];
      last = now; lastAt = n;
      if (n - stretch.from >= CHUNK_SECONDS * MODEL_FPS) await judge(n + 1);
    },
    async end(): Promise<void> {
      if (!o.model) return;
      between(lastAt + held.length + 1, last);
      await judge(picture);
    },
  };
}
