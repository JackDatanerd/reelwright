import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildTokens,
  canRedo,
  canUndo,
  captionStartIds,
  clipWords,
  commit,
  createClip,
  createHistory,
  createTimeMap,
  deriveCaptions,
  editWordText,
  emptyProject,
  isSentenceEnd,
  mergeCaption,
  redo,
  removeTokens,
  resolveOptions,
  splitCaption,
  undo,
  type CaptionOptions,
  type Project,
} from "../src";

// ---- random projects -------------------------------------------------------------------------

const VOCAB = [
  "we", "the", "and", "but", "to", "of", "I", "so", "because", "a", "kwa", "na", "lakini", "hello,", "well,", "yes.", "really?",
  "Dr.", "Smith", "John", "Nairobi", "twenty", "five", "percent", "2024", "$", "5,000", "talk", "about", "money", "business",
  "years", "ago,", "data", "result", "nobody", "told", "me", "ndogo", "biashara", "...", "wait\u2014",
];

interface Scenario {
  words: Array<{ text: string; dur: number; before: number }>;
  flags: string[];
  hidden: boolean[];
  cuts: boolean[];
  clips: Array<{ a: number; b: number }>;
  opts: CaptionOptions;
}

const arbScenario = (allowForbid = true): fc.Arbitrary<Scenario> =>
  fc.record({
    words: fc.array(
      fc.record({
        text: fc.constantFrom(...VOCAB),
        dur: fc.integer({ min: 60, max: 500 }),
        before: fc.oneof({ weight: 3, arbitrary: fc.constant(0) }, { weight: 1, arbitrary: fc.integer({ min: 1, max: 900 }) }),
      }),
      { minLength: 1, maxLength: 26 },
    ),
    flags: fc.array(fc.constantFrom("none", "none", "none", "none", "force", allowForbid ? "forbid" : "none"), { minLength: 1, maxLength: 26 }),
    hidden: fc.array(fc.constantFrom(false, false, false, false, false, false, false, false, true), { minLength: 1, maxLength: 26 }),
    cuts: fc.array(fc.constantFrom(false, false, false, true), { minLength: 1, maxLength: 80 }),
    clips: fc.array(fc.record({ a: fc.nat(100), b: fc.nat(100) }), { minLength: 1, maxLength: 3 }),
    opts: fc.record({
      maxWords: fc.integer({ min: 1, max: 8 }),
      maxChars: fc.integer({ min: 6, max: 40 }),
      maxDurationMs: fc.integer({ min: 400, max: 4000 }),
      pauseBreakMs: fc.integer({ min: 200, max: 500 }),
      exact: fc.boolean(),
    }),
  });

function build(s: Scenario): Project {
  let t = 0;
  const words = s.words.map((w) => {
    t += w.before;
    const out = { text: w.text, startMs: t, endMs: t + w.dur };
    t += w.dur;
    return out;
  });
  let wi = 0;
  const tokens = buildTokens({ assetId: "a", words, durationMs: t }).map((tok) => {
    if (tok.kind !== "word") return tok;
    const k = wi++;
    const f = s.flags[k % s.flags.length]!;
    const x = { ...tok };
    if (f === "force" || f === "forbid") x.break = f;
    if (f === "forbid") x.joined = true; // every 'forbid' the app writes comes from Join
    if (s.hidden[k % s.hidden.length]) x.captionHidden = true;
    return x;
  });
  let p: Project = { ...emptyProject(), tokens };
  s.clips.forEach((c, i) => {
    const a = c.a % tokens.length;
    const b = c.b % tokens.length;
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    p = createClip(p, { id: `c${i}`, firstTokenId: tokens[lo]!.id, lastTokenId: tokens[hi]!.id });
    const removed = tokens.slice(lo, hi + 1).filter((_, k) => s.cuts[(lo + k) % s.cuts.length]).map((x) => x.id);
    if (removed.length > 0) p = removeTokens(p, `c${i}`, removed);
  });
  return p;
}

const SCALE = Number(process.env.FC_SCALE ?? 1);
const RUNS = { numRuns: Math.round(300 * SCALE) };
const nov = (p: Project): Project => ({ ...p, version: 0 });

/** Visible, surviving words of a clip, computed independently of the library. */
function visibleIds(p: Project, clipId: string): string[] {
  const clip = p.sequence.find((c) => c.id === clipId)!;
  const a = p.tokens.findIndex((t) => t.id === clip.firstTokenId);
  const b = p.tokens.findIndex((t) => t.id === clip.lastTokenId);
  const cut = new Set(clip.removed);
  return p.tokens.slice(a, b + 1).filter((t) => t.kind === "word" && !cut.has(t.id) && t.captionHidden !== true).map((t) => t.id);
}

