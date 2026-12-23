import { describe, expect, it } from "vitest";
import {
  DOCUMENT_SCHEMA_VERSION, MAX_OVERLAYS, addOverlay, brollAt, brollSpans, buildExportPlan, createClip, createTimeMap, documentAssetIds, duplicateClip,
  overlaySpans, pacingPieces, pacingReport, parseDocument, parseExportPlan, planAssetIds, removeOverlay, removeTokens, reorderClip, restoreTokens, rippleDeleteClip, splitClip,
  swapClip, updateOverlay, validateProject, type Project,
} from "../src";
import { projectFrom } from "./helpers";

/** Silence 0-100, then words t1..t6 of 300 ms with 100 ms between, then silence. Two lines: t0-t3 and t4-t7. */
const speech = (): Project => {
  const spec: Array<["w" | "g", number, number]> = [["g", 0, 250]];
  for (let i = 0; i < 6; i++) spec.push(["w", 300 + i * 400, 600 + i * 400]);
  spec.push(["g", 2600, 3000]);
  let p = projectFrom(spec);
  p = createClip(p, { id: "c0", firstTokenId: "t0", lastTokenId: "t3" });
  return createClip(p, { id: "c1", firstTokenId: "t4", lastTokenId: "t7" });
};
const add = (p: Project, first: string, last: string, clipId = "c0", id = "o1", assetId = "b1") => {
  const r = addOverlay(p, { id, clipId, firstTokenId: first, lastTokenId: last, assetId });
  expect(r.note).toBeUndefined();
  return r.project;
};
const times = (p: Project) => overlaySpans(p).map((s) => [s.id, s.start, s.end, s.srcStart]);

describe("where B-roll shows", () => {
  it("runs from its first word to its last", () => {
    const p = add(speech(), "t2", "t2");
    const tm = createTimeMap(p);
    expect(times(p)).toEqual([["o1", tm.toTimeline("c0", 700), tm.toTimeline("c0", 1000, "end"), 0]]);
  });
  it("reaches the line's start and end when it holds the first and last words", () => {
    const p = add(speech(), "t1", "t3");
    const tm = createTimeMap(p);
    expect(times(p)).toEqual([["o1", 0, tm.clipEnd("c0"), 0]]);
  });
  it("swap clip covers exactly the line and replaces what was on it", () => {
    const r = swapClip(add(speech(), "t2", "t2"), "c0", "b2", "o2");
    const tm = createTimeMap(r.project);
    expect(r.project.overlays).toHaveLength(1);
    expect(overlaySpans(r.project)).toEqual([{ id: "o2", clipId: "c0", assetId: "b2", start: 0, end: tm.clipEnd("c0"), srcStart: 0 }]);
  });
  it("neighbouring words meet, with no flash of the voice's picture between", () => {
    const p = add(add(speech(), "t1", "t1"), "t2", "t2", "c0", "o2", "b2");
    const [a, b] = overlaySpans(p);
    expect(a!.end).toBe(b!.start);
  });
  it("plays straight through a cut word, is hidden when all its words are cut, and comes back", () => {
    let p = add(speech(), "t1", "t3");
    p = removeTokens(p, "c0", ["t2"]);
    expect(times(p)).toEqual([["o1", 0, createTimeMap(p).clipEnd("c0"), 0]]);
    let q = add(speech(), "t2", "t2");
    q = removeTokens(q, "c0", ["t2"]);
    expect(overlaySpans(q)).toEqual([]);
    expect(validateProject(q)).toEqual([]);
    expect(overlaySpans(restoreTokens(q, "c0", ["t2"]))).toHaveLength(1);
  });
  it("moves with its line when the lines are reordered", () => {
    const p = add(speech(), "t2", "t2");
    const moved = reorderClip(p, "c0", 1).project;
    const [before] = overlaySpans(p);
    const [after] = overlaySpans(moved);
    expect(after!.start - createTimeMap(moved).clipStart("c0")).toBe(before!.start);
    expect(after!.end - after!.start).toBe(before!.end - before!.start);
  });
  it("covers a silent shot with no words at all", () => {
    let p = projectFrom([["g", 0, 2000]]);
    p = createClip(p, { id: "c0", firstTokenId: "t0", lastTokenId: "t0" });
    expect(times(swapClip(p, "c0", "b1", "o1").project)).toEqual([["o1", 0, 2000, 0]]);
  });
  it("brollAt: the start is in, the end is out", () => {
    const spans = [{ assetId: "a", start: 10, end: 20, srcStart: 0 }];
    expect([9, 10, 19, 20].map((t) => brollAt(spans, t) !== null)).toEqual([false, true, true, false]);
  });
});

