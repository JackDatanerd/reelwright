import { describe, expect, it } from "vitest";
import * as C from "../src";
import { speech } from "./speech";

const cuts = (p: C.Project) => C.cutsOf(C.createTimeMap(p), p);
const ids = (p: C.Project) => p.tokens.map((t) => t.id);
const music = (p: C.Project) => C.setMusicTrack(p, "m");
const after = (p: C.Project, next: C.Project) => C.commit(C.createHistory(p), next).present;

describe("nudge to beat never reports a cut that is not there", () => {
  it("beside a split half that reaches into a shortened pause", () => {
    for (const pause of [400, 700, 1500]) {
      let p = speech(["one", pause, "two"]);
      const [, gap, two] = ids(p);
      p = { ...p, sequence: [{ ...p.sequence[0]!, tightened: [gap!] }] };
      p = C.splitClip(p, "c1", two!, "c2").project;
      const c = cuts(p)[0]!;
      for (let beat = c.at - 600; beat <= c.at + 900; beat += 3) {
        const r = C.nudgeCut(p, c.clipId, c.wordId, [beat]);
        if (r.changed) expect(cuts(r.project).map((x) => x.at)).toContain(beat);
      }
    }
  });

  it("where the speed changes across the cut", () => {
    let p = speech(["hello", 900, "again"]);
    const gap = ids(p)[1]!;
    p = C.splitClip(p, "c1", gap, "c2").project;
    p = music(C.setClipSpeed(C.removeTokens(p, "c2", [gap]), "c2", 150).project);
    const c = cuts(p)[0]!;
    const segs = C.createTimeMap(p).segments;
    const beat = c.at + (segs[1]!.srcStart - segs[0]!.srcEnd);
    const r = C.nudgeCut(p, c.clipId, c.wordId, [beat]);
    expect(r.changed).toBe(false);
    expect(r.reason).toMatch(/no cut left/);
    expect(C.suggestBeatCuts(p, [beat]).suggestions).toEqual([]);
  });
});

describe("splitting a line leaves B-roll and sounds as they were", () => {
  const broll = (p: C.Project, i: number) => C.addOverlay(p, { id: "br-1", clipId: "c1", firstTokenId: ids(p)[i]!, lastTokenId: ids(p)[i]!, assetId: "v" }).project;
  it.each([["a trailing pause", ["hello", "there", 900], 1, 2], ["a leading pause", [900, "hello", "there"], 1, 1]] as const)("B-roll stays over %s", (_name, spec, on, at) => {
    const p = broll(speech([...spec]), on);
    const q = C.splitClip(p, "c1", ids(p)[at]!, "c2").project;
    expect(C.brollSpans(q)).toEqual(C.brollSpans(p));
    // and joining puts it back into one piece
    expect(C.joinClips(q, "c1").changed).toBe(true);
  });

  it("a sound on a cut survives when the new half has no word before that cut", () => {
    let p = speech(["one", 700, "um", "two"]);
    p = C.removeTokens(p, "c1", [ids(p)[2]!]);
    const c = cuts(p)[0]!;
    p = C.addSfx(p, { builtin: "hit" }, [{ on: "cut", clipId: c.clipId, wordId: c.wordId! }]).project;
    const q = after(p, C.splitClip(p, "c1", ids(p)[1]!, "c2").project);
    expect(C.placeSfx(q).lost).toEqual([]);
    expect(C.placeSfx(q).placed.map((x) => x.atMs)).toEqual(C.placeSfx(p).placed.map((x) => x.atMs));
    const back = after(q, C.joinClips(q, "c1").project);
    expect(C.placeSfx(back).placed.map((x) => x.atMs)).toEqual(C.placeSfx(p).placed.map((x) => x.atMs));
  });

  it("a cut after a bare pause takes a sound", () => {
    let p = speech([900, "um", "two"]);
    p = C.removeTokens(p, "c1", [ids(p)[1]!]);
    const c = cuts(p)[0]!;
    expect(c.wordId).toBe(ids(p)[0]);
    const q = C.addSfx(p, { builtin: "hit" }, [{ on: "cut", clipId: c.clipId, wordId: c.wordId! }]).project;
    expect(C.placeSfx(q).lost).toEqual([]);
  });
});

