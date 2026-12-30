import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROVIDERS } from "../scripts/timing/providers";
import { runTimingTest } from "../scripts/timing/run";
import { align, parseLabels, score } from "../scripts/timing/score";

describe("Audacity labels", () => {
  it("reads an export, with its frequency lines, markers and a byte order mark", () => {
    const text = "\uFEFF0.500000\t0.800000\tHello\r\n\\\t100.0\t900.0\r\n1,25\t1,60\tthere.\r\n2.0\t2.0\t[\r\n\r\n";
    expect(parseLabels(text)).toEqual([{ text: "Hello", startMs: 500 }, { text: "there.", startMs: 1250 }]);
  });
  it("says which line is wrong", () => {
    expect(() => parseLabels("0.5\t0.8\ttwo words")).toThrow(/line 1 holds more than one word/);
    expect(() => parseLabels("0.5 0.8 word")).toThrow(/line 1/);
  });
});

describe("scoring", () => {
  const w = (text: string, startMs: number) => ({ text, startMs });
  it("counts a missed word against all words but not against found words", () => {
    const s = score([align([w("We", 0), w("paid", 500), w("twenty", 900)], [w("we", 40), w("paid,", 700), w("20", 900)])]);
    expect(s).toMatchObject({ words: 3, found: 2, extra: 1, medianMs: 40, p90Ms: 200, meanOffsetMs: 120 });
    expect(s.percentAll).toBeCloseTo(100 / 3);
    expect(s.percentFound).toBe(50);
  });
  it("pairs a repeated word with the saying nearest in time", () => {
    expect(align([w("no", 1000)], [w("no", 300), w("no", 1010)]).offsets).toEqual([10]);
  });
  it("does not pair a word with the same word said much later", () => {
    expect(align([w("no", 0)], [w("no", 9000)])).toMatchObject({ offsets: [], extra: 1 });
  });
});

const reply = {
  scribe: { language_code: "eng", words: [{ type: "word", text: "Hello", start: 0.52, end: 0.8 }] },
  deepgram: { results: { channels: [{ alternatives: [{ words: [{ word: "hello", punctuated_word: "Hello", start: 0.53, end: 0.8 }] }] }] } },
  assemblyai: { status: "completed", words: [{ text: "Hello", start: 800, end: 900 }] },
  openai: { words: [{ word: "Hello", start: 0.5, end: 0.8 }] },
};

describe("the whole run", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "timing-"));
    for (const group of ["en", "sw+en"]) {
      await mkdir(join(dir, "clips", group), { recursive: true });
      await writeFile(join(dir, "clips", group, "a.wav"), "audio");
      await writeFile(join(dir, "clips", group, "a.txt"), "0.5\t0.8\tHello\n");
    }
    await writeFile(join(dir, "clips", "en", "nolabels.wav"), "audio");
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  const calls: string[] = [];
  const fake = (async (url: Parameters<typeof fetch>[0]) => {
    const u = String(url);
    calls.push(u);
    const body = u.includes("elevenlabs") ? reply.scribe : u.includes("deepgram") ? reply.deepgram
      : u.endsWith("/upload") ? { upload_url: "https://x" } : u.endsWith("/transcript") ? { id: "t1" }
      : u.includes("assemblyai") ? reply.assemblyai : reply.openai;
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  const keys = Object.fromEntries(PROVIDERS.map((p) => [p.keyName, "k"]));
  const go = (fetchImpl = fake) => runTimingTest({ clipsDir: join(dir, "clips"), outDir: join(dir, "out"), providers: PROVIDERS, keys, fetch: fetchImpl });

  it("reports by language, and asks each service only once", async () => {
    calls.length = 0;
    const first = await go();
    expect(first.rows.map((r) => [r.group, r.provider, r.percentAll])).toEqual([
      ["en", "scribe", 100], ["en", "deepgram", 100], ["en", "assemblyai", 0], ["en", "openai", 100],
      ["sw+en", "scribe", 100], ["sw+en", "deepgram", 100], ["sw+en", "assemblyai", 0], ["sw+en", "openai", 100],
    ]);
    expect(first.problems).toEqual([expect.stringContaining("nolabels.wav")]);
    expect(first.report).toContain("PASS");
    expect(first.report).toContain("FAIL");
    expect(await readFile(join(dir, "out", "report.md"), "utf8")).toBe(first.report);
    // Swahili mixed with English: nova-3 has no code-switching mode for it, so it is asked for Swahili.
    expect(calls.filter((u) => u.includes("deepgram")).map((u) => new URL(u).searchParams.get("language")).sort()).toEqual(["en", "sw"]);
    const asked = calls.length;
    await go();
    expect(calls.length).toBe(asked);
  });

  it("keeps going when a service fails, and marks its row incomplete", async () => {
    const down = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(url).includes("deepgram") ? new Response("no credit", { status: 402 }) : fake(url, init)) as typeof fetch;
    const r = await go(down);
    expect(r.problems.join("\n")).toContain("Deepgram returned 402");
    expect(r.report).toMatch(/\| deepgram \| 0\/1 .*incomplete/);
    expect(r.rows.find((x) => x.provider === "scribe" && x.group === "en")!.percentAll).toBe(100);
  });
});
