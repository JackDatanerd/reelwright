import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DUCK_TIMING,
  MUSIC_BOUNDS,
  MUSIC_DEFAULTS,
  MUSIC_FADE_OUT_MS,
  buildExportPlan,
  buildTokens,
  createClip,
  createMusicGain,
  createTimeMap,
  documentAssetIds,
  duckBlocks,
  emptyProject,
  parseDocument,
  parseExportPlan,
  planAssetIds,
  projectDuckBlocks,
  removeMusic,
  removeTokens,
  reorderClip,
  sampleMusicGain,
  setMusicLevels,
  setMusicTrack,
  speechSpans,
  splitClip,
  validateProject,
  DOCUMENT_SCHEMA_VERSION,
  type Project,
} from "../src";

const db = (g: number) => 20 * Math.log10(g);
const DUCKED = { gainDb: -18, duck: { on: true, amountDb: 12 } };

/** Words at fixed times; pauses of 700 ms (a token) between sentences, so there are separate speech blocks. */
function speech(): Project {
  const words = [
    { text: "one", startMs: 1000, endMs: 1300 },
    { text: "two", startMs: 1350, endMs: 1700 },
    // 3.4 s of silence
    { text: "three", startMs: 5100, endMs: 5500 },
    { text: "four", startMs: 5600, endMs: 5900 },
    // 800 ms silence: shorter than the merge gap? no: 600 is the limit, so 800 splits blocks
    { text: "five", startMs: 6700, endMs: 7000 },
  ];
  const tokens = buildTokens({ assetId: "a", words, durationMs: 8000 });
  return createClip({ ...emptyProject(), tokens }, { id: "c0", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
}

describe("speechSpans and duckBlocks", () => {
  it("lists every surviving word, in timeline time, joined where they touch", () => {
    const p = speech();
    const tm = createTimeMap(p);
    const spans = speechSpans(p, tm);
    expect(spans.length).toBe(5);
    // the first word starts where the time map puts it
    const w1 = p.tokens.find((t) => t.text === "one")!;
    expect(spans[0]!.start).toBe(tm.toTimeline("c0", w1.start, "start"));
    expect(spans[0]!.end - spans[0]!.start).toBe(300);
  });

  it("joins speech across a pause shorter than the merge gap, not across a longer one", () => {
    expect(duckBlocks([{ start: 0, end: 100 }, { start: 100 + DUCK_TIMING.mergeGapMs - 1, end: 900 }])).toEqual([{ start: 0, end: 900 }]);
    expect(duckBlocks([{ start: 0, end: 100 }, { start: 100 + DUCK_TIMING.mergeGapMs, end: 900 }])).toHaveLength(2);
  });

  it("a cut word no longer makes the music duck", () => {
    const p = speech();
    const before = projectDuckBlocks(p);
    const three = p.tokens.find((t) => t.text === "three")!;
    const four = p.tokens.find((t) => t.text === "four")!;
    const cut = removeTokens(p, "c0", [three.id, four.id]);
    const after = projectDuckBlocks(cut);
    expect(after.length).toBeLessThan(before.length);
    const total = (bs: ReturnType<typeof projectDuckBlocks>) => bs.reduce((n, b) => n + b.end - b.start, 0);
    expect(total(after)).toBeLessThan(total(before));
  });

  it("no music, no cuts: nothing to duck in an empty project is an error the caller already handles", () => {
    expect(() => speechSpans(emptyProject())).not.toThrow();
    expect(speechSpans(emptyProject())).toEqual([]);
  });
});

describe("createMusicGain", () => {
  const blocks = [{ start: 2000, end: 3000 }, { start: 6000, end: 7000 }];
  const gain = createMusicGain(blocks, DUCKED, 20_000);
  const full = 10 ** (-18 / 20);
  const low = 10 ** (-30 / 20);

  it("is full level away from speech and fully lowered inside a block", () => {
    expect(gain(0)).toBeCloseTo(full, 6);
    expect(gain(1000)).toBeCloseTo(full, 6);
    expect(gain(2000)).toBeCloseTo(low, 6);
    expect(gain(2500)).toBeCloseTo(low, 6);
    expect(gain(3000)).toBeCloseTo(low, 6);
    expect(gain(4000)).toBeCloseTo(full, 6);
  });

  it("starts falling leadMs before the first word and is down exactly at it", () => {
    expect(gain(2000 - DUCK_TIMING.leadMs)).toBeCloseTo(full, 6);
    expect(gain(2000 - DUCK_TIMING.leadMs / 2)).toBeCloseTo(10 ** (-24 / 20), 6); // halfway down = -6 dB
    expect(gain(2000 - 1)).toBeLessThan(full);
    expect(gain(2000)).toBeCloseTo(low, 6);
  });

  it("starts rising when the last word ends and is back releaseMs later", () => {
    expect(gain(3000)).toBeCloseTo(low, 6);
    expect(gain(3000 + DUCK_TIMING.releaseMs / 2)).toBeCloseTo(10 ** (-24 / 20), 6);
    expect(gain(3000 + DUCK_TIMING.releaseMs)).toBeCloseTo(full, 6);
  });

  it("never rises while it is ramping down or falls while it is ramping up", () => {
    let prev = gain(2000 - DUCK_TIMING.leadMs);
    for (let t = 2000 - DUCK_TIMING.leadMs; t <= 2000; t++) { const g = gain(t); expect(g).toBeLessThanOrEqual(prev + 1e-12); prev = g; }
    prev = gain(3000);
    for (let t = 3000; t <= 3000 + DUCK_TIMING.releaseMs; t++) { const g = gain(t); expect(g).toBeGreaterThanOrEqual(prev - 1e-12); prev = g; }
  });

  it("amount 0 or duck off leaves the music at its own level, and the level follows gainDb", () => {
    const off = createMusicGain(blocks, { gainDb: -18, duck: { on: false, amountDb: 12 } }, 20_000);
    const zero = createMusicGain(blocks, { gainDb: -18, duck: { on: true, amountDb: 0 } }, 20_000);
    for (const t of [0, 2000, 2500, 6500]) { expect(off(t)).toBeCloseTo(full, 6); expect(zero(t)).toBeCloseTo(full, 6); }
    expect(db(createMusicGain([], { gainDb: -6, duck: { on: true, amountDb: 12 } }, 5000)(100))).toBeCloseTo(-6, 5);
  });

  it("fades out over the last second, ends in silence, and is silent outside the video", () => {
    const end = 20_000;
    expect(gain(end - MUSIC_FADE_OUT_MS)).toBeCloseTo(full, 6);
    expect(gain(end - MUSIC_FADE_OUT_MS / 2)).toBeCloseTo(full / 2, 6);
    expect(gain(end - 1)).toBeLessThan(full / 900);
    expect(gain(end)).toBe(0);
    expect(gain(-1)).toBe(0);
    // a video shorter than the fade fades over its own length
    const short = createMusicGain([], DUCKED, 400);
    expect(short(0)).toBeCloseTo(full, 6);
    expect(short(200)).toBeCloseTo(full / 2, 6);
  });

  it("two blocks a merge-gap apart never overlap their ramps", () => {
    const close = duckBlocks([{ start: 1000, end: 2000 }, { start: 2000 + DUCK_TIMING.mergeGapMs, end: 3000 }]);
    const g = createMusicGain(close, DUCKED, 20_000);
    // between them the music reaches full level for a moment
    const rise = 2000 + DUCK_TIMING.releaseMs;
    expect(g(rise)).toBeCloseTo(full, 6);
    expect(g(rise + 10)).toBeCloseTo(full, 6);
  });
});

describe("sampleMusicGain", () => {
  it("covers the whole video, one value per millisecond, from the same function", () => {
    const blocks = [{ start: 500, end: 900 }];
    const c = sampleMusicGain(blocks, DUCKED, 3000);
    expect(c.length).toBe(3001);
    const g = createMusicGain(blocks, DUCKED, 3000);
    for (const k of [0, 350, 500, 700, 900, 1100, 2999]) expect(c[k]).toBeCloseTo(g(k), 6);
    expect(c[3000]).toBe(0);
  });
});

describe("editing the music setting", () => {
  it("adds, retunes and removes music, each one version step, and changing nothing returns the same project", () => {
    const p0 = speech();
    const p1 = setMusicTrack(p0, "m1");
    expect(p1.music).toEqual({ ...MUSIC_DEFAULTS, assetId: "m1" });
    expect(p1.version).toBe(p0.version + 1);
    expect(setMusicTrack(p1, "m1")).toBe(p1);
    const p2 = setMusicLevels(p1, { gainDb: -24, duckAmountDb: 6, duckOn: false });
    expect(p2.music).toEqual({ assetId: "m1", gainDb: -24, duck: { on: false, amountDb: 6 } });
    expect(setMusicLevels(p2, { gainDb: -24 })).toBe(p2);
    // replacing the track keeps the levels
    const p3 = setMusicTrack(p2, "m2");
    expect(p3.music).toEqual({ assetId: "m2", gainDb: -24, duck: { on: false, amountDb: 6 } });
    const p4 = removeMusic(p3);
    expect(p4.music).toBeNull();
    expect(removeMusic(p4)).toBe(p4);
    expect(setMusicLevels(p4, { gainDb: -3 })).toBe(p4);
  });

  it("clamps out-of-range levels and never mutates its input", () => {
    const p1 = setMusicTrack(speech(), "m1");
    const snap = JSON.stringify(p1);
    const hi = setMusicLevels(p1, { gainDb: 12, duckAmountDb: 99 });
    expect(hi.music!.gainDb).toBe(MUSIC_BOUNDS.gainDb[1]);
    expect(hi.music!.duck.amountDb).toBe(MUSIC_BOUNDS.duckAmountDb[1]);
    const lo = setMusicLevels(p1, { gainDb: -99, duckAmountDb: -4 });
    expect(lo.music!.gainDb).toBe(MUSIC_BOUNDS.gainDb[0]);
    expect(lo.music!.duck.amountDb).toBe(0);
    expect(JSON.stringify(p1)).toBe(snap);
    // not a number: no change at all
    expect(setMusicLevels(p1, { gainDb: Number.NaN, duckAmountDb: Number.POSITIVE_INFINITY })).toBe(p1);
  });
});

describe("saved document", () => {
  const base = () => ({ schemaVersion: DOCUMENT_SCHEMA_VERSION, project: JSON.parse(JSON.stringify(setMusicTrack(speech(), "m1"))) as Record<string, unknown> });
  it("round-trips music and keeps its asset in the list the API checks", () => {
    const p = setMusicTrack(speech(), "m1");
    const r = parseDocument({ schemaVersion: DOCUMENT_SCHEMA_VERSION, project: JSON.parse(JSON.stringify(p)) });
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.project.music).toEqual(p.music); expect(documentAssetIds(r.project)).toContain("m1"); }
  });
  it("old documents with music: null still load, and music is optional", () => {
    const d = base();
    d.project.music = null;
    expect(parseDocument(d).ok).toBe(true);
    delete d.project.music;
    const r = parseDocument(d);
    expect(r.ok && r.project.music).toBe(null);
  });
  it("refuses damaged music and drops unknown fields", () => {
    const bad: Array<(m: Record<string, any>) => void> = [
      (m) => { m.gainDb = 3; }, (m) => { m.gainDb = -18.5; }, (m) => { m.gainDb = "x"; }, (m) => { m.gainDb = -41; },
      (m) => { m.assetId = 5; }, (m) => { m.assetId = ""; }, (m) => { m.duck = null; }, (m) => { m.duck = { on: 1, amountDb: 12 }; },
      (m) => { m.duck.amountDb = 31; }, (m) => { m.duck.amountDb = -1; }, (m) => { m.duck.amountDb = 1.5; },
    ];
    for (const f of bad) { const d = base(); f(d.project.music as Record<string, any>); expect(parseDocument(d).ok).toBe(false); }
    expect(parseDocument(Object.assign(base(), { project: { ...base().project, music: [] } })).ok).toBe(false);
    const d = base();
    (d.project.music as Record<string, unknown>).evil = "x";
    const r = parseDocument(d);
    expect(r.ok && Object.keys(r.project.music!)).toEqual(["assetId", "gainDb", "duck"]);
  });
});

