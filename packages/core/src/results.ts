// Session 29 (SPEC 13.15): results the owner types in from each app, and the test that decides whether an estimate may
// be shown at all. Nothing here is a score. An estimate exists only when a small model, trained on the older posts,
// predicts the newest ones better than a plain baseline; until then the screen shows counts and nothing predictive.
// Pure: no network, no clock, no randomness that is not seeded.

import { endCardMs } from "./brand";
import { brollSpans, seenBroll } from "./broll";
import { cutsOf } from "./beat-cuts";
import { placeSfx } from "./sfx";
import { createTimeMap, type TimeMap } from "./timemap";
import { POST_PLATFORMS, legacyRenderKey, renderKey, type PostPlatform } from "./publish";
import type { Project } from "./types";

/** The numbers of the test, in one place (approved in Session 29; minViews added to them). */
export const RESULT_RULES = {
  /** Posts of ONE app needed before the test is run. */
  minPosts: 50,
  /** The newest posts, never used for training, that the test is run on. */
  testPosts: 20,
  /**
   * The test is run again only after this many more posts, so each run is on posts the last one did not test.
   * Running it after every post gives luck a new chance each time (most histories of pure noise then pass at some point).
   */
  recheckEvery: 20,
  /** The gain's lower bound is this percentile of the resamples (0.005 = the low end of a 99% interval). */
  tail: 0.005,
  /** A post with fewer views is stored but not counted: its average is mostly chance. */
  minViews: 100,
  /** The model's mean error must be at most this share of the baseline's. */
  maxErrorRatio: 0.9,
  /** How many earlier videos of the closest length the baseline takes the middle of. */
  neighbours: 10,
  /** Ridge penalty on standardised features. Fixed, so it is never tuned on the test posts. */
  ridge: 5,
  resamples: 4000,
  /** An average watch time of more than this many video lengths is taken for a typing mistake. */
  maxShare: 5,
} as const;

// ---- what was typed in ------------------------------------------------------------------------------------------

export interface ResultEntry { platform: PostPlatform; postedOn: string; views: number; avgWatchMs: number }

/** Checks what came from the browser. `today` is YYYY-MM-DD; one day ahead is allowed for time zones. */
export function parseResultEntry(raw: unknown, today: string): ResultEntry | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const platform = POST_PLATFORMS.find((p) => p === o.platform);
  const { postedOn, views, avgWatchMs } = o;
  if (!platform || typeof postedOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(postedOn)) return null;
  const at = Date.parse(`${postedOn}T00:00:00Z`);
  if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== postedOn) return null;
  if (postedOn < "2015-01-01" || at > Date.parse(`${today}T00:00:00Z`) + 86_400_000) return null;
  if (typeof views !== "number" || !Number.isInteger(views) || views < 0 || views > 2_000_000_000) return null;
  if (typeof avgWatchMs !== "number" || !Number.isInteger(avgWatchMs) || avgWatchMs < 1 || avgWatchMs > 3_600_000) return null;
  return { platform, postedOn, views, avgWatchMs };
}

// ---- what is measured from the video -----------------------------------------------------------------------------

export const FEATURE_NAMES = ["lengthSec", "cutsPer10s", "wordsPerSec", "voiceStartSec", "brollShare", "effectsShare", "music", "soundsPer10s"] as const;
export type FeatureName = (typeof FEATURE_NAMES)[number];
export type VideoFeatures = Record<FeatureName, number>;

/** Measured from the project alone, the same way for a saved export snapshot and for the project on screen. */
/** When the first word that is still in the video is spoken, shown in captions or not. null = nobody speaks. */
export function firstVoiceMs(project: Project, tm: TimeMap = createTimeMap(project)): number | null {
  const index = new Map(project.tokens.map((t, i) => [t.id, i] as const));
  for (const clip of project.sequence) {
    const removed = new Set(clip.removed);
    for (const t of project.tokens.slice(index.get(clip.firstTokenId)!, index.get(clip.lastTokenId)! + 1)) {
      if (t.kind !== "word" || removed.has(t.id)) continue;
      const at = tm.toTimeline(clip.id, t.start, "start") ?? tm.toTimeline(clip.id, t.end, "end");
      if (at !== null) return at;
    }
  }
  return null;
}

