// Session 19: beat detection off the main thread (a ten-minute track takes a few seconds).
import { detectBeats, detectHits } from "@reelwright/core";

const ctx = self as unknown as { onmessage: ((e: { data: { samples: Float32Array; sampleRate: number } }) => void) | null; postMessage(m: unknown): void };
ctx.onmessage = (e) => ctx.postMessage({ grid: detectBeats(e.data.samples, e.data.sampleRate), hits: detectHits(e.data.samples, e.data.sampleRate) });
