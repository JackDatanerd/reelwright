// Session 19 (SPEC 13.6): tempo and beat times from a music track. Pure: it takes mono PCM, so the browser and the
// comparison script (scripts/beats.ts) run exactly the same code.
//
// Onset strength (spectral flux on a log spectrum), tempo from its autocorrelation, beats by dynamic programming
// (Ellis 2007), then each beat is moved onto the sharpest attack next to it. It assumes ONE steady tempo. It has been
// tested on synthetic tracks only; how close it gets on real music is what scripts/beats.ts measures.

/** A detected tempo is often the right pulse counted at half or double speed; the person says which. */
export const TEMPO_CHOICES = ["half", "half_off", "double"] as const;
export type TempoChoice = (typeof TEMPO_CHOICES)[number];

export function scaleBeats(beats: readonly number[], tempo: TempoChoice | undefined): number[] {
  if (tempo === "half" || tempo === "half_off") return beats.filter((_, i) => i % 2 === (tempo === "half" ? 0 : 1));
  if (tempo === "double") return beats.flatMap((b, i) => (i + 1 < beats.length && beats[i + 1]! - b > 1 ? [b, Math.round((b + beats[i + 1]!) / 2)] : [b]));
  return [...beats];
}

export interface BeatGrid {
  /** Beat times, integer ms from the start of the track, ascending. */
  beats: number[];
  /** 60000 / the median interval between the beats. */
  bpm: number;
}

/** Strong single onsets ("hits"), whether or not the track has a steady beat. */
export function detectHits(samples: Float32Array, sampleRate: number): number[] {
  if (!(sampleRate >= 8000) || samples.length < sampleRate / 2) return [];
  const hop = Math.round(sampleRate / FRAMES_PER_SEC);
  const o = normalise(onsetStrength(samples, sampleRate, hop));
  if (!o) return [];
  const reach = BEAT_LIMITS.hitGapFrames;
  const out: number[] = [];
  let last = -Infinity;
  for (let i = 0; i < o.length; i++) {
    if (o[i]! < BEAT_LIMITS.hitStrength || i - last < reach) continue;
    let peak = true;
    for (let k = Math.max(0, i - reach); k <= Math.min(o.length - 1, i + reach); k++) if (o[k]! > o[i]!) { peak = false; break; }
    if (!peak) continue;
    const ms = Math.round((onAttack(samples, sampleRate, i * hop) / sampleRate) * 1000);
    if (out.length === 0 || ms > out[out.length - 1]!) { out.push(ms); last = i; }
  }
  return out;
}

/** Changes when the detector does, so a cached grid from an older detector is not reused. */
export const BEAT_DETECTOR_VERSION = 2;
export const BEAT_LIMITS = {
  minBpm: 60,
  maxBpm: 200,
  /** Share of the onset signal that must repeat at the chosen period, or the track has "no steady beat". */
  minPeriodicity: 0.1,
  minBeats: 8,
  /** A hit is an onset at least this many standard deviations strong, and the strongest within this many frames (10 ms each). */
  hitStrength: 2.5,
  hitGapFrames: 15,
} as const;

const FRAMES_PER_SEC = 100;

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b]! * cr - im[b]! * ci, xi = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - xr; im[b] = im[a]! - xi;
        re[a] = re[a]! + xr; im[a] = im[a]! + xi;
        [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
      }
    }
  }
}

/** Onset strength, one value per frame; frame i is centred on sample i * hop. */
function onsetStrength(x: Float32Array, sampleRate: number, hop: number): Float64Array {
  const size = sampleRate <= 24000 ? 1024 : 2048;
  const window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const frames = Math.floor(x.length / hop) + 1;
  const out = new Float64Array(frames);
  const re = new Float64Array(size), im = new Float64Array(size);
  let prev = new Float64Array(size / 2), cur = new Float64Array(size / 2);
  for (let f = 0; f < frames; f++) {
    const start = f * hop - size / 2;
    for (let i = 0; i < size; i++) { re[i] = (x[start + i] ?? 0) * window[i]!; im[i] = 0; }
    fft(re, im);
    let flux = 0;
    for (let k = 0; k < size / 2; k++) {
      cur[k] = Math.log1p((1000 * Math.hypot(re[k]!, im[k]!)) / size);
      flux += Math.max(0, cur[k]! - prev[k]!);
    }
    out[f] = flux;
    [prev, cur] = [cur, prev];
  }
  return out;
}

