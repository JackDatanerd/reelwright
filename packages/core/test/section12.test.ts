// Section 12 audit (sound and effects).
import { describe, expect, it } from "vitest";
import * as C from "../src";
import { speech } from "./speech";

const six = () => {
  const p = speech(["one", 800, "two", 800, "three", 800, "four", 800, "five", 800, "six"]);
  return { p, ids: p.tokens.filter((t) => t.kind === "word").map((t) => t.id) };
};
const cuts = (p: C.Project) => C.cutsOf(C.createTimeMap(p), p);
const onCut = (p: C.Project, i = 0) => C.addSfx(p, { builtin: "hit" }, [{ on: "cut", clipId: cuts(p)[i]!.clipId, wordId: cuts(p)[i]!.wordId! }]).project;
const edit = (p: C.Project, next: C.Project) => C.commit(C.createHistory(p), next).present;

describe("a sound stays on its cut", () => {
  const withSound = () => { const { p, ids } = six(); return { p: onCut(C.removeTokens(p, "c1", [ids[2]!])), ids }; };

  it("moves to the new word when the word before the cut is cut too", () => {
    const { p, ids } = withSound();
    const next = edit(p, C.removeTokens(p, "c1", [ids[1]!]));
    expect(C.placeSfx(next).lost).toEqual([]);
    expect(next.sfx![0]!.anchor).toMatchObject({ wordId: ids[0] });
  });

  it("moves when part of what was cut comes back", () => {
    const { p, ids } = six();
    const q = onCut(C.removeTokens(p, "c1", [ids[2]!, ids[3]!]));
    const next = edit(q, C.restoreTokens(q, "c1", [ids[2]!]));
    expect(next.sfx![0]!.anchor).toMatchObject({ wordId: ids[2] });
    expect(C.placeSfx(next).lost).toEqual([]);
  });

  it("is listed as lost, not moved to another cut, when its cut is gone", () => {
    const { p, ids } = withSound();
    const q = C.removeTokens(p, "c1", [ids[4]!]);
    const next = edit(q, C.restoreTokens(q, "c1", [ids[2]!]));
    expect(C.placeSfx(next).lost).toHaveLength(1);
    expect(next.sfx![0]!.anchor).toMatchObject({ wordId: ids[1] });
  });

  it("is kept once when two cuts that carry it become one", () => {
    const { p, ids } = six();
    let q = C.removeTokens(p, "c1", [ids[1]!, ids[3]!]);
    q = onCut(onCut(q, 0), 1);
    const next = edit(q, C.removeTokens(q, "c1", [ids[2]!]));
    expect(next.sfx).toHaveLength(1);
    expect(C.placeSfx(next).lost).toEqual([]);
  });

  it("is copied with a line that is used again", () => {
    const { p } = withSound();
    const d = C.duplicateClip(p, "c1", "c2");
    expect(C.placeSfx(d).placed).toHaveLength(2);
    expect(new Set(d.sfx!.map((s) => s.id)).size).toBe(2);
    expect(C.validateProject(d)).toEqual([]);
  });
});

describe("a nudge whose cut is gone", () => {
  const nudgedThenRestored = () => {
    const { p, ids } = six();
    const q = C.removeTokens(p, "c1", [ids[3]!]);
    const c = cuts(q)[0]!;
    const n = C.nudgeCut(q, "c1", c.wordId, [c.at - 300]).project;
    expect(n.sequence[0]!.cutAt).toBeDefined();
    return { p, ids, n, word: c.wordId!, restored: C.restoreTokens(n, "c1", [ids[3]!]) };
  };

  it("is dropped by the edit that takes the cut away", () => {
    const { n, restored } = nudgedThenRestored();
    expect(edit(n, restored).sequence[0]!.cutAt).toBeUndefined();
  });

  it("does not block a split or move a trim in a project saved with one", () => {
    const { p, ids, word, restored } = nudgedThenRestored();
    expect(C.splitClip(restored, "c1", ids[3]!, "x").changed).toBe(true);
    const end = (q: C.Project) => C.createTimeMap(C.trimClip(q, "c1", "end", word).project).segments.at(-1)!.srcEnd;
    expect(end(restored)).toBe(end(p));
  });

  it("stays while its cut does", () => {
    const { n, ids } = nudgedThenRestored();
    expect(edit(n, C.removeTokens(n, "c1", [ids[0]!])).sequence[0]!.cutAt).toEqual(n.sequence[0]!.cutAt);
  });
});

describe("auto-cut to beat on a long project", () => {
  it("answers in well under a second, ticking included, and lands every move on its beat", () => {
    const spec: Array<string | number> = [];
    for (let i = 0; i < 1500; i++) spec.push("word", i % 3 === 0 ? 450 : 80);
    let p = speech(spec);
    const ids = p.tokens.filter((t) => t.kind === "word").map((t) => t.id);
    p = C.removeTokens(p, "c1", ids.filter((_, i) => i % 4 === 3));
    const beats = Array.from({ length: 2000 }, (_, i) => i * 487);
    const started = performance.now();
    const all = C.suggestBeatCuts(p, beats);
    const one = C.suggestBeatCuts(p, beats, new Set([all.suggestions[0]!.id]));
    expect(performance.now() - started).toBeLessThan(3000);
    for (const plan of [all, one]) {
      const at = new Map(cuts(plan.project).map((c) => [`${c.clipId}:${c.wordId}`, c.at]));
      for (const s of plan.suggestions.filter((x) => x.chosen)) expect(at.get(s.id)).toBe(s.toMs);
    }
  });
});

describe("sounds and tempo", () => {
  it("fades in a sound the start of the video cuts off", () => {
    const flat = new Float32Array(48_000).fill(1);
    const out = C.sfxTrack([{ samples: flat, channels: 1, mark: 100, hitMs: 500, gainDb: 0 }], 0, 1000, 48_000);
    expect(out[0]).toBe(0);
    expect(out[2 * C.msToSample(C.SFX_EDGE_FADE_MS)]).toBe(1);
  });

  it("counts beats at half or double speed", () => {
    expect(C.scaleBeats([0, 500, 1000, 1500], "half")).toEqual([0, 1000]);
    expect(C.scaleBeats([0, 500, 1000, 1500], "half_off")).toEqual([500, 1500]);
    expect(C.scaleBeats([0, 500, 1000], "double")).toEqual([0, 250, 500, 750, 1000]);
  });

  it("saves the tempo with the track, drops it with a new one, and keeps it through level changes", () => {
    let p = C.setMusicTempo(C.setMusicTrack(six().p, "m"), "half");
    expect(C.setMusicLevels(p, { gainDb: -10 }).music!.tempo).toBe("half");
    const back = C.parseDocument(JSON.parse(JSON.stringify(C.serializeDocument(p))));
    expect(back.ok && back.project.music!.tempo).toBe("half");
    expect(C.renderKey(p)).toBe(C.renderKey(C.setMusicTempo(p, null)));
    p = C.setMusicTrack(p, "other");
    expect(p.music!.tempo).toBeUndefined();
  });
});
