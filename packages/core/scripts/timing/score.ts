// Timing test (SESSIONS.md 1): read Audacity label exports and measure how close a transcriber's word starts are.

import { normWord } from "../../src";

export interface TimedWord { text: string; startMs: number }

/** SPEC 11 test 1: this share of English word starts within this distance of the hand labels. */
export const TOLERANCE_MS = 100;
export const TARGET_PERCENT = 90;
/** Further apart than this, two equal words are taken to be different sayings of it. */
const SAME_WORD_REACH_MS = 1500;

/** Audacity "Export labels": start, end and text, tab separated, in seconds. One word per label. */
export function parseLabels(text: string): TimedWord[] {
  const out: TimedWord[] = [];
  text.replace(/^\uFEFF/, "").split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || line.startsWith("\\")) return; // a "\" line carries the frequency range of the label above
    const [start, end, ...rest] = line.split("\t");
    const seconds = Number(start?.replace(",", "."));
    const label = rest.join(" ").trim();
    if (end === undefined || !start?.trim() || !Number.isFinite(seconds)) throw new Error(`line ${i + 1} is not "start<tab>end<tab>word"`);
    if (/\s/.test(label)) throw new Error(`line ${i + 1} holds more than one word ("${label}"): give each word its own label`);
    if (!normWord(label)) return; // markers and empty labels
    out.push({ text: label, startMs: Math.round(seconds * 1000) });
  });
  return out.sort((a, b) => a.startMs - b.startMs);
}

export interface Alignment {
  /** Hand-labelled words in the clip. */
  words: number;
  /** For each word found: provider start minus hand start, in ms. */
  offsets: number[];
  /** Provider words that match no label. */
  extra: number;
}

/** Pairs equal words in order: as many as possible, and of those pairings the one closest in time. */
export function align(hand: readonly TimedWord[], heard: readonly TimedWord[]): Alignment {
  const a = hand.filter((w) => normWord(w.text));
  const b = heard.filter((w) => normWord(w.text));
  type Best = { n: number; cost: number; how: 0 | 1 | 2 };
  const table: Best[][] = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => ({ n: 0, cost: 0, how: 0 as const })));
  const better = (x: Best, y: Best) => x.n > y.n || (x.n === y.n && x.cost < y.cost);
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    let best: Best = { ...table[i - 1]![j]!, how: 1 };
    const left: Best = { ...table[i]![j - 1]!, how: 2 };
    if (better(left, best)) best = left;
    const gap = Math.abs(b[j - 1]!.startMs - a[i - 1]!.startMs);
    if (normWord(a[i - 1]!.text) === normWord(b[j - 1]!.text) && gap <= SAME_WORD_REACH_MS) {
      const d = table[i - 1]![j - 1]!;
      const pair: Best = { n: d.n + 1, cost: d.cost + gap, how: 0 };
      if (better(pair, best)) best = pair;
    }
    table[i]![j] = best;
  }
  const offsets: number[] = [];
  for (let i = a.length, j = b.length; i > 0 && j > 0; ) {
    const how = table[i]![j]!.how;
    if (how === 1) i--;
    else if (how === 2) j--;
    else { offsets.push(b[j - 1]!.startMs - a[i - 1]!.startMs); i--; j--; }
  }
  offsets.reverse();
  return { words: a.length, offsets, extra: b.length - offsets.length };
}

export interface Score {
  words: number;
  found: number;
  extra: number;
  /** Of all hand-labelled words, the share found and within the tolerance. A missed word counts against it. */
  percentAll: number;
  /** The same among the words found, which separates timing from spelling. */
  percentFound: number;
  medianMs: number | null;
  p90Ms: number | null;
  /** Positive: the provider is late on average. */
  meanOffsetMs: number | null;
}

export function score(parts: readonly Alignment[]): Score {
  const words = parts.reduce((n, p) => n + p.words, 0);
  const offsets = parts.flatMap((p) => p.offsets);
  const sorted = offsets.map(Math.abs).sort((x, y) => x - y);
  const at = (q: number) => (sorted.length ? sorted[Math.ceil(q * sorted.length) - 1]! : null);
  const close = sorted.filter((x) => x <= TOLERANCE_MS).length;
  const percent = (n: number, of: number) => (of ? (100 * n) / of : 0);
  return {
    words, found: offsets.length, extra: parts.reduce((n, p) => n + p.extra, 0),
    percentAll: percent(close, words), percentFound: percent(close, offsets.length),
    medianMs: at(0.5), p90Ms: at(0.9),
    meanOffsetMs: offsets.length ? Math.round(offsets.reduce((s, x) => s + x, 0) / offsets.length) : null,
  };
}