describe("whip-pan around a line with every word cut", () => {
  const three = () => {
    let p = speech(["one", 500, "two", 500, "three"]);
    const t = ids(p);
    p = C.splitClip(p, "c1", t[2]!, "c2").project;
    p = C.splitClip(p, "c2", t[4]!, "c3").project;
    return C.removeTokens(p, "c2", [t[2]!, t[3]!]);
  };
  it("whips out as well as in, past the empty line", () => {
    const spans = C.fxSpans(C.setClipFx(three(), "c3", { whip: true }));
    const at = spans[2]!.start;
    expect(C.fxAt(spans, at - 20).dx).toBeLessThan(0);
    expect(C.fxAt(spans, at + 20).dx).toBeGreaterThan(0);
  });
  it("an empty line's own whip does nothing, and nothing whips at the start of the video", () => {
    expect(C.fxSpans(C.setClipFx(three(), "c2", { whip: true })).some((s) => s.whip)).toBe(false);
    const p = C.removeTokens(three(), "c1", ids(three()).slice(0, 2));
    expect(C.fxAt(C.fxSpans(C.setClipFx(p, "c3", { whip: true })), 0).dx).toBe(0);
  });
});

describe("beats", () => {
  const b = [0, 500, 1000, 1500, 2000, 2500, 3000];
  it("loops the last beat of the track too", () => {
    expect(C.loopRange(b, 3200, "beat", 10_000)).toEqual({ start: 3000, end: 3500 });
    expect(C.loopRange(b, 2100, "four", 10_000)).toEqual({ start: 2000, end: 3500 });
  });
  it("counts bars from the beat the person chose", () => {
    expect(C.loopRange(b, 1600, "four", 10_000, 1)).toEqual({ start: 500, end: 2500 });
    const p = C.setMusicBar(music(speech(["a"])), 5);
    expect(p.music!.bar).toBe(1);
    expect(C.setMusicTempo(p, "double").music!.bar).toBeUndefined();
  });
  it("moves with the start point and repeats", () => {
    expect(C.timelineBeats([100, 600, 1100], 500, null)).toEqual([100, 600]);
    expect(C.timelineBeats([100, 600, 1100], 500, 1500).slice(0, 5)).toEqual([100, 600, 1100, 1600, 2100]);
  });
  it("saves, plans and reloads the start point and repeat", () => {
    let p = C.setMusicTriggers(music(speech(["a", "b"])), { beats: [100], hits: [] });
    p = C.setMusicTiming(p, { startMs: 2500, loop: true });
    expect(p.music!.triggers).toBeUndefined();
    const levelled = C.setMusicLevels(p, { gainDb: -20 });
    expect(levelled.music).toMatchObject({ startMs: 2500, loop: true, gainDb: -20 });
    const doc = C.parseDocument(JSON.parse(JSON.stringify(C.serializeDocument(levelled))));
    expect(doc.ok && doc.project.music).toEqual(levelled.music);
    const plan = C.buildExportPlan(levelled);
    if (!plan.ok) throw new Error("no plan");
    const back = C.parseExportPlan(JSON.parse(JSON.stringify(plan.plan)));
    expect(back.ok && back.plan.music).toMatchObject({ startMs: 2500, loop: true });
    expect(C.setMusicTrack(levelled, "other").music).toMatchObject({ loop: true });
    expect(C.setMusicTrack(levelled, "other").music!.startMs).toBeUndefined();
  });
});

describe("an uploaded sound's hit point belongs to the file", () => {
  it("changes every use of it, and leaves the levels alone", () => {
    let p = speech(["a", "b"]);
    p = C.addSfx(p, { assetId: "s", licence: "cc0", hitMs: 100 }, [{ on: "start" }]).project;
    p = C.addSfx(p, { assetId: "s", licence: "cc0", hitMs: 100 }, [{ on: "beat", atMs: 200 }]).project;
    p = C.updateSfx(p, p.sfx![0]!.id, { hitMs: 250 }).project;
    expect(p.sfx!.map((s) => s.hitMs)).toEqual([250, 250]);
  });
});

describe("B-roll that ran out", () => {
  it("is not counted as on screen", () => {
    const span = { assetId: "v", start: 0, end: 5000, srcStart: 1000 };
    expect(C.seenBroll([span], () => 3000)).toEqual([{ ...span, end: 2000 }]);
    expect(C.seenBroll([span], () => null)).toEqual([span]);
  });
});