/** `durationOf` = how long a B-roll video is, so one that ran out is not counted as still on screen. */
export function videoFeatures(project: Project, durationOf: (assetId: string) => number | null = () => null): VideoFeatures | null {
  const tm = createTimeMap(project);
  if (!(tm.duration > 0)) return null;
  const videoMs = tm.duration + endCardMs(project);
  const index = new Map(project.tokens.map((t, i) => [t.id, i] as const));
  let words = 0, fxMs = 0;
  const voiceAt = firstVoiceMs(project, tm);
  for (const clip of project.sequence) {
    if (clip.fx && Object.values(clip.fx).some(Boolean)) fxMs += tm.clipEnd(clip.id) - tm.clipStart(clip.id);
    const removed = new Set(clip.removed);
    for (const t of project.tokens.slice(index.get(clip.firstTokenId)!, index.get(clip.lastTokenId)! + 1)) {
      if (t.kind !== "word" || removed.has(t.id)) continue;
      words++;
    }
  }
  const broll = seenBroll(brollSpans(project, tm), durationOf).reduce((a, s) => a + (s.end - s.start), 0);
  const per10s = (n: number) => (n * 10_000) / tm.duration;
  return {
    lengthSec: videoMs / 1000,
    cutsPer10s: per10s(cutsOf(tm, project).length),
    wordsPerSec: words / (tm.duration / 1000),
    voiceStartSec: Math.min(10, (voiceAt ?? 10_000) / 1000), // nobody speaks: as late as we count
    brollShare: broll / tm.duration,
    effectsShare: fxMs / tm.duration,
    music: project.music ? 1 : 0,
    soundsPer10s: per10s(placeSfx(project, tm).placed.length),
  };
}

/** What a result needs from the exported project: measured once, and enough after the project copy is gone. */
export interface ResultsMeta { features: VideoFeatures; key: string; legacyKey: string }

/** null = nothing that could be posted (no video, or nothing to fingerprint). */
export function resultsMeta(project: Project, durationOf?: (assetId: string) => number | null): ResultsMeta | null {
  const features = videoFeatures(project, durationOf), key = renderKey(project);
  return features && key ? { features, key, legacyKey: legacyRenderKey(project) } : null;
}

export function parseResultsMeta(raw: unknown): ResultsMeta | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const features = parseFeatures(o.features);
  return features && typeof o.key === "string" && o.key !== "" && typeof o.legacyKey === "string"
    ? { features, key: o.key, legacyKey: o.legacyKey } : null;
}

export function parseFeatures(raw: unknown): VideoFeatures | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (!FEATURE_NAMES.every((n) => typeof o[n] === "number" && Number.isFinite(o[n]) && (o[n] as number) >= 0)) return null;
  if (!((o.lengthSec as number) > 0)) return null;
  return Object.fromEntries(FEATURE_NAMES.map((n) => [n, o[n]])) as VideoFeatures;
}

/** Share of the video watched on average. Above 1 is possible: a looping video is watched more than once. */
export const shareWatched = (avgWatchMs: number, f: VideoFeatures): number => avgWatchMs / 1000 / f.lengthSec;

// ---- the test ----------------------------------------------------------------------------------------------------

export interface ResultPost extends ResultEntry {
  id: string; features: VideoFeatures;
  /** When the post first counted (entered with enough views). Absent: its posting date stands in. */
  countedAt?: string;
}

interface Row { f: VideoFeatures; y: number }
type Model = (f: VideoFeatures) => number;