describe("export plan", () => {
  it("carries the music and the duck blocks from the project; none without music", () => {
    const p = speech();
    const none = buildExportPlan(p);
    expect(none.ok && none.plan.music).toBeUndefined();
    const r = buildExportPlan(setMusicTrack(p, "m1"));
    if (!r.ok) throw new Error("plan");
    expect(r.plan.music).toEqual({ assetId: "m1", gainDb: -18, duck: { on: true, amountDb: 12 }, blocks: projectDuckBlocks(p) });
    expect(planAssetIds(r.plan)).toEqual(["a", "m1"]);
    const back = parseExportPlan(JSON.parse(JSON.stringify(r.plan)));
    expect(back.ok && back.plan.music).toEqual(r.plan.music);
  });
  it("refuses a damaged music section in a stored plan", () => {
    const r = buildExportPlan(setMusicTrack(speech(), "m1"));
    if (!r.ok) throw new Error("plan");
    const mut = (f: (m: Record<string, any>) => void) => { const x = JSON.parse(JSON.stringify(r.plan)); f(x.music); return parseExportPlan(x).ok; };
    expect(mut(() => {})).toBe(true);
    expect(mut((m) => { m.gainDb = 5; })).toBe(false);
    expect(mut((m) => { m.assetId = ""; })).toBe(false);
    expect(mut((m) => { m.duck.amountDb = 99; })).toBe(false);
    expect(mut((m) => { m.blocks = "x"; })).toBe(false);
    expect(mut((m) => { m.blocks[0].end = m.blocks[0].start; })).toBe(false);
    expect(mut((m) => { m.blocks[0].end = 10_000_000; })).toBe(false);
    expect(mut((m) => { m.blocks.reverse(); })).toBe(false);
    // the music file cannot also be a clip of the same plan
    const clash = JSON.parse(JSON.stringify(r.plan)); clash.music.assetId = clash.segments[0].assetId;
    expect(parseExportPlan(clash).ok).toBe(false);
    expect(mut((m) => { m.blocks = [{ start: 0, end: 100 }, { start: 100 + DUCK_TIMING.mergeGapMs - 1, end: 300 }]; })).toBe(false);
    expect(mut((m) => { m.blocks = new Array(20_001).fill(0).map((_, i) => ({ start: i * 1000, end: i * 1000 + 1 })); })).toBe(false);
  });
});

