// Section 12 audit, round 4.
import { describe, expect, it } from "vitest";
import * as C from "../src";
import { projectFrom } from "./helpers";

const clip = (id: string, a: number, b: number, extra: Partial<C.Clip> = {}): C.Clip => ({ id, assetId: "a1", firstTokenId: `t${a}`, lastTokenId: `t${b}`, removed: [], ...extra });
const cuts = (p: C.Project) => C.cutsOf(C.createTimeMap(p), p);
const edit = (p: C.Project, next: C.Project) => C.commit(C.createHistory(p), next).present;
const onCut = (p: C.Project, clipId: string, wordId: string) => C.addSfx(p, { builtin: "hit" }, [{ on: "cut", clipId, wordId }]).project;

// "w0 w1", a pause, a later line.
const pauseLine = (order: string[]): C.Project => {
  const base = projectFrom([["w", 0, 500], ["w", 500, 1000], ["g", 1000, 2000], ["w", 3000, 3500]]);
  const by = { P: clip("P", 2, 2), A: clip("A", 0, 1), B: clip("B", 3, 3) } as Record<string, C.Clip>;
  return { ...base, sequence: order.map((id) => by[id]!) };
};

describe("a sound keeps its cut", () => {
  it("when a pause-only line is moved to follow straight on, and away again", () => {
    const p = onCut(pauseLine(["P", "A", "B"]), "P", "t2");
    const joined = edit(p, C.reorderClip(p, "P", 1).project);
    expect(joined.sfx![0]!.anchor).toMatchObject({ clipId: "P", wordId: "t1" });
    expect(C.placeSfx(joined).lost).toEqual([]);
    const apart = edit(joined, C.reorderClip(joined, "P", 0).project);
    expect(apart.sfx![0]!.anchor).toMatchObject({ clipId: "P", wordId: "t2" });
    expect(C.placeSfx(apart).lost).toEqual([]);
  });

  it("when a line with no words has two cuts and stops following on", () => {
    const base = projectFrom([["w", 0, 500], ["g", 1000, 2000], ["w", 2000, 2500], ["g", 2500, 3500], ["w", 5000, 5500]]);
    const start: C.Project = { ...base, sequence: [clip("A", 0, 0, { spanEnd: 1000 }), clip("S", 1, 3, { removed: ["t2"], spanStart: 1000 }), clip("B", 4, 4)] };
    const first = cuts(start).find((c) => c.clipId === "S")!;
    const p = onCut(start, "S", first.anchor!);
    const next = edit(p, C.reorderClip(p, "A", 2).project);
    const now = cuts(next).find((c) => c.clipId === "S")!;
    expect(now.srcEnd).toBe(first.srcEnd);
    expect(next.sfx![0]!.anchor).toMatchObject({ wordId: now.anchor });
    expect(C.placeSfx(next).placed[0]!.atMs).toBe(now.at);
  });
});

describe("nudge to beat", () => {
  const two = (): C.Project => ({ ...projectFrom([["w", 0, 2000], ["g", 2000, 4000], ["w", 5000, 5500]]), sequence: [clip("A", 0, 1), clip("B", 2, 2)] });

  it.each([50, 60, 70, 90])("reaches every beat on a line slowed to %i%%", (pct) => {
    const p = C.setClipSpeed(two(), "A", pct).project;
    const c = cuts(p)[0]!;
    for (let off = 51; off <= 120; off++) {
      const r = C.nudgeCut(p, c.clipId, c.wordId, [c.at - off]);
      expect(r.changed).toBe(true);
      expect(Math.abs(r.beatMs! - (c.at - off))).toBeLessThanOrEqual(1);
      expect(cuts(edit(p, r.project))[0]!.at).toBe(r.beatMs);
    }
  });

  it("says there is no silence when the words touch", () => {
    const q: C.Project = { ...projectFrom([["w", 0, 500], ["w", 500, 1000], ["w", 3000, 3500]]), sequence: [clip("A", 0, 0), clip("B", 2, 2)] };
    const c = cuts(q)[0]!;
    const r = C.nudgeCut(q, c.clipId, c.wordId, [c.at + 300]);
    expect(r.note).toBe("no_room");
    expect(r.reason).toContain("There is no silence at this cut");
  });
});