/** Minus the local average, floored at 0, in standard deviations. null when there is nothing there at all. */
function normalise(o: Float64Array): Float64Array | null {
  const half = FRAMES_PER_SEC / 2;
  const sums = new Float64Array(o.length + 1);
  for (let i = 0; i < o.length; i++) sums[i + 1] = sums[i]! + o[i]!;
  const out = o.map((v, i) => {
    const a = Math.max(0, i - half), b = Math.min(o.length, i + half + 1);
    return Math.max(0, v - (sums[b]! - sums[a]!) / (b - a));
  });
  const mean = out.reduce((s, v) => s + v, 0) / out.length;
  const sd = Math.sqrt(out.reduce((s, v) => s + (v - mean) ** 2, 0) / out.length);
  return sd > 1e-6 ? out.map((v) => v / sd) : null;
}

/** The beat period in frames (fractional), and how strongly the signal repeats at it. */
function findPeriod(o: Float64Array): { period: number; periodicity: number } {
  // Smoothed, so a period that falls between two frames still lines up with itself.
  const s = o.map((v, i) => 0.25 * (o[i - 1] ?? 0) + 0.5 * v + 0.25 * (o[i + 1] ?? 0));
  const mean = s.reduce((a, v) => a + v, 0) / s.length;
  const c = s.map((v) => v - mean);
  const corr = (lag: number): number => {
    let sum = 0;
    for (let t = lag; t < c.length; t++) sum += c[t]! * c[t - lag]!;
    return sum / Math.max(1, c.length - lag);
  };
  const lo = Math.floor((60 * FRAMES_PER_SEC) / BEAT_LIMITS.maxBpm);
  const hi = Math.ceil((60 * FRAMES_PER_SEC) / BEAT_LIMITS.minBpm);
  let best = lo, bestScore = -Infinity;
  for (let lag = lo; lag <= hi && lag < c.length; lag++) {
    // Prefer tempos near 120 BPM when a track repeats equally well at half or double speed.
    const octaves = Math.log2((60 * FRAMES_PER_SEC) / lag / 120);
    const score = corr(lag) * Math.exp(-0.5 * (octaves / 1) ** 2);
    if (score > bestScore) { best = lag; bestScore = score; }
  }
  // A steady fast track also repeats every two beats. When it repeats nearly as well at twice the speed, take that.
  const half = [Math.floor(best / 2), Math.ceil(best / 2)].filter((l) => l >= lo).sort((a, b) => corr(b) - corr(a))[0];
  if (half !== undefined && corr(half) >= 0.8 * corr(best)) best = half;
  const [a, b, d] = [corr(best - 1), corr(best), corr(best + 1)];
  const curve = a - 2 * b + d;
  const shift = curve < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - d)) / curve)) : 0;
  const zero = corr(0);
  return { period: best + shift, periodicity: zero > 0 ? b / zero : 0 };
}

/** The sequence of frames that best sits on strong onsets while keeping close to one period apart. */
function trackBeats(o: Float64Array, period: number): number[] {
  const tightness = 100;
  const score = new Float64Array(o.length);
  const back = new Int32Array(o.length).fill(-1);
  const near = Math.max(1, Math.round(period / 2)), far = Math.round(period * 2);
  for (let t = 0; t < o.length; t++) {
    let best = 0, from = -1;
    for (let d = near; d <= far && d <= t; d++) {
      const v = score[t - d]! - tightness * Math.log(d / period) ** 2;
      if (v > best) { best = v; from = t - d; }
    }
    score[t] = o[t]! + best;
    back[t] = from;
  }
  let end = o.length - 1;
  for (let t = Math.max(0, o.length - far); t < o.length; t++) if (score[t]! > score[end]!) end = t;
  const out: number[] = [];
  for (let t = end; t >= 0; t = back[t]!) out.push(t);
  return out.reverse();
}

