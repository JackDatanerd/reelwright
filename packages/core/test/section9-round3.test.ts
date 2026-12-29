import { describe, expect, it } from "vitest";
import * as c from "../src";

const mk = (spec: Array<[string, number, number]>): c.Project => {
  const tokens: c.Token[] = spec.map(([id, start, end]) => ({ id, assetId: "a", start, end, ...(id.startsWith("g") ? { kind: "gap" as const } : { kind: "word" as const, text: id }) }));
  return c.createClip({ ...c.emptyProject(), tokens }, { id: "c0", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
};
const broll = (p: c.Project, first: string, last: string, id = "b") => c.addOverlay(p, { id, clipId: "c0", firstTokenId: first, lastTokenId: last, assetId: "B" }).project;
const split = (p: c.Project, at: string) => {
  const r = c.splitClip(p, "c0", at, "c1");
  expect(r.note).toBeUndefined();
  c.assertValidProject(r.project);
  return r.project;
};
const join = (p: c.Project) => { const r = c.joinClips(p, "c0"); expect(r.note).toBeUndefined(); return r.project; };
const heard = (p: c.Project) => c.createTimeMap(p).segments.map((s) => [s.srcStart, s.srcEnd]);

describe("split keeps B-roll where it showed", () => {
  const cases: Array<[string, c.Project, string]> = [
    ["over a leading pause", broll(mk([["g0", 0, 600], ["w0", 600, 1000], ["w1", 1000, 1500]]), "w0", "w1"), "w0"],
    ["over a trailing pause", broll(mk([["w0", 0, 400], ["w1", 400, 900], ["g0", 900, 1600]]), "w0", "w1"), "g0"],
    ["where two pieces meet across a pause", broll(broll(mk([["w0", 80, 549], ["g0", 549, 1021], ["w1", 1021, 1130], ["w2", 1130, 1463]]), "w0", "w0"), "w1", "w2", "b2"), "g0"],
  ];
  it.each(cases)("%s, and join brings it back", (_name, p, at) => {
    const s = split(p, at);
    expect(c.brollSpans(s)).toEqual(c.brollSpans(p));
    expect(c.brollSpans(join(s))).toEqual(c.brollSpans(p));
  });
  it("does not reveal B-roll whose words are cut", () => {
    let p = broll(mk([["w0", 0, 400], ["w1", 400, 900], ["g0", 900, 1600], ["w2", 1600, 2000]]), "g0", "w2");
    p = c.removeTokens(p, "c0", ["w2"]);
    expect(c.brollSpans(p)).toEqual([]);
    expect(c.brollSpans(split(p, "g0"))).toEqual([]);
  });
});

describe("split keeps a sound on its cut", () => {
  const sound = (p: c.Project, word: string) => c.addSfx(p, { builtin: "whoosh" }, [{ on: "cut", clipId: "c0", wordId: word }]).project;
  const times = (p: c.Project) => c.placeSfx(p).placed.map((x) => x.atMs);
  const base: Array<[string, number, number]> = [["w0", 0, 400], ["w1", 400, 900], ["g0", 900, 1600]];
  it("when a trailing pause becomes its own line, and after a join", () => {
    const p = sound(c.reuseClip(mk(base), "c0", "n").project, "w1");
    const s = split(p, "g0");
    expect(times(p)).toHaveLength(1);
    expect(times(s)).toEqual(times(p));
    expect(times(join(s))).toEqual(times(p));
  });
  it("when the split falls between the word and a cut in the middle", () => {
    const p = sound(c.removeTokens(mk([...base, ["w2", 1600, 2000], ["w3", 2000, 2500]]), "c0", ["w2"]), "w1");
    const s = split(p, "g0");
    expect(times(s)).toEqual(times(p));
    expect(times(join(s))).toEqual(times(p));
  });
  it("follows when the word it is named by is then cut", () => {
    const p = sound(c.reuseClip(mk(base), "c0", "n").project, "w1");
    const s = split(p, "g0");
    const after = c.reconcileCuts(s, c.removeTokens(s, "c0", ["w1"]));
    expect(c.placeSfx(after).lost).toEqual([]);
  });
});

it("a stretch is never played twice where a pause is restored beside a split", () => {
  const tighten = (p: c.Project) => ({ ...p, sequence: [{ ...p.sequence[0]!, tightened: ["g0"] }] });
  let p = split(tighten(mk([["w0", 0, 400], ["w1", 400, 600], ["g0", 600, 2000], ["w2", 2000, 2500]])), "g0");
  p = c.restorePause(c.removeTokens(p, "c0", ["w1"]), "c1", "g0");
  let q = split(tighten(mk([["w0", 0, 400], ["g0", 400, 2000], ["w1", 2000, 2300], ["w2", 2300, 2800]])), "w1");
  q = c.restorePause(c.removeTokens(q, "c1", ["w1"]), "c0", "g0");
  for (const project of [p, q]) {
    const spans = heard(project);
    for (let i = 0; i + 1 < spans.length; i++) expect(spans[i + 1]![0]).toBeGreaterThanOrEqual(spans[i]![1]!);
  }
});

it("framing keeps moving up to the end of a half that reaches into a cut", () => {
  let p = mk([["w0", 0, 400], ["w1", 400, 600], ["g0", 600, 1600], ["w2", 1600, 2000], ["w3", 2000, 2500]]);
  p = c.setReframeKey(c.setReframeKey(p, "c0", 500, 2000).project, "c0", 700, 8000).project;
  p = c.removeTokens(p, "c0", ["g0", "w2"]);
  const s = split(p, "g0");
  const x = (q: c.Project, t: number) => { const at = c.createTimeMap(q).toSource(t)!; return c.pathAt(q.sequence.find((k) => k.id === at.clipId)!.reframe!.keys, at.srcMs); };
  for (let t = 590; t < 640; t += 7) expect(Math.abs(x(s, t) - x(p, t))).toBeLessThanOrEqual(2);
});

it("a shake and a flash still running at a split carry over, and survive the export plan", () => {
  let p = mk([["w0", 0, 400], ["w1", 400, 1000], ["w2", 1000, 1600]]);
  p = c.setClipFx(p, "c0", { flash: "beat", shake: "beat" });
  p = { ...p, music: { assetId: "m", gainDb: 0, duck: { on: false, amountDb: 0 }, licence: "own", triggers: { beats: [350], hits: [] } } as unknown as c.MusicSettings };
  const s = c.splitClip(p, "c0", "w1", "c1").project;
  for (const t of [350, 399, 400, 450, 520, 600]) expect(c.fxAt(c.fxSpans(s), t)).toEqual(c.fxAt(c.fxSpans(p), t));
});

it("joins a line set to fit with one left unset when neither has a 9:16 crop", () => {
  const s = split(mk([["w0", 0, 400], ["w1", 400, 900]]), "w1");
  const p = { ...s, sequence: [{ ...s.sequence[0]!, reframeAt: { "1:1": "fit" as const } }, s.sequence[1]!] };
  expect(join(p).sequence[0]!.reframeAt).toEqual({ "1:1": "fit" });
});

it("an effect carried over a split is accepted by the export plan", () => {
  let p = mk([["w0", 0, 400], ["w1", 400, 1000], ["w2", 1000, 1600]]);
  p = c.setClipFx(p, "c0", { flash: "beat", shake: "beat" });
  p = { ...p, music: { ...({} as c.MusicSettings), triggers: { beats: [350], hits: [] } } };
  const s = c.splitClip(p, "c0", "w1", "c1").project;
  const spans = c.fxSpans(s);
  expect(spans[1]).toMatchObject({ shakeFrom: 350, flashFrom: 350 });
  const base = c.buildExportPlan(mk([["w0", 0, 400], ["w1", 400, 1000], ["w2", 1000, 1600]]));
  if (!base.ok) throw new Error("no plan");
  const parsed = c.parseExportPlan({ ...base.plan, fx: spans });
  expect(parsed.ok && parsed.plan.fx).toEqual(spans);
});

it("joins B-roll pieces that have only cut words between them", () => {
  let p = mk([["g0", 0, 354], ["w0", 354, 442], ["w1", 504, 619], ["w2", 1843, 2094]]);
  p = c.removeTokens(p, "c0", ["w0", "w1"]);
  p = broll(p, "w2", "w2");
  const s = split(p, "w0");
  expect(c.brollSpans(join(s))).toEqual(c.brollSpans(p));
});
