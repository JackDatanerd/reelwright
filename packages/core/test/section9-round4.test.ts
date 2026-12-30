import { describe, expect, it } from "vitest";
import * as c from "../src";

type Spec = [id: string, start: number, end: number, gap?: "gap"];
const project = (spec: Spec[]): c.Project => {
  const tokens: c.Token[] = spec.map(([id, start, end, gap]) => ({ id, assetId: "a", start, end, ...(gap ? { kind: "gap" as const } : { kind: "word" as const, text: id }) }));
  return c.createClip({ ...c.emptyProject(), tokens }, { id: "c0", firstTokenId: tokens[0]!.id, lastTokenId: tokens.at(-1)!.id });
};
const played = (p: c.Project) => c.createTimeMap(p).segments.map((s) => `${s.clipId}[${s.srcStart},${s.srcEnd}]`).join(" ");
const length = (p: c.Project, id: string) => { const tm = c.createTimeMap(p); return tm.clipEnd(id) - tm.clipStart(id); };
const tighten = (p: c.Project, id: string): c.Project => ({ ...p, sequence: [{ ...p.sequence[0]!, tightened: [id] }] });
const nudge = (p: c.Project, clipId: string, wordId: string, by: number) => {
  const at = c.cutsOf(c.createTimeMap(p), p).find((x) => x.clipId === clipId && x.wordId === wordId)!.at;
  const r = c.nudgeCut(p, clipId, wordId, [at + by]);
  expect(r.changed).toBe(true);
  return r.project;
};

const talk = () => project([["one", 0, 400], ["two", 400, 900], ["p", 900, 2400, "gap"], ["three", 2400, 2900], ["four", 2900, 3400]]);

describe("a nudged cut and the line that follows it", () => {
  it("never plays a pause twice once the pause is brought back", () => {
    const split = c.splitClip(talk(), "c0", "p", "c1").project;
    const cut = c.removeTokens(split, "c1", ["p"]);
    const moved = nudge(cut, "c0", "two", 600);
    expect(played(moved)).toBe("c0[0,1500] c1[2360,3400]");
    const back = c.restoreTokens(moved, "c1", ["p"]);
    expect(played(back)).toBe("c0[0,900] c1[900,3400]");
    // The nudge is only held back: cut the pause again and it is there.
    expect(played(c.removeTokens(back, "c1", ["p"]))).toBe(played(moved));
  });
});

describe("trimming a nudged line", () => {
  const nudged = () => {
    const short = c.trimClip(talk(), "c0", "end", "two").project;
    return nudge(c.reuseClip(short, "c0", "c9").project, "c0", "two", 300);
  };
  it("extends into the pause to all of it, not just to the nudge", () => {
    const r = c.trimClip(nudged(), "c0", "end", "p");
    expect(r.changed).toBe(true);
    expect(length(r.project, "c0")).toBe(2400);
    expect(r.project.sequence[0]!.cutAt).toBeUndefined();
  });
  it("keeps the nudge when only the start moves", () => {
    const r = c.trimClip(nudged(), "c0", "start", "two");
    expect(r.project.sequence[0]!.cutAt).toEqual(nudged().sequence[0]!.cutAt);
  });
});

describe("trimming inward never makes a line longer", () => {
  it("does not leave a shortened pause alone on the line", () => {
    const p = tighten(project([["one", 0, 400], ["two", 400, 900], ["p", 900, 2900, "gap"]]), "p");
    const token = c.dragTrimToken(p, "c0", "start", 800);
    const after = token ? c.trimClip(p, "c0", "start", token).project : p;
    expect(length(after, "c0")).toBeLessThanOrEqual(length(p, "c0"));
  });
});

describe("a cut word at the end of a line", () => {
  it("jumps to the end of the line, not back to its start", () => {
    const p = c.removeTokens(project([["one", 0, 400], ["two", 400, 9000], ["um", 9100, 9400]]), "c0", ["um"]);
    const tm = c.createTimeMap(p);
    expect(c.timelineOfSource(tm, "c0", 9100)).toBe(tm.duration - 1);
  });
});

describe("splitting at the playhead", () => {
  it("offers no split that would only be refused after the last word", () => {
    const p = tighten(project([["one", 0, 400], ["two", 500, 900], ["p", 900, 2400, "gap"]]), "p");
    const at = c.splitTokenAt(p, 800);
    if (at) expect(c.splitClip(p, at.clipId, at.tokenId, "x").changed).toBe(true);
  });
});

describe("speed", () => {
  it("is refused when it would leave a project that cannot be saved", () => {
    const base = project(Array.from({ length: 50_000 }, (_, i): Spec => [`t${i}`, i * 100, i * 100 + 90]));
    let left = c.DOCUMENT_LIMITS.maxBytes - 2 - c.documentBytes(base);
    const tokens = base.tokens.map((t) => {
      const more = Math.max(0, Math.min(left, c.MAX_WORD_CHARS - t.text!.length));
      left -= more;
      return more ? { ...t, text: t.text! + "w".repeat(more) } : t;
    });
    const full = { ...base, tokens };
    expect(c.fitsDocument(full)).toBe(true);
    expect(c.setClipSpeed(full, "c0", 150)).toMatchObject({ changed: false, note: "project_full" });
  }, 60_000);
});

describe("splitting under B-roll between words a millisecond apart", () => {
  it("leaves no gap in what the B-roll covers", () => {
    const base = project([["one", 0, 500], ["two", 1000, 1500], ["three", 1501, 2000]]);
    const p = c.addOverlay(base, { id: "br", clipId: "c0", firstTokenId: "one", lastTokenId: "three", assetId: "b", srcStartMs: 0 }).project;
    const after = c.splitClip(p, "c0", "three", "c1").project;
    expect(c.brollSpans(after)).toEqual(c.brollSpans(p));
  });
});
