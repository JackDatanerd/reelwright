// Session 29 (SPEC 13.15): the words of the Results card (no React, so they can be tested alone). Every number said
// here is counted or computed from the posts typed in, and the sentence says from how many.
import { RESULT_RULES, estimate, type Evaluation, type FeatureName, type VideoFeatures, type ResultPost } from "@reelwright/core";

export const percent = (share: number) => `${Math.round(share * 100)}%`;
const points = (share: number) => `${(share * 100).toFixed(1)} points`;

const MEASURE: Record<FeatureName, string> = {
  lengthSec: "length", cutsPer10s: "cuts", wordsPerSec: "speaking rate", voiceStartSec: "when the voice starts",
  brollShare: "amount of B-roll", effectsShare: "amount of effects", music: "music", soundsPer10s: "sound effects",
};

export interface Verdict { headline: string; lines: string[] }

/** `counted` = every post with views enough to count, which the estimate is fitted on (core's `countedPosts`). */
export function verdict(e: Evaluation, app: string, now: VideoFeatures | null, counted?: readonly ResultPost[]): Verdict {
  const skipped = e.fewViews ? [`${e.fewViews} with under ${RESULT_RULES.minViews} views ${e.fewViews === 1 ? "is" : "are"} saved but not counted.`] : [];
  if (e.state === "collecting") {
    return { headline: `No estimate yet: ${e.have} of ${e.need} ${app} posts`, lines: [`The test runs once ${e.need} posts have results.`, ...skipped] };
  }
  const basis = `Trained on your ${e.trained} older ${app} posts, tested on the newest ${e.tested}: the model was off by ${points(e.modelError)} on average, and going by videos of similar length was off by ${points(e.baselineError)}.`;
  const next = `The test runs again at ${e.nextAt} counted posts.`;
  if (e.state === "no_better") {
    return { headline: "No estimate: the model does not beat the baseline", lines: [basis, next, ...skipped] };
  }
  const fitted = counted ?? e.posts;
  const guess = now && estimate(e, now, fitted);
  if (!guess) return { headline: "No estimate: there is no video yet", lines: [basis, ...skipped] };
  if ("outside" in guess) {
    return { headline: "No estimate for this video", lines: [`It is unlike your past videos in ${guess.outside.map((n) => MEASURE[n]).join(", ")}.`, basis, ...skipped] };
  }
  return {
    headline: `Estimated share watched: ${percent(guess.share)} (${percent(guess.low)} to ${percent(guess.high)})`,
    lines: [`For the project as it is now. In the test, 8 in 10 posts landed within ${points(e.spread)} of the model. Based on ${fitted.length} of your ${app} posts. An estimate, not a promise.`, basis, next, ...skipped],
  };
}
