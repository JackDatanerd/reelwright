// Compare detected beats with your own hand labels (SPEC 11, test 10). Needs FFmpeg on your PATH.
//
//   mkdir -p clips/beats     (clips/ is git-ignored; never commit music or labels)
//   clips/beats/song1.mp3 + clips/beats/song1.txt, song2.m4a + song2.txt, ...
//   pnpm --filter @reelwright/core beats -- ../../clips/beats
//   options: --tolerance 50
//
// The .txt is an Audacity label export (File > Export > Export Labels): one point label on every beat.
// How to label: play the track, tap Ctrl+B (Cmd+.) on each beat, then zoom in and drag each label onto the attack.

import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { BEAT_TOLERANCE_MS, detectBeats, matchBeats } from "../src";

const SAMPLE_RATE = 22050;
const AUDIO = new Set([".mp3", ".m4a", ".wav", ".ogg"]);
const run = promisify(execFile);

async function decode(file: string): Promise<Float32Array> {
  const { stdout } = await run("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "f32le", "-"], { encoding: "buffer", maxBuffer: 256 * 1024 * 1024 });
  return new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength - (stdout.byteLength % 4)));
}

/** Start time of each label, in ms. Lines beginning "\" are Audacity's frequency ranges. */
const parseLabels = (text: string): number[] =>
  text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("\\")).map((l) => Math.round(Number(l.split("\t")[0]) * 1000)).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const pct = (n: number, d: number): string => (d ? `${((100 * n) / d).toFixed(0)}%` : "-");

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const t = args.indexOf("--tolerance");
  const tolerance = t >= 0 ? Number(args[t + 1]) : BEAT_TOLERANCE_MS;
  const dir = args.find((a, i) => !a.startsWith("--") && (t < 0 || i !== t + 1));
  if (!dir || !Number.isFinite(tolerance)) { console.error("usage: beats <folder of audio files and Audacity .txt labels> [--tolerance ms]"); process.exit(1); }
  const root = resolve(dir);
  const files = (await readdir(root)).filter((f) => AUDIO.has(extname(f).toLowerCase())).sort();
  if (files.length === 0) { console.error(`No audio files in ${root}`); process.exit(1); }

  let tracks = 0, labelled = 0, matched = 0, detected = 0;
  console.log(`tolerance ${tolerance} ms\n`);
  console.log("track | BPM labelled / found | labels | matched | missed | extra | median offset ms (+ = detector late)");
  for (const f of files) {
    const labelFile = join(root, `${basename(f, extname(f))}.txt`);
    if (!(await stat(labelFile).catch(() => null))) { console.log(`${f} | no ${basename(labelFile)}, skipped`); continue; }
    const labels = parseLabels(await readFile(labelFile, "utf8"));
    if (labels.length < 2) { console.log(`${f} | fewer than 2 labels, skipped`); continue; }
    const grid = detectBeats(await decode(join(root, f)), SAMPLE_RATE);
    const want = 60000 / median(labels.slice(1).map((x, i) => x - labels[i]!));
    // Only the stretch you labelled is judged, so labelling the first minute of a long track is fine.
    const beats = (grid?.beats ?? []).filter((b) => b >= labels[0]! - 2 * tolerance && b <= labels[labels.length - 1]! + 2 * tolerance);
    const m = matchBeats(beats, labels, tolerance);
    tracks++; labelled += labels.length; matched += m.matched; detected += beats.length;
    console.log(`${f} | ${want.toFixed(1)} / ${grid ? grid.bpm.toFixed(1) : "no steady beat"} | ${labels.length} | ${m.matched} (${pct(m.matched, labels.length)}) | ${m.missed} | ${m.extra} | ${m.offsets.length ? median(m.offsets) : "-"}`);
  }
  console.log(`\nAll: ${tracks} tracks, ${matched} of ${labelled} labelled beats found within ${tolerance} ms (${pct(matched, labelled)}); ${pct(matched, detected)} of detected beats are real.`);
  if (tracks < 5) console.log("SPEC 11 asks for five tracks.");
}

await main();
