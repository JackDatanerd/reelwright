// Session 22: change how fast sound plays without changing its pitch (WSOLA), following any time map.
//
// FFmpeg's own tempo filters could not be used: measured on FFmpeg 6.1, `atempo` ends up to 59 ms short at a constant speed
// and `rubberband` driven through a ramp drifts by up to 79 ms. Here every output window is placed straight from the time
// map, so nothing can add up: the length is exact and a sound is never more than the search range from where it belongs.

const WINDOW = 1440; // 30 ms at 48 kHz
const HOP = WINDOW / 2;
const SEARCH = 480; // +/- 10 ms: more than one period of the lowest voice

export interface StretchSource {
  /** Interleaved samples of `count` frames from frame `from`; frames outside the sound are zeros. */
  read(from: number, count: number): Float32Array;
}

/**
 * `frames` output frames. `sourceAt(n)` = the source frame that output frame `n` should sound like (rising). Yields the
 * output in order, in interleaved pieces of at most 15 ms, so a long sound can be written (and paused) as it goes.
 */
export function* stretch(src: StretchSource, channels: number, frames: number, sourceAt: (n: number) => number): Generator<Float32Array, void, void> {
  // Periodic Hann: two of them half a window apart add up to exactly 1.
  const hann = Float32Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW));
  const mono = (from: number, count: number): Float32Array => {
    const x = src.read(from, count);
    const m = new Float32Array(count);
    for (let i = 0; i < count; i++) for (let c = 0; c < channels; c++) m[i] = m[i]! + x[i * channels + c]!;
    return m;
  };
  const tail = new Float32Array(HOP * channels);
  let previous: number | null = null;
  // The first window starts half a window early, so the first output frame already has two windows over it.
  for (let at = -HOP; at < frames; at += HOP) {
    const ideal = Math.round(sourceAt(at + HOP)) - HOP;
    let from = ideal;
    // What would follow the previous window without a break; the new window is the one near `ideal` most like it.
    if (previous !== null && previous + HOP !== ideal) {
      const want = mono(previous + HOP, WINDOW);
      const near = mono(ideal - SEARCH, WINDOW + 2 * SEARCH);
      const score = (d: number, step: number): number => {
        let dot = 0;
        let power = 1e-9;
        for (let i = 0; i < WINDOW; i += step) {
          const v = near[d + SEARCH + i]!;
          dot += v * want[i]!;
          power += v * v;
        }
        return dot / Math.sqrt(power);
      };
      let best = 0;
      let bestScore = score(0, 4);
      for (let d = -SEARCH; d <= SEARCH; d += 4) {
        const s = score(d, 4);
        if (s > bestScore) { best = d; bestScore = s; }
      }
      const coarse = best;
      bestScore = score(coarse, 1);
      for (let d = Math.max(-SEARCH, coarse - 3); d <= Math.min(SEARCH, coarse + 3); d++) {
        const s = score(d, 1);
        if (s > bestScore) { best = d; bestScore = s; }
      }
      from = ideal + best;
    } else if (previous !== null) from = previous + HOP;
    const x = src.read(from, WINDOW);
    const piece = new Float32Array(HOP * channels);
    for (let i = 0; i < HOP; i++) {
      for (let c = 0; c < channels; c++) {
        piece[i * channels + c] = tail[i * channels + c]! + x[i * channels + c]! * hann[i]!;
        tail[i * channels + c] = x[(i + HOP) * channels + c]! * hann[i + HOP]!;
      }
    }
    previous = from;
    if (at >= 0) yield piece.subarray(0, Math.min(HOP, frames - at) * channels);
  }
}
