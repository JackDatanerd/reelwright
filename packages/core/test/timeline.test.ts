import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildExportPlan,
  buildTokens,
  addOverlay,
  brollAt,
  overlaySpans,
  swapClip,
  setClipSpeed,
  captionSyncProblems,
  createClip,
  createTimeMap,
  deriveCaptions,
  dropIndex,
  emptyProject,
  nearestTrimToken,
  parseDocument,
  DOCUMENT_SCHEMA_VERSION,
  removeTokens,
  reorderClip,
  rippleDeleteClip,
  snapPoints,
  SNAP_TOLERANCE_MS,
  snapTime,
  splitCaption,
  splitClip,
  splitTokenAt,
  tightenPauses,
  trimClip,
  validateProject,
  type Caption,
  type Project, setLabels,
} from "../src";
import { projectFrom } from "./helpers";

// words w0..; short silences (< 200 ms) have no token, so a split between two words has a sliver to keep
const WORDS = ["we", "talk", "about", "money.", "Nobody", "told", "me", "this", "before", "I", "started,", "so", "here", "it", "is"];

function speech(n = 12, gapEvery = 4): Project {
  let t = 100;
  const words = WORDS.slice(0, n).map((text, i) => {
    t += i > 0 && i % gapEvery === 0 ? 700 : 30 + (i % 3) * 20; // some long pauses (tokens), some slivers
    const w = { text, startMs: t, endMs: t + 220 };
    t += 220;
    return w;
  });
  const tokens = buildTokens({ assetId: "a", words, durationMs: t + 100 });
  return createClip({ ...emptyProject(), tokens }, { id: "c0", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
}

const wordTimes = (p: Project) => {
  const tm = createTimeMap(p);
  return p.sequence.flatMap((c) => {
    const a = p.tokens.findIndex((t) => t.id === c.firstTokenId);
    const b = p.tokens.findIndex((t) => t.id === c.lastTokenId);
    const cut = new Set(c.removed);
    return p.tokens.slice(a, b + 1).filter((t) => t.kind === "word" && !cut.has(t.id)).map((t) => [t.id, tm.toTimeline(c.id, t.start, "start"), tm.toTimeline(c.id, t.end, "end")]);
  });
};
/** Session 21: for every surviving word with B-roll, which video it shows and at what moment of it. */
const wordBroll = (p: Project) => {
  const tm = createTimeMap(p);
  const spans = overlaySpans(p, tm);
  const out = new Map<string, string>();
  for (const c of p.sequence) {
    const a = p.tokens.findIndex((t) => t.id === c.firstTokenId);
    const b = p.tokens.findIndex((t) => t.id === c.lastTokenId);
    for (const t of p.tokens.slice(a, b + 1)) {
      if (t.kind !== "word" || c.removed.includes(t.id)) continue;
      const tl = tm.toTimeline(c.id, t.start, "start");
      const s = tl === null ? null : brollAt(spans, tl);
      if (s) out.set(`${c.id}|${t.id}`, `${s.assetId}@${s.srcStart + (tl! - s.start)}`);
    }
  }
  return out;
};
const wordKeys = (p: Project) => p.sequence.flatMap((c) => {
  const a = p.tokens.findIndex((t) => t.id === c.firstTokenId);
  const b = p.tokens.findIndex((t) => t.id === c.lastTokenId);
  return p.tokens.slice(a, b + 1).filter((t) => t.kind === "word" && !c.removed.includes(t.id)).map((t) => `${c.id}|${t.id}`);
});
const assetOf = (v: string | undefined) => v?.split("@")[0];
const capCore = (cs: Caption[]) => cs.map((c) => ({ text: c.text, ids: c.tokenIds, start: c.start, wordEnd: c.wordEnd, end: c.end }));
const rel = (p: Project, clipId: string) => {
  const tm = createTimeMap(p);
  const o = tm.clipStart(clipId);
  return deriveCaptions(p).filter((c) => c.clipId === clipId).map((c) => ({ ids: c.tokenIds, start: c.start - o, wordEnd: c.wordEnd - o, end: c.end - o }));
};

describe("splitClip", () => {
  it("moves nothing: same duration, same word times, same captions, between every pair of tokens", () => {
    const p = speech();
    const before = wordTimes(p);
    const caps = capCore(deriveCaptions(p));
    let done = 0;
    for (let k = 1; k < p.tokens.length; k++) {
      const r = splitClip(p, "c0", p.tokens[k]!.id, "c1");
      if (!r.changed) continue;
      done++;
      expect(validateProject(r.project)).toEqual([]);
      expect(r.project.sequence).toHaveLength(2);
      expect(createTimeMap(r.project).duration).toBe(createTimeMap(p).duration);
      expect(wordTimes(r.project)).toEqual(before);
      expect(captionSyncProblems(r.project)).toEqual([]);
      // a split at a caption start changes no caption at all
      const startsCaption = caps.some((c) => c.ids[0] === p.tokens[k]!.id);
      if (startsCaption) expect(capCore(deriveCaptions(r.project))).toEqual(caps);
    }
    expect(done).toBeGreaterThan(10);
  });

  it("inside a caption it splits the caption there first, like Enter, so nothing else changes", () => {
    const p = speech();
    const caps = deriveCaptions(p);
    const mid = caps.find((c) => c.tokenIds.length >= 3)!;
    const w = mid.tokenIds[1]!;
    const viaEnter = splitCaption(p, "c0", w).project;
    const r = splitClip(p, "c0", w, "c1");
    expect(r.changed).toBe(true);
    expect(capCore(deriveCaptions(r.project))).toEqual(capCore(deriveCaptions(viaEnter)));
  });

  it("keeps the sliver of silence between two words (spanStart / spanEnd), valid and exact", () => {
    const p = projectFrom([["w", 0, 100], ["w", 150, 250], ["w", 250, 400]]);
    const q = createClip(p, { id: "c0", firstTokenId: "t0", lastTokenId: "t2" });
    const r = splitClip(q, "c0", "t1", "c1");
    expect(r.changed).toBe(true);
    const [x, y] = r.project.sequence;
    expect(x!.spanEnd === 150 || y!.spanStart === 100).toBe(true);
    expect(createTimeMap(r.project).duration).toBe(400);
  });

  it("a split in front of a cut word that has a silence before it needs the other boundary, and is exact", () => {
    const q = createClip(projectFrom([["w", 0, 100], ["w", 150, 400], ["w", 400, 500]]), { id: "c0", firstTokenId: "t0", lastTokenId: "t2" });
    const p = removeTokens(q, "c0", ["t1"]);
    const r = splitClip(p, "c0", "t1", "c1");
    expect(r.note).toBeUndefined();
    expect(r.project.sequence[1]!.spanStart).toBe(100);
    expect(createTimeMap(r.project).duration).toBe(createTimeMap(p).duration);
    expect(wordTimes(r.project)).toEqual(wordTimes(p));
  });

  it("keeps cuts and shortened pauses with the clip they belong to", () => {
    let p = speech();
    const gap = p.tokens.find((t) => t.kind === "gap")!;
    p = tightenPauses(p, "c0", [gap.id]);
    p = removeTokens(p, "c0", [p.tokens[1]!.id, p.tokens[2]!.id]);
    const before = wordTimes(p);
    const last = p.tokens[p.tokens.length - 3]!;
    const r = splitClip(p, "c0", last.id, "c1");
    expect(r.changed).toBe(true);
    expect(wordTimes(r.project)).toEqual(before);
    expect(r.project.sequence[0]!.removed).toEqual([p.tokens[1]!.id, p.tokens[2]!.id]);
    expect(r.project.sequence[0]!.tightened).toEqual([gap.id]);
    expect(r.project.sequence[1]!.removed).toEqual([]);
  });

  it("a shortened pause in the second half stays with the second clip", () => {
    let p = speech();
    const gaps = p.tokens.filter((t) => t.kind === "gap");
    p = tightenPauses(p, "c0", [gaps[gaps.length - 1]!.id]);
    const before = wordTimes(p);
    const r = splitClip(p, "c0", p.tokens[2]!.id, "c1");
    expect(r.changed).toBe(true);
    expect(r.project.sequence[0]!.tightened).toBeUndefined();
    expect(r.project.sequence[1]!.tightened).toEqual([gaps[gaps.length - 1]!.id]);
    expect(wordTimes(r.project)).toEqual(before);
  });

  it("splits next to a cut word either exactly or not at all", () => {
    // A cut keeps up to 40 ms of fade INSIDE the cut word. If the split falls right on the cut's edge with no
    // silence to spare, that fade would belong to the other clip, so an exact split is impossible. Documented
    // limit: it is refused (project unchanged), never done inexactly.
    let done = 0;
    let refused = 0;
    for (const cutIdx of [1, 2, 3, 5, 6, 7]) {
      const p0 = speech();
      const p = removeTokens(p0, "c0", [p0.tokens[cutIdx]!.id]);
      const before = wordTimes(p);
      for (const at of [cutIdx, cutIdx + 1]) {
        const r = splitClip(p, "c0", p.tokens[at]!.id, "c1");
        if (r.changed) {
          done++;
          expect(wordTimes(r.project)).toEqual(before);
          expect(createTimeMap(r.project).duration).toBe(createTimeMap(p).duration);
          expect(validateProject(r.project)).toEqual([]);
        } else {
          refused++;
          expect(r.note).toBe("timing_would_change");
          expect(r.project).toBe(p);
        }
      }
    }
    expect(done).toBeGreaterThan(3);
    expect(refused).toBeGreaterThan(0);
  });

  it("splitting again and again, right to left and left to right, always succeeds and moves nothing", () => {
    for (const order of ["rtl", "ltr"]) {
      let p = speech();
      const before = wordTimes(p);
      const ids = p.tokens.map((t) => t.id).slice(1);
      let n = 0;
      let made = 0;
      for (const id of order === "rtl" ? ids.slice().reverse() : ids) {
        const owner = p.sequence.find((c) => {
          const a = p.tokens.findIndex((t) => t.id === c.firstTokenId);
          const b = p.tokens.findIndex((t) => t.id === c.lastTokenId);
          const k = p.tokens.findIndex((t) => t.id === id);
          return k > a && k <= b;
        });
        if (!owner) continue;
        const r = splitClip(p, owner.id, id, `s${n++}`);
        expect(r.note, `${order} at ${id}`).toBeUndefined();
        p = r.project;
        made++;
        expect(validateProject(p)).toEqual([]);
      }
      expect(made).toBe(ids.length);
      expect(wordTimes(p)).toEqual(before);
      expect(createTimeMap(p).duration).toBe(createTimeMap(speech()).duration);
    }
  });

  it("says why when it does nothing, and returns the same project", () => {
    let p = speech();
    expect(splitClip(p, "c0", p.tokens[0]!.id, "c1")).toMatchObject({ changed: false, note: "clip_start" });
    expect(splitClip(p, "nope", p.tokens[1]!.id, "c1").note).toBe("unknown_clip");
    expect(splitClip(p, "c0", "zzz", "c1").note).toBe("unknown_token");
    expect(splitClip(p, "c0", p.tokens[1]!.id, "c0").note).toBe("id_in_use");
    p = removeTokens(p, "c0", [p.tokens[2]!.id, p.tokens[3]!.id]);
    const r = splitClip(p, "c0", p.tokens[3]!.id, "c1");
    expect(r).toMatchObject({ changed: false, note: "between_cuts" });
    expect(r.project).toBe(p);
  });

  it("a split can be undone by the history like any edit: the old project is untouched", () => {
    const p = speech();
    const snapshot = JSON.stringify(p);
    splitClip(p, "c0", p.tokens[5]!.id, "c1");
    expect(JSON.stringify(p)).toBe(snapshot);
  });
});

describe("splitTokenAt (the S key)", () => {
  const p = projectFrom([["w", 0, 100], ["w", 100, 300], ["g", 300, 800], ["w", 800, 900]]);
  const q = createClip(p, { id: "c0", firstTokenId: "t0", lastTokenId: "t3" });
  it("picks the nearer edge of the token under the playhead", () => {
    expect(splitTokenAt(q, 130)).toEqual({ clipId: "c0", tokenId: "t1" }); // first half of t1: before it
    expect(splitTokenAt(q, 250)).toEqual({ clipId: "c0", tokenId: "t2" }); // second half: after it
    expect(splitTokenAt(q, 500)).toEqual({ clipId: "c0", tokenId: "t2" }); // first half of the pause
    expect(splitTokenAt(q, 700)).toEqual({ clipId: "c0", tokenId: "t3" });
  });
  it("is null where there is nothing to split", () => {
    expect(splitTokenAt(q, 0)).toBeNull();
    expect(splitTokenAt(q, 40)).toBeNull(); // nearer to the start of the first token
    expect(splitTokenAt(q, 900)).toBeNull(); // the end
    expect(splitTokenAt(q, 5000)).toBeNull();
  });
  it("works in the second clip of the sequence", () => {
    const two = splitClip(q, "c0", "t2", "c1").project;
    expect(splitTokenAt(two, 600)).toEqual({ clipId: "c1", tokenId: "t3" });
  });
});

describe("trimClip", () => {
  it("moves the start and the end, in and out", () => {
    const p = speech();
    const w = p.tokens.filter((t) => t.kind === "word");
    let r = trimClip(p, "c0", "start", w[3]!.id);
    expect(r.changed).toBe(true);
    expect(deriveCaptions(r.project)[0]!.tokenIds[0]).toBe(w[3]!.id);
    expect(captionSyncProblems(r.project)).toEqual([]);
    r = trimClip(r.project, "c0", "end", w[8]!.id);
    expect(r.project.sequence[0]!.lastTokenId).toBe(w[8]!.id);
    expect(deriveCaptions(r.project).flatMap((c) => c.tokenIds).at(-1)).toBe(w[8]!.id);
    r = trimClip(r.project, "c0", "start", w[0]!.id); // back out
    expect(r.project.sequence[0]!.firstTokenId).toBe(p.tokens[0]!.id === w[0]!.id ? w[0]!.id : w[0]!.id);
    expect(validateProject(r.project)).toEqual([]);
  });

  it("drops cuts outside the new range and clears the edge's span", () => {
    let p = speech();
    const w = p.tokens.filter((t) => t.kind === "word");
    p = removeTokens(p, "c0", [w[1]!.id, w[9]!.id]);
    const r = trimClip(p, "c0", "end", w[6]!.id);
    expect(r.project.sequence[0]!.removed).toEqual([w[1]!.id]);
    const s = splitClip(p, "c0", w[5]!.id, "c1").project;
    const t = trimClip(s, "c1", "start", w[4]!.id); // reaches back over the split: start edge span cleared
    expect(t.project.sequence[1]!.spanStart).toBeUndefined();
    expect(validateProject(t.project)).toEqual([]);
  });

  it("refuses: unknown token, other video, past the other edge, no change", () => {
    const p = speech();
    const w = p.tokens.filter((t) => t.kind === "word");
    expect(trimClip(p, "c0", "start", "zzz").note).toBe("unknown_token");
    expect(trimClip(p, "c0", "start", w[2]!.id).changed).toBe(true);
    const cut = trimClip(p, "c0", "end", w[2]!.id).project;
    expect(trimClip(cut, "c0", "start", w[5]!.id).note).toBe("crosses_edge");
    expect(trimClip(cut, "c0", "end", w[2]!.id).note).toBe("no_change");
    const two = { ...p, tokens: [...p.tokens, { id: "x", assetId: "b", kind: "word" as const, start: 0, end: 10, text: "x" }] };
    expect(trimClip(two, "c0", "end", "x").note).toBe("other_asset");
  });

  it("nearestTrimToken picks the token edge closest to where the handle was dropped", () => {
    const p = speech();
    const w = p.tokens.filter((t) => t.kind === "word");
    expect(nearestTrimToken(p, "c0", "start", w[3]!.start + 20)).toBe(w[3]!.id);
    expect(nearestTrimToken(p, "c0", "end", w[5]!.end - 15)).toBe(w[5]!.id);
    expect(nearestTrimToken(p, "nope", "end", 0)).toBeNull();
  });
});

describe("ripple delete and reorder", () => {
  const three = (): Project => {
    let p = speech(12);
    const w = p.tokens.filter((t) => t.kind === "word");
    p = splitClip(p, "c0", w[4]!.id, "c1").project;
    return splitClip(p, "c1", w[8]!.id, "c2").project;
  };

  it("deleting the middle clip moves the later clip left by exactly its length, captions unchanged", () => {
    const p = three();
    const tm = createTimeMap(p);
    const len = tm.clipEnd("c1") - tm.clipStart("c1");
    const r = rippleDeleteClip(p, "c1");
    expect(r.removedMs).toBe(len);
    const tm2 = createTimeMap(r.project);
    expect(tm2.clipStart("c2")).toBe(tm.clipStart("c2") - len);
    expect(rel(r.project, "c0")).toEqual(rel(p, "c0"));
    expect(rel(r.project, "c2")).toEqual(rel(p, "c2"));
    expect(captionSyncProblems(r.project)).toEqual([]);
  });

  it("reordering keeps every clip's captions exactly (relative to its clip), the total length, and word times", () => {
    const p = three();
    const r = reorderClip(p, "c0", 2);
    expect(r.project.sequence.map((c) => c.id)).toEqual(["c1", "c2", "c0"]);
    for (const id of ["c0", "c1", "c2"]) expect(rel(r.project, id)).toEqual(rel(p, id));
    expect(createTimeMap(r.project).duration).toBe(createTimeMap(p).duration);
    expect(captionSyncProblems(r.project)).toEqual([]);
    expect(reorderClip(p, "c0", 0)).toMatchObject({ changed: false, note: "no_change" });
    expect(reorderClip(p, "c0", 1).project.sequence.map((c) => c.id)).toEqual(["c1", "c0", "c2"]);
    expect(reorderClip(p, "c2", 0).project.sequence.map((c) => c.id)).toEqual(["c2", "c0", "c1"]);
    expect(() => reorderClip(p, "c0", 9)).toThrow();
  });

  it("dropIndex follows the middles of the other clips", () => {
    const p = three();
    const tm = createTimeMap(p);
    expect(dropIndex(p, "c0", 0)).toBe(0);
    expect(dropIndex(p, "c0", tm.duration)).toBe(2);
    expect(dropIndex(p, "c2", 0)).toBe(0);
    expect(dropIndex(p, "c1", tm.duration)).toBe(2);
  });
});

describe("export after timeline edits", () => {
  const planOf = (p: Project) => {
    const r = buildExportPlan(p);
    if (!r.ok) throw new Error(r.error);
    return r.plan;
  };
  it("a split changes nothing in the export: the same pieces, and the same captions where a caption starts", () => {
    const p = speech();
    const whole = planOf(p);
    const starts = new Set(deriveCaptions(p).map((c) => c.tokenIds[0]));
    let checked = 0;
    for (let k = 1; k < p.tokens.length; k++) {
      const r = splitClip(p, "c0", p.tokens[k]!.id, "c1");
      if (!r.changed) continue;
      const plan = planOf(r.project);
      expect(plan.segments).toEqual(whole.segments); // pieces that touch play straight through: one input, as before
      expect(plan.durationMs).toBe(whole.durationMs);
      if (starts.has(p.tokens[k]!.id)) expect(plan).toEqual(whole);
      checked++;
    }
    expect(checked).toBeGreaterThan(10);
  });

  it("reorder, trim and ripple delete give a plan that is the time map and the derived captions", () => {
    let p = speech();
    const w = p.tokens.filter((t) => t.kind === "word");
    p = splitClip(p, "c0", w[4]!.id, "c1").project;
    p = reorderClip(p, "c0", 1).project;
    p = trimClip(p, "c1", "end", w[2]!.id).project;
    p = splitClip(p, "c0", w[8]!.id, "c2").project;
    p = rippleDeleteClip(p, "c2").project;
    const plan = planOf(p);
    const tm = createTimeMap(p);
    expect(plan.durationMs).toBe(tm.duration);
    expect(plan.captions.map((c) => [c.start, c.end])).toEqual(deriveCaptions(p).map((c) => [c.start, c.end]));
    expect(plan.captions.map((c) => c.words.map((x) => x.text).join(" "))).toEqual(deriveCaptions(p).map((c) => c.text));
    expect(captionSyncProblems(p)).toEqual([]);
  });
});

describe("snapping", () => {
  it("snaps to clip edges, caption starts and the playhead, nearest first, ties to the earlier", () => {
    const p = splitClip(speech(), "c0", speech().tokens.filter((t) => t.kind === "word")[4]!.id, "c1").project;
    const tm = createTimeMap(p);
    const pts = snapPoints(p, { playheadMs: 777 });
    expect(snapTime(tm.clipEnd("c0") + 30, pts).ms).toBe(tm.clipEnd("c0"));
    expect(snapTime(777 + 50, pts).point?.kind).toBe("playhead");
    expect(snapTime(0, pts).point?.kind).toBe("zero");
    expect(snapTime(10_000_000, pts)).toEqual({ ms: 10_000_000, point: null });
    expect(snapTime(10, [{ ms: 0, kind: "zero" }, { ms: 20, kind: "playhead" }], 50).ms).toBe(0);
    expect(snapTime(1000 + SNAP_TOLERANCE_MS, [{ ms: 1000, kind: "playhead" }]).ms).toBe(1000);
    expect(snapTime(1000 + SNAP_TOLERANCE_MS + 1, [{ ms: 1000, kind: "playhead" }])).toEqual({ ms: 1000 + SNAP_TOLERANCE_MS + 1, point: null });
  });
  it("leaves out the clip being dragged", () => {
    const p = splitClip(speech(), "c0", speech().tokens.filter((t) => t.kind === "word")[4]!.id, "c1").project;
    expect(snapPoints(p, { excludeClipId: "c1" }).some((x) => x.clipId === "c1")).toBe(false);
  });
});

describe("clip span (spanStart / spanEnd)", () => {
  const base = () => createClip(projectFrom([["w", 100, 200], ["w", 260, 400], ["w", 430, 500]]), { id: "c0", firstTokenId: "t1", lastTokenId: "t1" });
  it("the time map plays exactly the span: each end separately", () => {
    const p = base();
    expect(createTimeMap(p).duration).toBe(140);
    const a = { ...p, sequence: [{ ...p.sequence[0]!, spanStart: 200 }] };
    expect(createTimeMap(a).duration).toBe(200);
    expect(createTimeMap(a).toTimeline("c0", 200)).toBe(0);
    const b = { ...p, sequence: [{ ...p.sequence[0]!, spanEnd: 430 }] };
    expect(createTimeMap(b).duration).toBe(170);
    const c = { ...p, sequence: [{ ...p.sequence[0]!, spanStart: 200, spanEnd: 430 }] };
    expect(createTimeMap(c).duration).toBe(230);
  });
  it("validation: spanStart may reach back to the previous token's end and no further, spanEnd forward to the next token's start", () => {
    const p = base();
    const ok = (o: object) => validateProject({ ...p, sequence: [{ ...p.sequence[0]!, ...o }] });
    expect(ok({ spanStart: 200, spanEnd: 430 })).toEqual([]);
    expect(ok({ spanStart: 199 }).length).toBe(1);
    expect(ok({ spanStart: 261 }).length).toBe(1); // would trim into the word
    expect(ok({ spanEnd: 431 }).length).toBe(1);
    expect(ok({ spanEnd: 399 }).length).toBe(1); // would trim into the word
    expect(ok({ spanStart: 260.5 }).length).toBeGreaterThan(0);
  });
});

describe("saved format", () => {
  it("round-trips spanStart / spanEnd and rejects bad ones", () => {
    const p = projectFrom([["w", 0, 100], ["w", 150, 250], ["w", 250, 400]]);
    const split = splitClip(createClip(p, { id: "c0", firstTokenId: "t0", lastTokenId: "t2" }), "c0", "t1", "c1").project;
    const doc = { schemaVersion: DOCUMENT_SCHEMA_VERSION, project: split };
    const parsed = parseDocument(JSON.parse(JSON.stringify(doc)));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.project.sequence).toEqual(split.sequence);
    const bad = JSON.parse(JSON.stringify(doc));
    bad.project.sequence[0].spanEnd = 1.5;
    expect(parseDocument(bad).ok).toBe(false);
    const wide = { ...split, sequence: split.sequence.map((c) => ({ ...c, spanStart: 0, spanEnd: 9999 })) };
    expect(validateProject(wide).length).toBeGreaterThan(0);
  });
});

// ---- the "Done when": captions stay locked after every operation -------------------------------

type Op =
  | { k: "split"; clip: number; tok: number }
  | { k: "trim"; clip: number; edge: "start" | "end"; tok: number }
  | { k: "delete"; clip: number }
  | { k: "reorder"; clip: number; to: number }
  | { k: "cut"; clip: number; tok: number }
  | { k: "tighten"; clip: number; tok: number }
  | { k: "speed"; clip: number; from: number; to: number }
  | { k: "label"; clip: number; to: number }
  | { k: "broll"; clip: number; tok: number; to: number; len: number; swap: boolean };

// Session 22: any speed, often the ends and normal; equal `from` and `to` is a steady speed, else a ramp.
const arbPct = fc.oneof(fc.integer({ min: 50, max: 200 }), fc.constantFrom(50, 100, 200));
const arbOp: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ k: fc.constant("split" as const), clip: fc.nat(9), tok: fc.nat(99) }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant("trim" as const), clip: fc.nat(9), edge: fc.constantFrom("start" as const, "end" as const), tok: fc.nat(99) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("delete" as const), clip: fc.nat(9) }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant("reorder" as const), clip: fc.nat(9), to: fc.nat(9) }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("cut" as const), clip: fc.nat(9), tok: fc.nat(99) }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("tighten" as const), clip: fc.nat(9), tok: fc.nat(99) }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("label" as const), clip: fc.nat(9), to: fc.nat(9) }) },
  { weight: 4, arbitrary: fc.record({ k: fc.constant("speed" as const), clip: fc.nat(9), from: arbPct, to: arbPct }) },
  { weight: 4, arbitrary: fc.record({ k: fc.constant("broll" as const), clip: fc.nat(9), tok: fc.nat(99), to: fc.nat(9), len: fc.nat(6), swap: fc.boolean() }) },
);

