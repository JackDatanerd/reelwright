import { describe, expect, it } from "vitest";
import {
  addSfx, createClip, createTimeMap, cutsOf, coverAt, coverTime, joinClips, removeTokens, reuseClip, rippleDeleteClip,
  setClipSpeed, setPublish, splitClip, splitTokenAt, takenClipIds, trimClip, validateProject, type Project,
} from "../src";
import { projectFrom } from "./helpers";

// word, word, pause, word, word, word
const base = (): Project => createClip(projectFrom([["w", 0, 300], ["w", 350, 700], ["g", 700, 1600], ["w", 1600, 1900], ["w", 2000, 2300], ["w", 2400, 2700]]), { id: "clip-1", firstTokenId: "t0", lastTokenId: "t5" });
const halves = () => splitClip(base(), "clip-1", "t3", "clip-2").project;
const framed = (p: Project, a: Array<{ t: number; x: number }>, b: Array<{ t: number; x: number }>): Project =>
  ({ ...p, sequence: [{ ...p.sequence[0]!, reframe: { keys: a } }, { ...p.sequence[1]!, reframe: { keys: b } }] });

describe("join keeps what each line showed", () => {
  it("refuses two framings, whether or not the second starts where the first's last key is", () => {
    for (const t of [1600, 2000]) {
      const p = framed(halves(), [{ t: 0, x: 2000 }, { t: 1600, x: 2000 }], [{ t, x: 8000 }]);
      expect(joinClips(p, "clip-1")).toMatchObject({ changed: false, note: "different_framing" });
    }
  });
  it("joins two halves that still follow one path", () => {
    const whole = { ...base(), sequence: [{ ...base().sequence[0]!, reframe: { keys: [{ t: 0, x: 1000 }, { t: 2700, x: 9000 }] } }] };
    const r = joinClips(splitClip(whole, "clip-1", "t3", "clip-2").project, "clip-1");
    expect(r.changed).toBe(true);
    expect(validateProject(r.project)).toEqual([]);
  });
  it("cuts back hidden B-roll instead of throwing", () => {
    let p: Project = { ...base(), overlays: [{ id: "br-1", clipId: "clip-1", firstTokenId: "t3", lastTokenId: "t4", assetId: "b", srcStartMs: 0 }] };
    p = trimClip(p, "clip-1", "end", "t2").project;
    p = reuseClip(p, "clip-1", "clip-2").project;
    p = trimClip(p, "clip-2", "end", "t5").project;
    p = trimClip(p, "clip-2", "start", "t3").project;
    const r = joinClips(p, "clip-1");
    expect(r.changed).toBe(true);
    expect(validateProject(r.project)).toEqual([]);
    expect(r.project.overlays).toHaveLength(1);
  });
});

describe("join after a split at the end of an opening pause", () => {
  it("does not say B-roll would move when it would not", () => {
    let p = createClip(projectFrom([["w", 93, 395], ["g", 395, 854], ["w", 854, 921], ["w", 921, 1069], ["w", 1213, 1700], ["w", 1801, 1896]]), { id: "c", firstTokenId: "t1", lastTokenId: "t5" });
    p = { ...p, overlays: [{ id: "br-1", clipId: "c", firstTokenId: "t2", lastTokenId: "t3", assetId: "v", srcStartMs: 0 }] };
    const r = joinClips(splitClip(p, "c", "t2", "n").project, "c");
    expect(r.changed).toBe(true);
    expect(r.project.overlays).toEqual(p.overlays);
  });
});

describe("new lines start clean", () => {
  it("never takes an id that a removed line's sound still points to", () => {
    let p = removeTokens(base(), "clip-1", ["t3"]);
    const word = cutsOf(createTimeMap(p), p)[0]!.wordId!;
    p = reuseClip(p, "clip-1", "clip-2").project;
    p = addSfx(p, { builtin: "hit" }, [{ on: "cut", clipId: "clip-2", wordId: word }]).project;
    p = rippleDeleteClip(p, "clip-2").project;
    expect(takenClipIds(p).has("clip-2")).toBe(true);
  });
});

describe("split", () => {
  it("does not make a line with nothing in it", () => {
    const head = removeTokens(base(), "clip-1", ["t0"]);
    expect(splitTokenAt(head, 0)).toBeNull();
    expect(splitClip(head, "clip-1", "t1", "n")).toMatchObject({ changed: false, note: "empty_half" });
    const tail = removeTokens(base(), "clip-1", ["t4", "t5"]);
    expect(splitTokenAt(tail, createTimeMap(tail).duration - 1)).toBeNull();
    expect(splitClip(tail, "clip-1", "t4", "n")).toMatchObject({ changed: false, note: "empty_half" });
  });
  it("takes the cover with the half that shows it", () => {
    let p = reuseClip(base(), "clip-1", "clip-2").project;
    const tm = createTimeMap(p);
    p = setPublish(p, { cover: coverAt(tm, tm.clipStart("clip-2") + 2100)! });
    const s = splitClip(p, "clip-2", "t3", "clip-3").project;
    expect(s.publish!.cover!.clipId).toBe("clip-3");
    expect(coverTime(createTimeMap(s), s.publish!.cover!)).toBe(coverTime(tm, p.publish!.cover!));
  });
});

describe("speed", () => {
  it("setting the same constant speed again after a trim is not an edit", () => {
    const p = trimClip(setClipSpeed(base(), "clip-1", 150).project, "clip-1", "start", "t1").project;
    expect(setClipSpeed(p, "clip-1", 150)).toMatchObject({ changed: false, note: "no_change" });
  });
});