// ---- property: the music follows the words, whatever was cut ----

const wordsOf = (p: Project) => {
  const tm = createTimeMap(p);
  const out: Array<[number, number]> = [];
  for (const c of p.sequence) {
    const a = p.tokens.findIndex((t) => t.id === c.firstTokenId);
    const b = p.tokens.findIndex((t) => t.id === c.lastTokenId);
    const cut = new Set(c.removed);
    for (const t of p.tokens.slice(a, b + 1)) {
      if (t.kind !== "word" || cut.has(t.id)) continue;
      out.push([tm.toTimeline(c.id, t.start, "start")!, tm.toTimeline(c.id, t.end, "end")!]);
    }
  }
  return out.sort((x, y) => x[0] - y[0]);
};

const arbOps = fc.array(
  fc.oneof(
    fc.record({ k: fc.constant("cut" as const), clip: fc.nat(5), tok: fc.nat(100) }),
    fc.record({ k: fc.constant("split" as const), clip: fc.nat(5), tok: fc.nat(100) }),
    fc.record({ k: fc.constant("reorder" as const), clip: fc.nat(5), to: fc.nat(5) }),
  ),
  { maxLength: 14 },
);
const arbWords = fc.array(fc.record({ before: fc.integer({ min: 10, max: 1500 }), dur: fc.integer({ min: 80, max: 600 }) }), { minLength: 6, maxLength: 24 });