const arbSpeech = fc.record({
  speeds: fc.tuple(fc.tuple(arbPct, arbPct), fc.tuple(arbPct, arbPct)),
  words: fc.array(
    fc.record({ text: fc.constantFrom(...WORDS, "and", "but,", "Dr.", "Smith"), dur: fc.integer({ min: 60, max: 450 }), before: fc.oneof({ weight: 3, arbitrary: fc.integer({ min: 0, max: 150 }) }, { weight: 1, arbitrary: fc.integer({ min: 200, max: 900 }) }) }),
    { minLength: 4, maxLength: 24 },
  ),
  ops: fc.array(arbOp, { minLength: 1, maxLength: 10 }),
});

const shares = (p: Project, x: string, y: string): boolean => {
  const ids = (id: string) => {
    const c = p.sequence.find((z) => z.id === id)!;
    const a = p.tokens.findIndex((t) => t.id === c.firstTokenId);
    const b = p.tokens.findIndex((t) => t.id === c.lastTokenId);
    return new Set(p.tokens.slice(a, b + 1).map((t) => t.id));
  };
  const sx = ids(x);
  return [...ids(y)].some((t) => sx.has(t));
};

describe("property: captions stay locked after every operation", () => {
  const SCALE = Number(process.env.FC_SCALE ?? 1);
  it("random split / trim / delete / reorder / cut / shorten sequences", () => {
    const seen = { split: 0, trim: 0, delete: 0, reorder: 0, refused: 0, broll: 0, splitBroll: 0, speed: 0, splitSped: 0 };
    fc.assert(
      fc.property(arbSpeech, (s) => {
        let t = 50;
        const words = s.words.map((w) => {
          t += w.before;
          const out = { text: w.text, startMs: t, endMs: t + w.dur };
          t += w.dur;
          return out;
        });
        const tokens = buildTokens({ assetId: "a", words, durationMs: t + 50 });
        let p: Project = { ...emptyProject(), tokens };
        // two clips that do not overlap, so a caption flag set in one cannot change the other
        const mid = Math.floor(tokens.length / 2);
        p = createClip(p, { id: "c0", firstTokenId: tokens[0]!.id, lastTokenId: tokens[mid - 1]!.id });
        p = createClip(p, { id: "c1", firstTokenId: tokens[mid]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
        // Session 22: both clips start at a random speed, so every operation below runs on warped time too.
        s.speeds.forEach(([from, to], i) => { p = setClipSpeed(p, `c${i}`, from, to).project; });
        let n = 2;
        for (const op of s.ops) {
          if (p.sequence.length === 0) break;
          const clip = p.sequence[op.clip % p.sequence.length]!;
          const a = p.tokens.findIndex((x) => x.id === clip.firstTokenId);
          const b = p.tokens.findIndex((x) => x.id === clip.lastTokenId);
          const inClip = p.tokens[a + (("tok" in op ? op.tok : 0) % (b - a + 1))]!;
          const others = p.sequence.filter((c) => c.id !== clip.id);
          const tmBefore = createTimeMap(p);
          const durBefore = tmBefore.duration;
          const wordsBefore = wordTimes(p);
          let r: { project: Project; changed: boolean } = { project: p, changed: false };
          const labelsBefore = new Map(p.sequence.map((c) => [c.id, c.label]));
          const brollBefore = wordBroll(p);
          switch (op.k) {
            case "broll": {
              const last = p.tokens[Math.min(b, p.tokens.indexOf(inClip) + op.len)]!;
              r = op.swap
                ? swapClip(p, clip.id, `b${op.to}`, `o${n++}`)
                : addOverlay(p, { id: `o${n++}`, clipId: clip.id, firstTokenId: inClip.id, lastTokenId: last.id, assetId: `b${op.to}`, srcStartMs: op.to * 700 });
              if (r.changed) seen.broll++;
              // B-roll is picture only: words, timing and captions are exactly as they were
              expect(wordTimes(r.project)).toEqual(wordsBefore);
              expect(createTimeMap(r.project).duration).toBe(durBefore);
              for (const c of p.sequence) expect(rel(r.project, c.id)).toEqual(rel(p, c.id));
              break;
            }
            case "speed": {
              r = setClipSpeed(p, clip.id, op.from, op.to);
              if (r.changed) seen.speed++;
              // only this clip changes; every other keeps its captions, relative to its own start
              for (const o of others) if (!shares(p, o.id, clip.id)) expect(rel(r.project, o.id)).toEqual(rel(p, o.id));
              break;
            }
            case "label": {
              r = setLabels(p, { [clip.id]: ["Hook", "CTA", "", "Mine"][op.to % 4]! });
              for (const c of p.sequence) expect(rel(r.project, c.id)).toEqual(rel(p, c.id));
              break;
            }
            case "split": {
              const newId = `n${n}`;
              r = splitClip(p, clip.id, inClip.id, `n${n++}`);
              if (!r.changed) { seen.refused++; break; }
              seen.split++;
              if (clip.speed) seen.splitSped++;
              expect(createTimeMap(r.project).duration).toBe(durBefore); // nothing moved
              expect(wordTimes(r.project)).toEqual(wordsBefore);
              // every word keeps its B-roll, at the same moment of the B-roll video (a split changes nothing on screen)
              const second = r.project.sequence.find((c) => c.id === newId)!;
              const moved = new Map([...wordBroll(r.project)].map(([key, v]) => [key.startsWith(`${second.id}|`) ? `${clip.id}|${key.slice(second.id.length + 1)}` : key, v]));
              expect(moved).toEqual(brollBefore);
              if (brollBefore.size) seen.splitBroll++;
              for (const o of others) if (!shares(p, o.id, clip.id)) expect(rel(r.project, o.id)).toEqual(rel(p, o.id));
              break;
            }
            case "trim": {
              r = trimClip(p, clip.id, op.edge, p.tokens[(op.tok % p.tokens.length)]!.id);
              if (!r.changed) { seen.refused++; break; }
              seen.trim++;
              for (const o of others) expect(rel(r.project, o.id)).toEqual(rel(p, o.id));
              break;
            }
            case "delete": {
              const d = rippleDeleteClip(p, clip.id);
              r = d;
              seen.delete++;
              for (const o of others) expect(rel(r.project, o.id)).toEqual(rel(p, o.id));
              expect(createTimeMap(r.project).duration).toBe(durBefore - d.removedMs);
              break;
            }
            case "reorder": {
              r = reorderClip(p, clip.id, op.to % p.sequence.length);
              if (!r.changed) break;
              seen.reorder++;
              for (const c of p.sequence) expect(rel(r.project, c.id)).toEqual(rel(p, c.id));
              expect(createTimeMap(r.project).duration).toBe(durBefore);
              break;
            }
            case "cut":
              if (inClip.kind === "word") r = { project: removeTokens(p, clip.id, [inClip.id]), changed: true };
              break;
            case "tighten":
              if (inClip.kind === "gap") r = { project: tightenPauses(p, clip.id, [inClip.id]), changed: true };
              break;
          }
          p = r.project;
          // Session 18: a label stays on its clip through everything; a split gives both halves the same one
          for (const c of p.sequence) {
            if (op.k === "label" && c.id === clip.id) continue;
            expect(c.label).toBe(labelsBefore.has(c.id) ? labelsBefore.get(c.id) : labelsBefore.get(clip.id));
          }
          // Session 21: B-roll stays with its words. A reorder or a delete changes nothing inside another line, and no
          // edit of the timeline moves a word to other B-roll.
          if (op.k !== "broll" && op.k !== "split") {
            const after = wordBroll(p);
            const alive = new Set(wordKeys(p));
            for (const [key, v] of brollBefore) {
              if (!alive.has(key)) continue;
              if (op.k === "reorder" || op.k === "delete" || op.k === "label") expect(after.get(key)).toBe(v);
              else expect(assetOf(after.get(key))).toBe(assetOf(v));
            }
          }
          // whatever happened: the project is valid and captions are locked to the sound
          expect(validateProject(p)).toEqual([]);
          expect(captionSyncProblems(p)).toEqual([]);
        }
      }),
      { numRuns: Math.round(400 * SCALE) },
    );
    // the generator really exercised every operation
    expect(seen.split).toBeGreaterThan(20);
    expect(seen.trim).toBeGreaterThan(20);
    expect(seen.delete).toBeGreaterThan(5);
    expect(seen.reorder).toBeGreaterThan(20);
    expect(seen.broll).toBeGreaterThan(50);
    expect(seen.splitBroll).toBeGreaterThan(5);
    expect(seen.speed).toBeGreaterThan(50);
    expect(seen.splitSped).toBeGreaterThan(20);
  });
});