/** Length counts as a ratio (15 s to 30 s is the same step as 30 s to 60 s). */
const vector = (f: VideoFeatures): number[] => FEATURE_NAMES.map((n) => (n === "lengthSec" ? Math.log(f[n]) : f[n]));
const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** The plain baseline: the middle of what the earlier videos of the closest length got. */
export function baseline(train: readonly Row[]): Model {
  return (f) => {
    const near = train.map((r) => ({ d: Math.abs(Math.log(r.f.lengthSec / f.lengthSec)), y: r.y })).sort((a, b) => a.d - b.d);
    return median(near.slice(0, RESULT_RULES.neighbours).map((x) => x.y));
  };
}

/** Ridge regression on standardised features. A feature that never varied gets no weight. */
export function ridgeModel(train: readonly Row[]): Model {
  const X = train.map((r) => vector(r.f));
  const k = FEATURE_NAMES.length;
  const mid = Array.from({ length: k }, (_, j) => mean(X.map((x) => x[j]!)));
  const sd = mid.map((m, j) => Math.sqrt(mean(X.map((x) => (x[j]! - m) ** 2))));
  const z = (x: number[]) => x.map((v, j) => (sd[j]! > 1e-9 ? (v - mid[j]!) / sd[j]! : 0));
  const Z = X.map(z), y0 = mean(train.map((r) => r.y));
  // (Z'Z + λI) w = Z'(y - y0), by elimination; the matrix is positive definite, so no pivoting is needed.
  const A = Array.from({ length: k }, (_, i) => [
    ...Array.from({ length: k }, (__, j) => Z.reduce((a, r) => a + r[i]! * r[j]!, i === j ? RESULT_RULES.ridge : 0)),
    Z.reduce((a, r, n) => a + r[i]! * (train[n]!.y - y0), 0),
  ]);
  for (let c = 0; c < k; c++) {
    for (let r = c + 1; r < k; r++) {
      const m = A[r]![c]! / A[c]![c]!;
      for (let j = c; j <= k; j++) A[r]![j] = A[r]![j]! - m * A[c]![j]!;
    }
  }
  const w = new Array<number>(k).fill(0);
  for (let i = k - 1; i >= 0; i--) {
    let v = A[i]![k]!;
    for (let j = i + 1; j < k; j++) v -= A[i]![j]! * w[j]!;
    w[i] = v / A[i]![i]!;
  }
  return (f) => Math.max(0, z(vector(f)).reduce((a, v, j) => a + v * w[j]!, y0));
}

/** The low percentile (RESULT_RULES.tail) of the mean of `d` over resamples with repeats. Seeded: the same posts give the same answer. */
function lowerBound(d: readonly number[]): number {
  let s = 0x9e3779b9;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const means = Array.from({ length: RESULT_RULES.resamples }, () => {
    let sum = 0;
    for (let i = 0; i < d.length; i++) sum += d[Math.floor(rand() * d.length)]!;
    return sum / d.length;
  }).sort((a, b) => a - b);
  return means[Math.floor(RESULT_RULES.resamples * RESULT_RULES.tail)]!;
}

/** Errors are mean absolute differences in share watched (0.05 = 5 percentage points). */
export interface Tested {
  /** Counted posts the test used, and the count at which it runs again. */
  have: number; nextAt: number;
  trained: number; tested: number; modelError: number; baselineError: number;
}
export type Evaluation =
  | { state: "collecting"; have: number; need: number; fewViews: number }
  | ({ state: "no_better"; fewViews: number } & Tested)
  | ({ state: "passes"; fewViews: number; /** 8 in 10 test posts were at most this far off. */ spread: number; posts: ResultPost[] } & Tested);

/**
 * The posts the test stands on: the first 50, 70, 90 ... to COUNT, by date. Posts are taken in the order they were
 * typed in, so one added later with an old date cannot change what was already tested; and a later checkpoint is used
 * only if most of its newest posts were not in the last one's test, or it would be the same test tried again.
 */
