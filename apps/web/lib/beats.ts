// Session 19: the beat grid of the music track. It is DERIVED from the file, so it is not saved in the project: it is
// worked out in the browser from the preview copy and remembered in this browser, per file and detector version.
import { BEAT_DETECTOR_VERSION, type BeatGrid } from "@reelwright/core";

const SAMPLE_RATE = 22050;

export type BeatState =
  | { kind: "off" }
  | { kind: "working" }
  | { kind: "ready"; grid: BeatGrid }
  | { kind: "none" }
  | { kind: "error" };

export interface BeatDeps {
  /** A signed URL of the track's preview copy. */
  fetchUrl: (assetId: string) => Promise<string>;
  decode: (url: string) => Promise<Float32Array>;
  detect: (samples: Float32Array, sampleRate: number) => Promise<BeatGrid | null>;
  store: Pick<Storage, "getItem" | "setItem"> | null;
}

export const beatCacheKey = (assetId: string): string => `rw-beats:${BEAT_DETECTOR_VERSION}:${assetId}`;

/** A cached answer is read as untrusted: anything odd is "not cached". */
function cached(store: BeatDeps["store"], assetId: string): BeatState | null {
  try {
    const raw = JSON.parse(store?.getItem(beatCacheKey(assetId)) ?? "null") as { none?: unknown; beats?: unknown; bpm?: unknown } | null;
    if (!raw) return null;
    if (raw.none === true) return { kind: "none" };
    const { beats, bpm } = raw;
    if (!Array.isArray(beats) || beats.length < 2 || typeof bpm !== "number" || !beats.every((b, i) => Number.isInteger(b) && b >= 0 && (i === 0 || b > beats[i - 1]!))) return null;
    return { kind: "ready", grid: { beats: beats as number[], bpm } };
  } catch { return null; }
}

export async function findBeats(assetId: string, deps: BeatDeps): Promise<BeatState> {
  const hit = cached(deps.store, assetId);
  if (hit) return hit;
  try {
    const samples = await deps.decode(await deps.fetchUrl(assetId));
    const grid = await deps.detect(samples, SAMPLE_RATE);
    try { deps.store?.setItem(beatCacheKey(assetId), JSON.stringify(grid ?? { none: true })); } catch { /* full or blocked: it is worked out again next time */ }
    return grid ? { kind: "ready", grid } : { kind: "none" };
  } catch { return { kind: "error" }; }
}

/** Decode to mono at the detector's sample rate. */
export async function decodeMono(url: string): Promise<Float32Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("fetch_failed");
  const audio = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(await res.arrayBuffer());
  const out = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const data = audio.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i]! += data[i]! / audio.numberOfChannels;
  }
  return out;
}

export function detectInWorker(samples: Float32Array, sampleRate: number): Promise<BeatGrid | null> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./beats.worker.ts", import.meta.url));
    const done = (run: () => void) => { worker.terminate(); run(); };
    worker.onmessage = (e: MessageEvent<BeatGrid | null>) => done(() => resolve(e.data));
    worker.onerror = () => done(() => reject(new Error("worker_failed")));
    worker.postMessage({ samples, sampleRate }, [samples.buffer]);
  });
}

export const BEAT_TEXT = {
  working: "Finding the beats…",
  none: "No steady beat was found in this track, so there is nothing to sync to.",
  error: "The beats could not be worked out from this track.",
} as const;
