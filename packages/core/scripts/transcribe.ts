// Run the scribe_v3 adapter for real, on your own machine.
//
//   cp .env.example .env        (repo root) and fill in ELEVENLABS_API_KEY
//   pnpm --filter @reelwright/core transcribe -- path/to/clip.wav --lang en --lang2 sw
//
// Re-parse a response you saved earlier, without calling the API:
//   pnpm --filter @reelwright/core transcribe -- --from-raw out/clip.raw.json --lang en
//
// Output goes to ./out/ (git-ignored): <name>.raw.json is the provider response unchanged,
// <name>.tokens.json is what the core model builds from it. Do not commit either:
// they are transcripts of real people.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { buildTokens, parseScribeResponse, ScribeV3Transcriber, TranscriberError, type TranscriptResult } from "../src";

const MIME: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
};

function parseArgs(argv: string[]) {
  const out: { file?: string; fromRaw?: string; lang?: string; lang2: string[]; gap: number; outDir: string } = {
    lang2: [],
    gap: 200,
    outDir: "out",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--") continue;
    else if (a === "--lang") out.lang = next();
    else if (a === "--lang2") out.lang2.push(next());
    else if (a === "--gap") out.gap = Number(next());
    else if (a === "--out") out.outDir = next();
    else if (a === "--from-raw") out.fromRaw = next();
    else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else out.file = a;
  }
  if (!Number.isFinite(out.gap) || out.gap < 0) throw new Error("--gap must be a number of ms");
  if (!out.file && !out.fromRaw) throw new Error("give an audio/video file, or --from-raw <file>");
  return out;
}

const fmt = (ms: number) => (ms / 1000).toFixed(2).padStart(6) + "s";

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const langOpts = { ...(args.lang ? { mainLanguage: args.lang } : {}), secondaryLanguages: args.lang2 };
  let result: TranscriptResult;
  let name: string;

  if (args.fromRaw) {
    const raw: unknown = JSON.parse(await readFile(args.fromRaw, "utf8"));
    result = parseScribeResponse(raw, langOpts);
    name = basename(args.fromRaw).replace(/\.raw\.json$|\.json$/, "");
  } else {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) throw new Error("ELEVENLABS_API_KEY is not set (put it in .env at the repo root)");
    const path = resolve(args.file!);
    const data = new Uint8Array(await readFile(path));
    name = basename(path, extname(path));
    const baseUrl = process.env.ELEVENLABS_BASE_URL; // only for pointing at a local mock
    const t = new ScribeV3Transcriber({ apiKey, ...(baseUrl ? { baseUrl } : {}) });
    console.log(`Uploading ${basename(path)} (${(data.length / 1e6).toFixed(2)} MB) to ${baseUrl ?? "api.elevenlabs.io"} ...`);
    const started = Date.now();
    result = await t.transcribe({
      audio: { data, filename: basename(path), mimeType: MIME[extname(path).toLowerCase()] ?? "application/octet-stream" },
      ...langOpts,
    });
    console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    await mkdir(args.outDir, { recursive: true });
    await writeFile(join(args.outDir, `${name}.raw.json`), result.rawText ?? JSON.stringify(result.raw, null, 2));
  }

  const lastEnd = result.words.reduce((m, w) => Math.max(m, w.endMs), 0);
  const tokens = buildTokens({ assetId: name, words: result.words, gapMinMs: args.gap, durationMs: lastEnd });
  await mkdir(args.outDir, { recursive: true });
  await writeFile(join(args.outDir, `${name}.tokens.json`), JSON.stringify(tokens, null, 2));

  const words = tokens.filter((t) => t.kind === "word");
  const gaps = tokens.filter((t) => t.kind === "gap");
  const fillers = words.filter((t) => /^(um+|uh+|er+|erm|hmm+|mm+)[,.!?]*$/i.test(t.text ?? ""));
  const lowConf = words.filter((t) => t.conf !== undefined && t.conf < 0.5);

  console.log("");
  console.log(`language reported : ${result.language ?? "(none)"}`);
  console.log(`words / gaps      : ${words.length} / ${gaps.length}  (gap threshold ${args.gap} ms)`);
  console.log(`audio events      : ${result.audioEvents.length}`);
  console.log(`likely fillers    : ${fillers.length}${fillers.length ? "  " + fillers.map((f) => f.text).join(" ") : ""}`);
  console.log(`low confidence    : ${lowConf.length} word(s) under 0.5`);
  for (const w of result.warnings) console.log(`WARNING           : ${w}`);
  console.log("\nFirst 25 tokens:");
  for (const t of tokens.slice(0, 25)) {
    console.log(`  ${fmt(t.start)} - ${fmt(t.end)}  ${t.kind === "gap" ? "[gap]" : t.text}${t.conf !== undefined && t.conf < 0.5 ? "  (low conf)" : ""}`);
  }
  console.log(`\nWrote ${join(args.outDir, name)}.tokens.json${args.fromRaw ? "" : " and .raw.json"}`);
  console.log("Check: do the word start times match the audio? Spot-check 10 words in Audacity.");
}

main().catch((e) => {
  if (e instanceof TranscriberError) console.error(`Transcription failed (${e.code}${e.status ? " " + e.status : ""}): ${e.message}`);
  else console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