describe("a line with every word cut", () => {
  it("plays nothing even when it is half of a split line", () => {
    const base: C.Project = { ...projectFrom([["w", 0, 500], ["w", 573, 1053], ["w", 1200, 1700], ["w", 1750, 2300]]), sequence: [clip("c", 0, 3)] };
    const p = C.splitClip(base, "c", "t2", "s").project;
    const q = C.removeTokens(p, "c", ["t0", "t1"]);
    expect(C.createTimeMap(q).segments.map((s) => s.clipId)).toEqual(["s"]);
  });
});

describe("B-roll on a silent line", () => {
  it("keeps showing the same stretch after the line is split", () => {
    const base: C.Project = { ...projectFrom([["g", 0, 1000], ["g", 1000, 2000], ["g", 2000, 3000], ["g", 3000, 4000]]), sequence: [clip("A", 0, 3)] };
    // B-roll that stops short of the line's end, on pauses only: what earlier splits and cuts leave behind.
    const p: C.Project = { ...base, overlays: [{ id: "b", clipId: "A", firstTokenId: "t0", lastTokenId: "t2", assetId: "v", srcStartMs: 0, fromStart: true }] };
    expect(C.validateProject(p)).toEqual([]);
    const total = (x: C.Project) => C.brollSpans(x).reduce((n, s) => n + s.end - s.start, 0);
    const split = C.splitClip(p, "A", "t1", "s");
    expect(split.changed).toBe(true);
    expect(total(split.project)).toBe(total(p));
  });
});

describe("filling every cut", () => {
  it("fills what room there is and says how many marks have none", () => {
    const words = Array.from({ length: 106 }, (_, i) => ["w", i * 1000, i * 1000 + 400] as ["w", number, number]);
    const p: C.Project = { ...projectFrom(words), sequence: words.map((_, i) => clip(`c${i}`, i, i)) };
    const all = cuts(p).map((c) => ({ on: "cut" as const, clipId: c.clipId, wordId: c.anchor! }));
    const r = C.addSfx(p, { builtin: "hit" }, all);
    expect(r).toMatchObject({ changed: true, note: "too_many", added: 100, left: 5 });
    expect(r.project.sfx).toHaveLength(100);
    expect(C.addSfx(r.project, { builtin: "hit" }, all.slice(100))).toMatchObject({ changed: false, note: "too_many" });
  });
});

describe("the command bar's effects", () => {
  const withTrack = (beats: number[], hits: number[]) => C.setMusicTriggers(C.setMusicTrack(pauseLine(["A", "B"]), "m"), { beats, hits });
  const run = (p: C.Project, effect: "pulse" | "shake" | "punch", on = true) => C.applyCommands(p, [{ op: "set_effect", effect, on, line: 1 }]);

  it("turns a zoom pulse on and off", () => {
    const on = run(withTrack([100], [200]), "pulse").project;
    expect(on.sequence[0]!.fx).toEqual({ punchOn: "beat" });
    expect(run(on, "pulse", false).project.sequence[0]!.fx).toBeUndefined();
  });

  it("follows the hits of a track with no steady beat, and says so", () => {
    const r = run(withTrack([], [200]), "shake");
    expect(r.project.sequence[0]!.fx).toEqual({ shake: "hit" });
    expect(r.outcomes[0]!.note).toContain("hits");
  });

  it("refuses when nothing would ever fire", () => {
    const r = run(withTrack([], []), "shake");
    expect(r.changed).toBe(false);
    expect(r.outcomes[0]!.why).toContain("nothing would fire");
  });
});
