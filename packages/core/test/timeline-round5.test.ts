import { describe, expect, it } from "vitest";
import * as C from "../src/index";
import * as T from "../src/timeline";

// Section 9, audit round 5.

const tok = (id: string, start: number, end: number, kind: "word" | "gap" = "word", extra: Partial<C.Token> = {}): C.Token => ({ id, assetId: "A", kind, start, end, text: kind === "word" ? id : "", ...extra });
const line = (tokens: C.Token[], clip: Partial<C.Clip> = {}): C.Project => ({
  tokens,
  sequence: [{ id: "c", assetId: "A", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id, removed: [], ...clip }],
  music: null,
  captionStyle: {},
  version: 0,
});
const split = (p: C.Project, at: string, id = "d") => {
  const r = T.splitClip(p, "c", at, id);
  expect(r.note).toBeUndefined();
  return r.project;
};
const joined = (p: C.Project) => {
  const r = T.joinClips(p, "c");
  expect(r.note).toBeUndefined();
  return r.project;
};
const shows = (p: C.Project) => C.brollSpans(p).map((s) => [s.assetId, s.start, s.end, s.srcStart]);
const broll = (p: C.Project, id: string, first: string, last: string) => C.addOverlay(p, { id, clipId: "c", firstTokenId: first, lastTokenId: last, assetId: id }).project;

describe("split after a nudged cut", () => {
  const p = line([tok("a", 0, 400), tok("p", 400, 3400, "gap"), tok("b", 3400, 3800)], { cutAt: { a: 1900 }, tightened: ["p"], reframe: { keys: [{ t: 0, x: 1000 }, { t: 3800, x: 8600 }] } });
  const crop = (q: C.Project, ms: number) => {
    const at = C.createTimeMap(q).toSource(ms)!;
    return C.pathAt(q.sequence.find((c) => c.id === at.clipId)!.reframe!.keys, at.srcMs);
  };

  it("keeps the crop moving over the nudged stretch", () => {
    const after = split(p, "p");
    for (const ms of [390, 1500, 1899]) expect(crop(after, ms)).toBe(crop(p, ms));
  });

  it("joins back when the nudge runs into a held pause", () => {
    const held = line([tok("a", 0, 400), tok("b", 400, 900), tok("h", 900, 1900, "gap", { hold: true })], { cutAt: { b: 1900 }, reframe: { keys: [{ t: 0, x: 1000 }, { t: 1900, x: 9000 }] } });
    joined(split(held, "h"));
  });
});

it("a split keeps a sound on a cut in a pause that went to the other line", () => {
  let p = line([tok("a", 0, 300), tok("z", 300, 340), tok("p", 340, 1500, "gap"), tok("b", 1500, 1900)], { removed: ["z"], tightened: ["p"] });
  p = C.addSfx(p, { builtin: "hit" }, [{ on: "cut", clipId: "c", wordId: "p" }]).project;
  const after = split(p, "p");
  expect(C.placeSfx(after).lost).toHaveLength(0);
  expect(C.placeSfx(after).placed.map((s) => s.atMs)).toEqual(C.placeSfx(p).placed.map((s) => s.atMs));
  expect(C.placeSfx(joined(after)).placed).toHaveLength(1);
});

describe("B-roll across a split", () => {
  it("leaves no hole between two pieces that met", () => {
    let p = line([tok("t0", 182, 382), tok("t1", 463, 556), tok("t2", 750, 974)], { removed: ["t1"] });
    p = broll(broll(p, "A1", "t0", "t0"), "B1", "t1", "t2");
    const after = split(p, "t1");
    expect(shows(after)).toEqual(shows(p));
    expect(shows(joined(after))).toEqual(shows(p));
  });

  it("covers a lead-in that has no token of its own line, and joins back", () => {
    let p = line([tok("t0", 408, 809), tok("t1", 943, 1384), tok("t2", 1384, 1718)], { removed: ["t1"], cutAt: { t0: 838 } });
    p = broll(broll(p, "A1", "t2", "t2"), "B1", "t0", "t1");
    const after = split(p, "t2");
    // The second line starts 40 ms before its first word, and the first line's piece showed there.
    expect(C.brollAt(C.brollSpans(after), 450)?.assetId).toBe("B1");
    expect(C.validateProject(after)).toEqual([]);
    expect(C.brollAt(C.brollSpans(joined(after)), 450)?.assetId).toBe("B1");
  });

  it("covers a tail that has no token of its own line", () => {
    let p = line([tok("t0", 62, 292), tok("t1", 292, 917, "gap"), tok("t2", 917, 1387), tok("t3", 1387, 1824), tok("t4", 1824, 2840, "gap")], { removed: ["t1", "t3"] });
    p = broll(p, "A1", "t4", "t4");
    const after = split(p, "t3");
    expect(shows(after)).toEqual(shows(p));
    expect(shows(joined(after))).toEqual(shows(p));
  });

  it("joins a fresh split although hidden B-roll sits on the cut words between", () => {
    let p = line([tok("t6", 2578, 2707), tok("t7", 2707, 3888, "gap"), tok("t8", 3888, 4333), tok("t9", 4333, 5196, "gap", { hold: true }), tok("t10", 5196, 5542)], { removed: ["t6", "t8"], tightened: ["t9"] });
    p = broll(broll(p, "A1", "t6", "t9"), "B1", "t10", "t10");
    const after = split(p, "t9");
    expect(shows(after)).toEqual(shows(p));
    expect(shows(joined(after))).toEqual(shows(p));
  });
});

it("splits at a pause that was marked shortened and was already short enough", () => {
  const p = line([tok("t0", 0, 279), tok("t1", 279, 529, "gap"), tok("t2", 529, 811)], { tightened: ["t1"] });
  const at = T.splitTokenAt(p, 150)!;
  const r = T.splitClip(p, at.clipId, at.tokenId, "d");
  expect(r.changed).toBe(true);
  expect(C.createTimeMap(r.project).duration).toBe(C.createTimeMap(p).duration);
});

it("leaves no sliver of a few ms between two cuts", () => {
  // The pause shortened after the cut word starts 5 ms after that cut's padding ends.
  const p = line([tok("a", 0, 300), tok("z", 300, 600), tok("y", 645, 646), tok("p", 646, 1646, "gap"), tok("b", 1646, 2000)], { removed: ["z", "y"], tightened: ["p"] });
  const lengths = C.createTimeMap(p).segments.map((s) => s.srcEnd - s.srcStart);
  expect(lengths.every((ms) => ms >= C.MIN_PIECE_MS)).toBe(true);
});