// ---- properties ------------------------------------------------------------------------------

describe("property: split and merge restore state exactly", () => {
  it("merge then split, and split then merge, give back the same tokens", () => {
    let checkedMS = 0;
    let checkedSM = 0;
    fc.assert(
      fc.property(arbScenario(), fc.nat(), fc.nat(), (s, ci, wi) => {
        const p0 = build(s);
        const clip = p0.sequence[ci % p0.sequence.length]!;
        const ids = visibleIds(p0, clip.id);
        fc.pre(ids.length >= 2);
        const w = ids[1 + (wi % (ids.length - 1))]!; // never the clip's first word
        const o = resolveOptions(s.opts);
        const tm = createTimeMap(p0);
        const startsNow = captionStartIds(p0, tm, clip, o).has(w);
        const startsWithoutOwn = captionStartIds(p0, tm, clip, o, { tokenId: w, flag: null }).has(w);
        const own = p0.tokens.find((t) => t.id === w)!.break;

        let mid: Project;
        let back: Project;
        // "dead" flags: a flag that changes nothing right now. Restoring them cannot be exact because
        // the stored flag is not recoverable from the display (documented in PROGRESS).
        let dead: boolean;
        if (startsNow) {
          const m = mergeCaption(p0, clip.id, w, s.opts);
          expect(m.changed).toBe(true);
          mid = m.project;
          expect(captionStartIds(mid, createTimeMap(mid), clip, o).has(w)).toBe(false); // really merged
          const r = splitCaption(mid, clip.id, w, s.opts);
          expect(r.changed).toBe(true);
          back = r.project;
          dead = own === "force" && startsWithoutOwn;
          checkedMS++;
        } else {
          const sp = splitCaption(p0, clip.id, w, s.opts);
          expect(sp.changed).toBe(true);
          mid = sp.project;
          expect(captionStartIds(mid, createTimeMap(mid), clip, o).has(w)).toBe(true); // really split
          const r = mergeCaption(mid, clip.id, w, s.opts);
          expect(r.changed).toBe(true);
          back = r.project;
          dead = own === "forbid" && !startsWithoutOwn;
          checkedSM++;
        }
        // What the user sees in the edited clip is always restored. A dead flag is the one difference:
        // the break is back but labelled "auto" instead of "user_break", because the flag no longer exists.
        // Flags live on tokens and reused clips share tokens, so a flag that is dead in this clip may be live
        // in another clip over the same words; only the edited clip is compared in that case.
        const shown = (q: Project) =>
          deriveCaptions(q, s.opts)
            .filter((c) => !dead || c.clipId === clip.id)
            .map((c) => (dead ? { ...c, startReason: "x" as never } : c));
        expect(shown(back)).toEqual(shown(p0));
        // The stored state is restored exactly whenever the flag was live.
        if (!dead) expect(back.tokens).toEqual(p0.tokens);
        else expect(back.tokens.map((t) => (t.id === w ? { ...t, break: undefined } : t)).map(stripBreakKey)).toEqual(p0.tokens.map((t) => (t.id === w ? { ...t, break: undefined } : t)).map(stripBreakKey));
        expect(back.sequence).toEqual(p0.sequence);
      }),
      { numRuns: Math.round(600 * SCALE) },
    );
    expect(checkedMS).toBeGreaterThan(20);
    expect(checkedSM).toBeGreaterThan(20);
  });
});

const stripBreakKey = <T extends { break?: unknown; joined?: unknown; pin?: unknown }>(t: T): T => {
  const { break: _b, joined: _j, pin: _p, ...rest } = t;
  return rest as T;
};

