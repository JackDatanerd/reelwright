/** Invented audio: drum-like bursts at the given times (seconds), over a quiet seeded noise floor. */
export function rand(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function hit(x: Float32Array, sr: number, atSec: number, freq: number, level: number, decaySec: number): void {
  const s = Math.round(atSec * sr);
  for (let i = 0; i < decaySec * 6 * sr && s + i < x.length; i++) x[s + i]! += level * Math.exp(-i / (decaySec * sr)) * Math.sin((2 * Math.PI * freq * i) / sr + 0.7);
}

/** A kick on each beat, a quieter high tick half way between. `beatsSec` are the truth. */
export function drumTrack(bpm: number, seconds: number, sr = 22050, firstSec = 0.25): { samples: Float32Array; beatsSec: number[] } {
  const r = rand(Math.round(bpm * 10));
  const samples = Float32Array.from({ length: Math.round(seconds * sr) }, () => (r() - 0.5) * 0.004);
  const period = 60 / bpm;
  const beatsSec: number[] = [];
  for (let t = firstSec; t < seconds - 0.2; t += period) {
    beatsSec.push(t);
    hit(samples, sr, t, 70, 0.8, 0.04);
    hit(samples, sr, t, 2200, 0.25, 0.008);
    if (t + period / 2 < seconds) hit(samples, sr, t + period / 2, 5200, 0.12, 0.006);
  }
  return { samples, beatsSec };
}
