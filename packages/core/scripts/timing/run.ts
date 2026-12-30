// Finds the clips, asks each service once, scores the answers and writes the report.

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { PRICES_AS_OF, type Languages, type Provider } from "./providers";
import { align, parseLabels, score, TARGET_PERCENT, TOLERANCE_MS, type Alignment, type Score, type TimedWord } from "./score";

const MIME: Record<string, string> = {
  ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".mp4": "video/mp4",
  ".mov": "video/quicktime", ".webm": "video/webm", ".ogg": "audio/ogg", ".flac": "audio/flac",
};
const GROUP = /^[a-z]{2,3}(\+[a-z]{2,3})*$/;

export interface FoundClip {
  /** "en", "sw", "sw+en": the folder under clips/. The first code is the main language. */
  group: string;
  name: string;
  path: string;
  languages: Languages;
  labels: TimedWord[];
}

const languagesOf = (group: string): Languages => {
  const [main, ...others] = group.split("+");
  return GROUP.test(group) ? { main: main!, others } : { others: [] };
};

/** clips/<languages>/<name>.<audio> beside <name>.txt. Files straight in clips/ take `lang`. */
export async function findClips(dir: string, lang?: string): Promise<{ clips: FoundClip[]; problems: string[] }> {
  const clips: FoundClip[] = [];
  const problems: string[] = [];
  const scan = async (folder: string, group: string) => {
    const entries = (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const path = join(folder, e.name);
      if (e.isDirectory()) {
        if (folder !== dir) continue;
        if (GROUP.test(e.name)) await scan(path, e.name);
        else problems.push(`${e.name}/: not a language folder (name it en, sw or sw+en); skipped`);
        continue;
      }
      const ext = extname(e.name).toLowerCase();
      if (!MIME[ext]) continue;
      const name = e.name.slice(0, -ext.length);
      const labelFile = entries.find((x) => x.name === `${name}.txt`);
      if (!labelFile) { problems.push(`${group}/${e.name}: no ${name}.txt label file; skipped`); continue; }
      try {
        const labels = parseLabels(await readFile(join(folder, labelFile.name), "utf8"));
        if (!labels.length) throw new Error("it holds no words");
        if (clips.some((c) => c.group === group && c.name === name)) throw new Error("two audio files share this name");
        clips.push({ group, name, path, languages: languagesOf(group), labels });
      } catch (x) {
        problems.push(`${group}/${name}.txt: ${(x as Error).message}; skipped`);
      }
    }
  };
  await scan(dir, lang ?? "auto");
  return { clips, problems };
}

export interface RunOptions {
  clipsDir: string;
  outDir: string;
  providers: readonly Provider[];
  keys: Record<string, string | undefined>;
  lang?: string;
  /** Ask again even where a saved reply exists. */
  fresh?: boolean;
  fetch?: typeof fetch;
  log?: (line: string) => void;
}

export interface Row extends Score { provider: string; group: string; clips: number; of: number }

export async function runTimingTest(o: RunOptions): Promise<{ rows: Row[]; problems: string[]; report: string }> {
  const log = o.log ?? (() => {});
  const { clips, problems } = await findClips(o.clipsDir, o.lang);
  if (!clips.length) throw new Error([`no labelled clips under ${o.clipsDir}`, ...problems].join("\n"));
  const results = new Map<string, Alignment[]>();
  for (const clip of clips) {
    const data = new Uint8Array(await readFile(clip.path));
    for (const p of o.providers) {
      // The saved reply belongs to this audio, model and language choice: change any and the service is asked again.
      const id = createHash("sha256").update(data).update(JSON.stringify([p.model, clip.languages])).digest("hex").slice(0, 12);
      const saved = join(o.outDir, p.id, clip.group, `${clip.name}.${id}.raw.json`);
      try {
        let raw: unknown = o.fresh ? undefined : await readFile(saved, "utf8").then((s) => JSON.parse(s) as unknown, () => undefined);
        if (raw === undefined) {
          log(`${p.id}: ${clip.group}/${clip.name}`);
          raw = await p.transcribe({ data, filename: `${clip.name}${extname(clip.path)}`, mimeType: MIME[extname(clip.path).toLowerCase()]! }, clip.languages, o.keys[p.keyName] ?? "", o.fetch ?? fetch);
          await mkdir(join(o.outDir, p.id, clip.group), { recursive: true });
          await writeFile(saved, JSON.stringify(raw));
        }
        const key = `${p.id} ${clip.group}`;
        results.set(key, [...(results.get(key) ?? []), align(clip.labels, p.words(raw))]);
      } catch (x) {
        problems.push(`${p.id} on ${clip.group}/${clip.name}: ${(x as Error).message}`);
      }
    }
  }
  const groups = [...new Set(clips.map((c) => c.group))].sort();
  const rows: Row[] = groups.flatMap((group) => o.providers.map((p) => {
    const parts = results.get(`${p.id} ${group}`) ?? [];
    return { provider: p.id, group, clips: parts.length, of: clips.filter((c) => c.group === group).length, ...score(parts) };
  }));
  const report = render(rows, o.providers, problems);
  await mkdir(o.outDir, { recursive: true });
  await writeFile(join(o.outDir, "report.md"), report);
  return { rows, problems, report };
}

const pct = (n: number) => `${n.toFixed(1)}%`;
const ms = (n: number | null) => (n === null ? "-" : `${n} ms`);

function render(rows: readonly Row[], providers: readonly Provider[], problems: readonly string[]): string {
  const out = [
    "# Timing test", "",
    `Word starts within ${TOLERANCE_MS} ms of your labels. The target (SPEC 11 test 1) is ${TARGET_PERCENT}% for English.`,
    "\"All words\" counts a word the service missed or spelled differently (\"20\" for \"twenty\") as a failure; \"found words\" does not.",
  ];
  for (const group of [...new Set(rows.map((r) => r.group))]) {
    out.push("", `## ${group}`, "", "| Service | Clips | Words | Found | Extra | All words | Found words | Median off | 90% off by at most | Average lean | English target |", "|---|---|---|---|---|---|---|---|---|---|---|");
    for (const r of rows.filter((x) => x.group === group)) {
      const verdict = group !== "en" ? "-" : r.clips < r.of ? "incomplete" : r.percentAll >= TARGET_PERCENT ? "PASS" : "FAIL";
      out.push(r.clips
        ? `| ${r.provider} | ${r.clips}/${r.of} | ${r.words} | ${r.found} | ${r.extra} | ${pct(r.percentAll)} | ${pct(r.percentFound)} | ${ms(r.medianMs)} | ${ms(r.p90Ms)} | ${r.meanOffsetMs === null ? "-" : `${r.meanOffsetMs > 0 ? "+" : ""}${r.meanOffsetMs} ms`} | ${verdict} |`
        : `| ${r.provider} | 0/${r.of} | - | - | - | - | - | - | - | - | ${group === "en" ? "incomplete" : "-"} |`);
    }
  }
  out.push("", "## List prices", "", `As reported on ${PRICES_AS_OF}. Check your own plan.`, "", "| Service | Model | Per hour | Per minute |", "|---|---|---|---|");
  for (const p of providers) out.push(`| ${p.id} | ${p.model} | $${p.usdPerHour.toFixed(3)} | $${(p.usdPerHour / 60).toFixed(4)} |`);
  out.push("", "Data terms are not measured here: read each service's before moving to it (SPEC 9).");
  if (problems.length) out.push("", "## Problems", "", ...problems.map((p) => `- ${p}`), "", "A service that failed on some clips was scored on fewer, so do not compare its row with the others.");
  return out.join("\n") + "\n";
}