describe("property: derived captions", () => {
  it("every visible surviving word is in exactly one caption, in order, inside its own clip", () => {
    fc.assert(
      fc.property(arbScenario(), (s) => {
        const p = build(s);
        const caps = deriveCaptions(p, s.opts);
        for (const clip of p.sequence) {
          const got = caps.filter((c) => c.clipId === clip.id).flatMap((c) => c.tokenIds);
          expect(got).toEqual(visibleIds(p, clip.id));
        }
      }),
      RUNS,
    );
  });

  it("captions are ordered, never overlap, stay inside their clip, and hold at most 250 ms (0 when Exact)", () => {
    fc.assert(
      fc.property(arbScenario(), (s) => {
        const p = build(s);
        const tm = createTimeMap(p);
        const caps = deriveCaptions(p, s.opts);
        caps.forEach((c, i) => {
          expect(c.start).toBeLessThanOrEqual(c.wordEnd);
          expect(c.wordEnd).toBeLessThanOrEqual(c.end);
          expect(c.hold).toBe(c.end - c.wordEnd);
          expect(c.hold).toBeLessThanOrEqual(250);
          if (s.opts.exact === true) expect(c.hold).toBe(0);
          expect(c.start).toBeGreaterThanOrEqual(tm.clipStart(c.clipId));
          expect(c.end).toBeLessThanOrEqual(tm.clipEnd(c.clipId));
          if (i > 0) expect(caps[i - 1]!.end).toBeLessThanOrEqual(c.start);
        });
      }),
      RUNS,
    );
  });

  it("a word's own 'force' starts a caption and its own 'forbid' never does (except at a clip start)", () => {
    fc.assert(
      fc.property(arbScenario(), (s) => {
        const p = build(s);
        const caps = deriveCaptions(p, s.opts);
        for (const clip of p.sequence) {
          const ids = visibleIds(p, clip.id);
          const starts = new Set(caps.filter((c) => c.clipId === clip.id).map((c) => c.firstTokenId));
          ids.slice(1).forEach((id) => {
            const own = p.tokens.find((t) => t.id === id)!.break;
            if (own === "force") expect(starts.has(id)).toBe(true);
            if (own === "forbid") expect(starts.has(id)).toBe(false);
          });
        }
      }),
      RUNS,
    );
  });

  it("sentence ends and long pauses always break, unless the next word (or a cut word before it) carries a flag", () => {
    fc.assert(
      fc.property(arbScenario(), (s) => {
        const p = build(s);
        const tm = createTimeMap(p);
        const o = resolveOptions(s.opts);
        const caps = deriveCaptions(p, s.opts);
        for (const clip of p.sequence) {
          const { words, tokens } = clipWords(p, tm, clip);
          const starts = new Set(caps.filter((c) => c.clipId === clip.id).map((c) => c.firstTokenId));
          for (let i = 1; i < words.length; i++) {
            if (words[i]!.flag !== undefined) continue; // effective flag decides instead
            const pause = words[i]!.pauseBefore ?? words[i]!.start - words[i - 1]!.end;
            if (isSentenceEnd(words[i - 1]!.text) || pause > o.pauseBreakMs) expect(starts.has(tokens[i]!.id)).toBe(true);
          }
        }
      }),
      RUNS,
    );
  });

  it("without 'forbid' flags, no multi-word caption exceeds the template limits", () => {
    fc.assert(
      fc.property(arbScenario(false), (s) => {
        const p = build(s);
        const o = resolveOptions(s.opts);
        for (const c of deriveCaptions(p, s.opts)) {
          if (c.tokenIds.length < 2) continue;
          expect(c.tokenIds.length).toBeLessThanOrEqual(o.maxWords);
          expect([...c.text].length).toBeLessThanOrEqual(o.maxChars);
          expect(c.wordEnd - c.start).toBeLessThanOrEqual(o.maxDurationMs);
        }
      }),
      RUNS,
    );
  });

  it("is a pure function: same input, same output; the project is never changed; options never touch flags", () => {
    fc.assert(
      fc.property(arbScenario(), (s) => {
        const p = build(s);
        const before = JSON.stringify(p);
        const a = deriveCaptions(p, s.opts);
        deriveCaptions(p, { maxWords: 1, maxChars: 5 });
        deriveCaptions(p, { maxWords: 8, maxChars: 80, exact: true });
        expect(JSON.stringify(p)).toBe(before);
        expect(deriveCaptions(p, s.opts)).toEqual(a);
      }),
      RUNS,
    );
  });
});

describe("property: undo and redo", () => {
  it("undoing every edit restores the starting content; redoing restores the end", () => {
    fc.assert(
      fc.property(arbScenario(), fc.array(fc.tuple(fc.nat(), fc.constantFrom("split", "merge", "text")), { maxLength: 12 }), (s, steps) => {
        const p0 = build(s);
        const clip = p0.sequence[0]!;
        let h = createHistory(p0);
        for (const [pick, kind] of steps) {
          const ids = visibleIds(h.present, clip.id);
          if (ids.length === 0) break;
          const id = ids[pick % ids.length]!;
          const r =
            kind === "split" ? splitCaption(h.present, clip.id, id, s.opts) : kind === "merge" ? mergeCaption(h.present, clip.id, id, s.opts) : editWordText(h.present, id, `t${pick}`);
          h = commit(h, r.project);
        }
        const end = h.present;
        let lastVersion = end.version;
        while (canUndo(h)) {
          h = undo(h);
          expect(h.present.version).toBeGreaterThan(lastVersion);
          lastVersion = h.present.version;
        }
        expect(nov(h.present)).toEqual(nov(p0));
        while (canRedo(h)) h = redo(h);
        expect(nov(h.present)).toEqual(nov(end));
      }),
      RUNS,
    );
  });
});
