// The audio features LR-ASD was trained on: python_speech_features.mfcc with its defaults (16 kHz, 25 ms window every
// 10 ms, 26 mel filters, 13 cepstra, 512-point FFT, pre-emphasis 0.97, lifter 22, first cepstrum = log frame energy).
// Checked against that library's output in test/speaker.test.ts.

const RATE = 16_000, WIN = 400, STEP = 160, NFFT = 512, NFILT = 26, NCEP = 13, BINS = NFFT / 2 + 1;
const EPS = 2.220446049250313e-16;

const hz2mel = (hz: number) => 2595 * Math.log10(1 + hz / 700);
const mel2hz = (mel: number) => 700 * (10 ** (mel / 2595) - 1);

const FILTERS: Float64Array[] = (() => {
  const lo = hz2mel(0), hi = hz2mel(RATE / 2);
  const bin = Array.from({ length: NFILT + 2 }, (_, i) => Math.floor(((NFFT + 1) * mel2hz(lo + ((hi - lo) * i) / (NFILT + 1))) / RATE));
  return Array.from({ length: NFILT }, (_, j) => {
    const f = new Float64Array(BINS);
    for (let i = bin[j]!; i < bin[j + 1]!; i++) f[i] = (i - bin[j]!) / (bin[j + 1]! - bin[j]!);
    for (let i = bin[j + 1]!; i < bin[j + 2]!; i++) f[i] = (bin[j + 2]! - i) / (bin[j + 2]! - bin[j + 1]!);
    return f;
  });
})();

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const p = i + k, q = p + len / 2;
        const xr = re[q]! * cr - im[q]! * ci, xi = re[q]! * ci + im[q]! * cr;
        re[q] = re[p]! - xr; im[q] = im[p]! - xi;
        re[p] = re[p]! + xr; im[p] = im[p]! + xi;
        [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
      }
    }
  }
}

/** `count` rows of 13 features starting at row `from` (row n covers samples n*160 .. n*160+400; past the end is silence). */
export function mfcc(samples: Int16Array, from: number, count: number): Float32Array {
  const out = new Float32Array(count * NCEP);
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT), power = new Float64Array(BINS), logs = new Float64Array(NFILT);
  // Pre-emphasis runs over the whole signal before it is cut into windows.
  const at = (i: number): number => (i < 0 || i >= samples.length ? 0 : i === 0 ? samples[0]! : samples[i]! - 0.97 * samples[i - 1]!);
  for (let r = 0; r < count; r++) {
    const start = (from + r) * STEP;
    re.fill(0); im.fill(0);
    for (let i = 0; i < WIN; i++) re[i] = at(start + i);
    fft(re, im);
    let energy = 0;
    for (let i = 0; i < BINS; i++) { power[i] = (re[i]! * re[i]! + im[i]! * im[i]!) / NFFT; energy += power[i]!; }
    for (let j = 0; j < NFILT; j++) {
      const f = FILTERS[j]!;
      let s = 0;
      for (let i = 0; i < BINS; i++) s += power[i]! * f[i]!;
      logs[j] = Math.log(s === 0 ? EPS : s);
    }
    for (let k = 0; k < NCEP; k++) {
      let c = 0;
      for (let j = 0; j < NFILT; j++) c += logs[j]! * Math.cos((Math.PI * k * (2 * j + 1)) / (2 * NFILT));
      c *= Math.sqrt((k === 0 ? 1 : 2) / NFILT) * (1 + 11 * Math.sin((Math.PI * k) / 22));
      out[r * NCEP + k] = c;
    }
    out[r * NCEP] = Math.log(energy === 0 ? EPS : energy);
  }
  return out;
}