function checkpoint(byDate: readonly ResultPost[]): ResultPost[] {
  const { minPosts, recheckEvery, testPosts } = RESULT_RULES;
  const rank = new Map(byDate.map((p, i) => [p, i] as const));
  const entered = [...byDate].sort((a, b) => (a.countedAt ?? a.postedOn).localeCompare(b.countedAt ?? b.postedOn) || rank.get(a)! - rank.get(b)!);
  let used: ResultPost[] = [];
  let tested = new Set<string>();
  for (let n = minPosts; n <= entered.length; n += recheckEvery) {
    const posts = entered.slice(0, n).sort((a, b) => rank.get(a)! - rank.get(b)!);
    const newest = posts.slice(-testPosts);
    if (newest.filter((p) => tested.has(p.id)).length > testPosts / 2) continue;
    used = posts;
    tested = new Set(newest.map((p) => p.id));
  }
  return used;
}

/** A platform's posts with views enough to count, oldest first. */
export const countedPosts = (all: readonly ResultPost[], platform: PostPlatform): ResultPost[] =>
  all.filter((p) => p.platform === platform && p.views >= RESULT_RULES.minViews)
    .sort((a, b) => a.postedOn.localeCompare(b.postedOn) || a.id.localeCompare(b.id));

export function evaluateResults(all: readonly ResultPost[], platform: PostPlatform): Evaluation {
  const mine = all.filter((p) => p.platform === platform);
  const counted = countedPosts(all, platform);
  const fewViews = mine.length - counted.length;
  const { minPosts, recheckEvery } = RESULT_RULES;
  if (counted.length < minPosts) return { state: "collecting", have: counted.length, need: minPosts, fewViews };
  const posts = checkpoint(counted);
  const rows = posts.map((p) => ({ f: p.features, y: shareWatched(p.avgWatchMs, p.features) }));
  const train = rows.slice(0, -RESULT_RULES.testPosts), test = rows.slice(-RESULT_RULES.testPosts);
  const model = ridgeModel(train), plain = baseline(train);
  const modelErrors = test.map((r) => Math.abs(model(r.f) - r.y));
  const plainErrors = test.map((r) => Math.abs(plain(r.f) - r.y));
  const tested: Tested = { have: posts.length, nextAt: minPosts + (Math.floor((counted.length - minPosts) / recheckEvery) + 1) * recheckEvery, trained: train.length, tested: test.length, modelError: mean(modelErrors), baselineError: mean(plainErrors) };
  const better = tested.baselineError > 1e-9
    && tested.modelError <= tested.baselineError * RESULT_RULES.maxErrorRatio
    && lowerBound(plainErrors.map((e, i) => e - modelErrors[i]!)) > 0;
  if (!better) return { state: "no_better", fewViews, ...tested };
  const spread = [...modelErrors].sort((a, b) => a - b)[Math.ceil(modelErrors.length * 0.8) - 1]!;
  return { state: "passes", fewViews, spread, posts, ...tested };
}

export type Estimate = { share: number; low: number; high: number } | { outside: FeatureName[] };

/**
 * For one video, only after the test passed: the model refitted on every counted post (`counted`, from `countedPosts`:
 * those typed in since the last test are in it; without it, only the tested ones). A video unlike the past ones
 * (a measure more than a tenth of its range beyond it) gets no estimate, only the names of those measures.
 */
export function estimate(passed: Extract<Evaluation, { state: "passes" }>, f: VideoFeatures, counted: readonly ResultPost[] = passed.posts): Estimate {
  const rows = counted.map((p) => ({ f: p.features, y: shareWatched(p.avgWatchMs, p.features) }));
  const outside = FEATURE_NAMES.filter((n) => {
    const xs = rows.map((r) => r.f[n]);
    const lo = Math.min(...xs), hi = Math.max(...xs), slack = (hi - lo) * 0.1 + 1e-9;
    return f[n] < lo - slack || f[n] > hi + slack;
  });
  if (outside.length) return { outside };
  const share = ridgeModel(rows)(f);
  return { share, low: Math.max(0, share - passed.spread), high: share + passed.spread };
}