/** Move a beat onto the sharpest rise in level within 50 ms of it, when there is a clear one. */
function onAttack(x: Float32Array, sampleRate: number, at: number): number {
  const win = Math.round(sampleRate * 0.005), step = Math.max(1, Math.round(sampleRate * 0.001)), reach = Math.round(sampleRate * 0.05);
  const energy = (from: number): number => {
    let s = 0;
    for (let i = Math.max(1, from); i < from + win && i < x.length; i++) s += (x[i]! - x[i - 1]!) ** 2; // the difference favours attacks over bass
    return s;
  };
  let best = at, rise = 0, total = 0, n = 0;
  for (let t = at - reach; t <= at + reach; t += step) {
    const r = Math.max(0, energy(t) - energy(t - win));
    total += r; n++;
    if (r > rise) { rise = r; best = t; }
  }
  return rise > (8 * total) / n ? Math.max(0, best) : at;
}

/** null = no steady beat was found (silence, speech, ambient sound, a track that is too short). */
export function detectBeats(samples: Float32Array, sampleRate: number): BeatGrid | null {
  if (!(sampleRate >= 8000) || samples.length < sampleRate * 4) return null;
  const hop = Math.round(sampleRate / FRAMES_PER_SEC);
  const raw = onsetStrength(samples, sampleRate, hop);
  const o = normalise(raw);
  if (!o) return null;
  const { period, periodicity } = findPeriod(o);
  if (periodicity < BEAT_LIMITS.minPeriodicity) return null;
  const frames = trackBeats(o, period);
  // The tracker carries on through silence at both ends; drop beats there that have nothing under them.
  const strength = frames.map((f) => Math.max(...raw.subarray(Math.max(0, f - 5), f + 6)));
  const typical = [...strength].sort((a, b) => a - b)[Math.floor(strength.length / 2)] ?? 0;
  let a = 0, b = frames.length;
  while (a < b && strength[a]! < 0.1 * typical) a++;
  while (b > a && strength[b - 1]! < 0.1 * typical) b--;
  const beats: number[] = [];
  for (const f of frames.slice(a, b)) {
    const ms = Math.round((onAttack(samples, sampleRate, f * hop) / sampleRate) * 1000);
    if (beats.length === 0 || ms > beats[beats.length - 1]!) beats.push(ms);
  }
  if (beats.length < BEAT_LIMITS.minBeats) return null;
  const gaps = beats.slice(1).map((t, i) => t - beats[i]!).sort((x, y) => x - y);
  return { beats, bpm: 60000 / gaps[Math.floor(gaps.length / 2)]! };
}

/** One-to-one match of detected beats to hand labels, closest pairs first. For scripts/beats.ts. */
export function matchBeats(detected: readonly number[], labels: readonly number[], toleranceMs: number): { matched: number; missed: number; extra: number; offsets: number[] } {
  const pairs: Array<{ d: number; l: number; off: number }> = [];
  detected.forEach((x, d) => labels.forEach((y, l) => { if (Math.abs(x - y) <= toleranceMs) pairs.push({ d, l, off: x - y }); }));
  pairs.sort((p, q) => Math.abs(p.off) - Math.abs(q.off));
  const usedD = new Set<number>(), usedL = new Set<number>(), offsets: number[] = [];
  for (const p of pairs) if (!usedD.has(p.d) && !usedL.has(p.l)) { usedD.add(p.d); usedL.add(p.l); offsets.push(p.off); }
  return { matched: offsets.length, missed: labels.length - offsets.length, extra: detected.length - offsets.length, offsets };
}

/** A repeating track's beats are written out this far: the longest video that can be exported. */
export const LOOPED_BEATS_MS = 15 * 60_000;

/**
 * Times in the music file (beats or hits) as times on the timeline, for a track that starts `startMs` in. `loopMs` is
 * the track's length when it repeats, else null.
 */
export function timelineBeats(times: readonly number[], startMs: number, loopMs: number | null): number[] {
  if (loopMs === null || loopMs < 1000) return times.filter((t) => t >= startMs).map((t) => t - startMs);
  const out: number[] = [];
  for (let base = -startMs; base < LOOPED_BEATS_MS; base += loopMs) {
    for (const t of times) {
      const at = Math.round(base + t);
      // Where one pass meets the next, two beats can fall almost together: keep the first.
      if (t < loopMs && at >= 0 && at < LOOPED_BEATS_MS && (!out.length || at - out[out.length - 1]! >= 100)) out.push(at);
    }
  }
  return out;
}