describe("editing B-roll", () => {
  it("refuses other words' overlap, words of another line, and an unknown line", () => {
    const p = add(speech(), "t1", "t2");
    expect(addOverlay(p, { id: "x", clipId: "c0", firstTokenId: "t2", lastTokenId: "t3", assetId: "b" }).note).toBe("taken");
    expect(addOverlay(p, { id: "x", clipId: "c0", firstTokenId: "t3", lastTokenId: "t4", assetId: "b" }).note).toBe("unknown_token");
    expect(addOverlay(p, { id: "x", clipId: "zz", firstTokenId: "t3", lastTokenId: "t3", assetId: "b" }).note).toBe("unknown_clip");
  });
  it("sets the start in the video and the framing, and removes", () => {
    const p = add(speech(), "t1", "t2");
    const r = updateOverlay(p, "o1", { srcStartMs: 1500.4, fit: true });
    expect(overlaySpans(r.project)[0]).toMatchObject({ srcStart: 1500, fit: true });
    expect(updateOverlay(r.project, "o1", { fit: true }).changed).toBe(false);
    const gone = removeOverlay(r.project, "o1");
    expect("overlays" in gone.project).toBe(false);
  });
  it("a split through B-roll makes two pieces that carry on, and the export sees one", () => {
    const p = updateOverlay(add(speech(), "t1", "t3"), "o1", { srcStartMs: 500 }).project;
    const r = splitClip(p, "c0", "t2", "n1");
    expect(r.changed).toBe(true);
    const spans = overlaySpans(r.project);
    expect(spans.map((s) => s.clipId)).toEqual(["c0", "n1"]);
    expect(spans[1]!.srcStart).toBe(500 + spans[1]!.start - spans[0]!.start);
    expect(brollSpans(r.project)).toEqual(brollSpans(p));
  });
  it("deleting a line deletes its B-roll; a copy of a line gets its own", () => {
    const p = add(speech(), "t1", "t2");
    expect(rippleDeleteClip(p, "c0").project.overlays).toBeUndefined();
    const copy = duplicateClip(p, "c0", "c9");
    expect(copy.overlays!.map((o) => o.clipId)).toEqual(["c0", "c9"]);
    expect(validateProject(copy)).toEqual([]);
  });
  it("holds no more than the limit, also through a split", () => {
    let p = speech();
    p = add(p, "t1", "t3");
    const filler = Array.from({ length: MAX_OVERLAYS - 1 }, (_, i) => ({ id: `f${i}`, clipId: `x${i}`, firstTokenId: "t4", lastTokenId: "t4", assetId: "b1", srcStartMs: 0 }));
    for (const f of filler) p = { ...p, sequence: [...p.sequence, { ...p.sequence[1]!, id: f.clipId }] };
    p = { ...p, overlays: [...p.overlays!, ...filler] };
    expect(validateProject(p)).toEqual([]);
    expect(addOverlay(p, { id: "y", clipId: "c1", firstTokenId: "t5", lastTokenId: "t5", assetId: "b" }).note).toBe("too_many");
    expect(splitClip(p, "c0", "t2", "n1")).toMatchObject({ changed: false, note: "broll_full" });
  });
});

describe("saved form and export plan", () => {
  const doc = (p: Project) => JSON.parse(JSON.stringify({ schemaVersion: DOCUMENT_SCHEMA_VERSION, project: p }));
  it("round-trips, names its videos, and refuses nonsense", () => {
    const p = updateOverlay(add(speech(), "t1", "t2"), "o1", { fit: true }).project;
    const parsed = parseDocument(doc(p));
    expect(parsed.ok && parsed.project.overlays).toEqual(p.overlays);
    expect(documentAssetIds(p)).toContain("b1");
    for (const change of [{ clipId: "zz" }, { firstTokenId: "t9" }, { lastTokenId: "t99" }, { srcStartMs: -1 }, { srcStartMs: 1.5 }, { assetId: "" }, { fit: "yes" }]) {
      const d = doc(p);
      Object.assign(d.project.overlays[0], change);
      expect(parseDocument(d).ok, JSON.stringify(change)).toBe(false);
    }
    const twice = doc(p);
    twice.project.overlays.push({ ...twice.project.overlays[0], id: "o2" });
    expect(parseDocument(twice).ok).toBe(false);
  });
  it("the plan carries the spans; captions, sound and segments are as without B-roll", () => {
    const plain = speech();
    const p = add(plain, "t2", "t2");
    const a = buildExportPlan(plain);
    const b = buildExportPlan(p);
    if (!a.ok || !b.ok) throw new Error("no plan");
    const { broll, ...rest } = b.plan;
    expect(rest).toEqual(a.plan);
    expect(broll).toEqual(brollSpans(p));
    expect(planAssetIds(b.plan)).toEqual(["a1", "b1"]);
    const parsed = parseExportPlan(JSON.parse(JSON.stringify(b.plan)));
    expect(parsed.ok && parsed.plan.broll).toEqual(broll);
    for (const change of [{ end: 99_999_999 }, { start: -1 }, { end: 0 }, { assetId: 3 }, { srcStart: 0.5 }]) {
      const bad = JSON.parse(JSON.stringify(b.plan));
      Object.assign(bad.broll[0], change);
      expect(parseExportPlan(bad).ok, JSON.stringify(change)).toBe(false);
    }
  });
});

describe("pacing", () => {
  const piece = { clipId: "c0", tlStart: 0, tlEnd: 12_000, centre: 5000 };
  it("B-roll starting and ending each count as a new shot", () => {
    const spans = [{ assetId: "b", start: 4000, end: 8000, srcStart: 0 }];
    expect(pacingReport([piece]).longShots).toHaveLength(1);
    const r = pacingReport(pacingPieces([piece], spans));
    expect([r.shots, r.longShots.length, r.totalMs]).toEqual([3, 0, 12_000]);
  });
  it("one piece of B-roll across a jump cut is one shot", () => {
    const pieces = [{ ...piece, tlEnd: 3000 }, { ...piece, tlStart: 3000 }];
    expect(pacingReport(pacingPieces(pieces, [{ assetId: "b", start: 0, end: 12_000, srcStart: 0 }])).shots).toBe(1);
  });
});
