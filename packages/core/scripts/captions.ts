// Print the derived captions for a transcript you already made with `transcribe`, so you can
// judge the break points on real speech (this is how to tune src/lexicon.ts and the chunker costs).
//
//   pnpm --filter @reelwright/core captions -- out/clip.tokens.json
//   pnpm --filter @reelwright/core captions -- out/clip.tokens.json --max-words 3 --max-chars 20
//   options: --max-words N --max-chars N --max-ms N --ideal N --pause N --exact
//
// Nothing is written. The transcript is real speech: do not commit it or paste it anywhere public.

import { readFile } from "node:fs/promises";
import { createClip, deriveCaptions, emptyProject, type CaptionOptions, type Token } from "../src";

const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith("--") && !/^\d+$/.test(a));
if (file === undefined) {
  console.error("usage: captions <tokens.json> [--max-words N] [--max-chars N] [--max-ms N] [--ideal N] [--pause N] [--exact]");
  process.exit(1);
}
const num = (flag: string): number | undefined => {
  const i = argv.indexOf(flag);
  return i >= 0 ? Number(argv[i + 1]) : undefined;
};
const options: CaptionOptions = {};
const set = <K extends keyof CaptionOptions>(k: K, v: CaptionOptions[K] | undefined) => {
  if (v !== undefined && !Number.isNaN(v)) options[k] = v;
};
set("maxWords", num("--max-words"));
set("maxChars", num("--max-chars"));
set("maxDurationMs", num("--max-ms"));
set("idealChars", num("--ideal"));
set("pauseBreakMs", num("--pause"));
if (argv.includes("--exact")) options.exact = true;

const tokens = JSON.parse(await readFile(file, "utf8")) as Token[];
const p = createClip({ ...emptyProject(), tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
const caps = deriveCaptions(p, options);

const t = (ms: number) => (ms / 1000).toFixed(2).padStart(6);
for (const c of caps) console.log(`${t(c.start)}-${t(c.end)}  ${c.startReason.padEnd(12)} ${c.text}`);
const reasons = new Map<string, number>();
for (const c of caps) reasons.set(c.startReason, (reasons.get(c.startReason) ?? 0) + 1);
console.log(`\n${caps.length} captions, ${tokens.filter((x) => x.kind === "word").length} words. Why they start: ${[...reasons].map(([k, v]) => `${k} ${v}`).join(", ")}`);