describe("property: the music is lowered under every surviving word and only there", () => {
  const SCALE = Number(process.env.FC_SCALE ?? 1);
  it("after random cuts, splits and reorders", () => {
    let checkedWords = 0;
    let withGaps = 0;
    fc.assert(
      fc.property(arbWords, arbOps, fc.integer({ min: -40, max: -1 }), fc.integer({ min: 1, max: 30 }), (spec, ops, gainDb, amount) => {
        let t = 50;
        const words = spec.map((w, i) => { t += w.before; const o = { text: `w${i}`, startMs: t, endMs: t + w.dur }; t += w.dur; return o; });
        const tokens = buildTokens({ assetId: "a", words, durationMs: t + 50 });
        let p: Project = { ...emptyProject(), tokens };
        p = createClip(p, { id: "c0", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
        let n = 1;
        for (const op of ops) {
          const clip = p.sequence[op.clip % p.sequence.length]!;
          const a = p.tokens.findIndex((x) => x.id === clip.firstTokenId);
          const b = p.tokens.findIndex((x) => x.id === clip.lastTokenId);
          const tok = p.tokens[a + (("tok" in op ? op.tok : 0) % (b - a + 1))]!;
          if (op.k === "cut" && tok.kind === "word") p = removeTokens(p, clip.id, [tok.id]);
          if (op.k === "split") p = splitClip(p, clip.id, tok.id, `n${n++}`).project;
          if (op.k === "reorder") p = reorderClip(p, clip.id, op.to % p.sequence.length).project;
          expect(validateProject(p)).toEqual([]);
        }
        const tm = createTimeMap(p);
        if (tm.duration <= 0) return;
        const music = { gainDb, duck: { on: true, amountDb: amount } };
        const blocks = projectDuckBlocks(p);
        const gain = createMusicGain(blocks, music, tm.duration);
        const fadeOf = (x: number) => Math.min(1, (tm.duration - x) / Math.min(MUSIC_FADE_OUT_MS, tm.duration));
        const full = 10 ** (gainDb / 20);
        const down = 10 ** ((gainDb - amount) / 20);
        const spans = wordsOf(p);
        // 1. the blocks are exactly the words, joined: an independent recomputation
        const expected = duckBlocks(spans.reduce<Array<{ start: number; end: number }>>((acc, [s, e]) => {
          const last = acc[acc.length - 1];
          if (last && s <= last.end) last.end = Math.max(last.end, e); else acc.push({ start: s, end: e });
          return acc;
        }, []));
        expect(blocks).toEqual(expected);
        // 2. under every surviving word the music is fully lowered (the fade-out aside)
        for (const [s, e] of spans) {
          for (const x of [s, Math.floor((s + e) / 2), e - 1]) {
            if (x < 0 || x >= tm.duration) continue;
            expect(gain(x) / fadeOf(x)).toBeCloseTo(down, 9);
            checkedWords++;
          }
        }
        // 3. farther from every block of speech than the ramps reach, it is at full level (a pause shorter than the
        //    merge gap is inside a block: the music stays down there on purpose)
        let seenQuiet = false;
        for (let x = 0; x < tm.duration; x += 37) {
          const near = expected.some((b) => x >= b.start - DUCK_TIMING.leadMs && x <= b.end + DUCK_TIMING.releaseMs);
          if (!near) { seenQuiet = true; expect(gain(x) / fadeOf(x)).toBeCloseTo(full, 9); }
          // 4. never louder than its own level, never quieter than fully lowered
          expect(gain(x) / fadeOf(x)).toBeGreaterThanOrEqual(down * (1 - 1e-9));
          expect(gain(x) / fadeOf(x)).toBeLessThanOrEqual(full * (1 + 1e-9));
        }
        if (seenQuiet) withGaps++;
      }),
      { numRuns: Math.round(300 * SCALE) },
    );
    expect(checkedWords).toBeGreaterThan(500);
    expect(withGaps).toBeGreaterThan(30);
  });
});
