import { buildTokens, createClip, emptyProject, type Project } from "../src";

/** Split a sentence into words. */
export const S = (s: string): string[] => s.split(" ");

/**
 * Build a one-clip project from speech. A string is a word (about 65 ms per character); a number is
 * silence in ms before the next word. Token ids are deterministic: a-w0, a-w1, ... and a-g0, ... for gaps.
 * The clip "c1" covers every token.
 */
export function speech(spec: Array<string | number>, assetId = "a"): Project {
  let t = 0;
  let pause = 0;
  const words: Array<{ text: string; startMs: number; endMs: number }> = [];
  for (const s of spec) {
    if (typeof s === "number") {
      pause += s;
      continue;
    }
    t += pause;
    pause = 0;
    const d = Math.max(120, [...s].length * 65);
    words.push({ text: s, startMs: t, endMs: t + d });
    t += d;
  }
  const tokens = buildTokens({ assetId, words, durationMs: t + pause });
  return createClip({ ...emptyProject(), tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
}

export const texts = (caps: Array<{ text: string }>): string[] => caps.map((c) => c.text);
