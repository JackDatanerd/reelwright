import { describe, expect, it } from "vitest";
import {
  faceChoices, hasSpeakerScores, parseFaceTrack, pathAt, pathYAt, planReframe, planSpeakerReframe, setReframeShot, speechOf, turnsOf, zoomAt,
  buildTokens, createClip, parseDocument, serializeDocument, framingKeys, linkTracks, type FaceBox, type FaceTrack, type Project, type Speech,
} from "../src";

// Invented tracks: faces where a meeting would put them, with the speaker model's scores made up to match who "talks".

const face = (x: number, y: number, v?: number, w = 80, h = 140): FaceBox => ({ x: x - w / 2, y: y - h / 2, w, h, s: 0.9, ...(v === undefined ? {} : { v }) });
/** Four tiles of a 2x2 meeting, in order: top left, top right, bottom left, bottom right. */
const GRID = [[250, 250], [750, 250], [250, 750], [750, 750]] as const;
const track = (frames: number, at: (t: number) => FaceBox[]): FaceTrack => ({
  v: 1, width: 1280, height: 720, durationMs: frames * 200, sampleMs: 200, detector: "test",
  frames: Array.from({ length: frames }, (_, i) => ({ t: i * 200, faces: at(i * 200) })),
});
const meeting = (who: (t: number) => number | null) => track(100, (t) => GRID.map(([x, y], i) => face(x, y, who(t) === i ? 30 : -15)));
const talk = (...turns: Array<[number, number, string]>): Speech[] => turns.flatMap(([from, to, speaker]) => {
  const out: Speech[] = [];
  for (let t = from; t < to; t += 400) out.push({ start: t, end: Math.min(to, t + 350), speaker });
  return out;
});
const seenAt = (keys: ReturnType<typeof planReframe>, t: number) => ({ x: pathAt(keys!, t), y: pathYAt(keys!, t), z: zoomAt(keys!, t) });
/** Whether the window at `t` holds this tile's face and no other. */
function alone(keys: NonNullable<ReturnType<typeof planReframe>>, t: number, tile: number): boolean {
  const { x, y, z } = seenAt(keys, t);
  if (z === 0) return false;
  const w = 0.3164 / (z / 100), h = 1 / (z / 100);
  const left = Math.min(1 - w, Math.max(0, x / 10000 - w / 2)), top = Math.min(1 - h, Math.max(0, y / 10000 - h / 2));
  const inside = GRID.map(([fx, fy]) => fx / 1000 > left && fx / 1000 < left + w && fy / 1000 > top && fy / 1000 < top + h);
  return inside[tile] === true && inside.filter(Boolean).length === 1;
}

describe("who is on screen", () => {
  const who = (t: number) => (t < 6000 ? 1 : t < 13000 ? 2 : 3);
  const speech = talk([0, 5800, "a"], [6000, 12800, "b"], [13000, 19800, "c"]);

  it("shows only the person talking, in a meeting of four, and cuts when another takes over", () => {
    const keys = planReframe(meeting(who), 1080, 1920, speech)!;
    for (const t of [500, 3000, 5400]) expect(alone(keys, t, 1), `at ${t}`).toBe(true);
    for (const t of [6500, 9000, 12400]) expect(alone(keys, t, 2), `at ${t}`).toBe(true);
    for (const t of [13500, 17000, 19500]) expect(alone(keys, t, 3), `at ${t}`).toBe(true);
    // A cut, not a pan: a millisecond apart on either side.
    const jumps = keys.filter((k, i) => i > 0 && k.t - keys[i - 1]!.t <= 1 && (k.x !== keys[i - 1]!.x || k.y !== keys[i - 1]!.y));
    expect(jumps).toHaveLength(2);
    expect(Math.abs(jumps[0]!.t - 5800)).toBeLessThanOrEqual(300);
  });

  it("is not moved by a short 'yes' from someone else", () => {
    const t = meeting((ms) => (ms >= 5000 && ms < 5600 ? 3 : 0));
    const keys = planReframe(t, 1080, 1920, talk([0, 5000, "a"], [5000, 5600, "b"], [5600, 19800, "a"]))!;
    for (const ms of [1000, 5300, 9000]) expect(alone(keys, ms, 0), `at ${ms}`).toBe(true);
  });

  it("shows everyone when nobody in the picture is talking (a voice from off screen)", () => {
    const keys = planReframe(meeting(() => null), 1080, 1920, talk([0, 19800, "a"]))!;
    for (const ms of [500, 8000, 19000]) expect(zoomAt(keys, ms)).toBe(0);
  });

  it("follows the faces alone when there is no transcript, and when the transcriber could not tell voices apart", () => {
    for (const s of [[], talk([0, 19800, "a"])]) {
      const keys = planReframe(meeting((ms) => (ms < 10000 ? 0 : 3)), 1080, 1920, s)!;
      expect(alone(keys, 4000, 0)).toBe(true);
      expect(alone(keys, 16000, 3)).toBe(true);
    }
  });

  it("shows the whole picture while there is no face at all (a shared screen)", () => {
    const t = track(100, (ms) => (ms >= 8000 && ms < 14000 ? [] : GRID.map(([x, y], i) => face(x, y, i === 0 ? 30 : -15))));
    const keys = planReframe(t, 1080, 1920, talk([0, 19800, "a"]))!;
    expect(zoomAt(keys, 11000)).toBe(0);
    expect(alone(keys, 4000, 0)).toBe(true);
    expect(alone(keys, 17000, 0)).toBe(true);
  });

  it("leaves a single speaker at the plain size", () => {
    const keys = planReframe(track(50, () => [face(600, 400, 30)]), 1080, 1920, talk([0, 9800, "a"]))!;
    expect(keys.every((k) => k.z === undefined)).toBe(true);
    expect(Math.abs(pathAt(keys, 5000) - 6000)).toBeLessThan(600);
  });

  it("works as before on a track made without the speaker model", () => {
    const t = track(50, () => [face(300, 400), face(700, 400)]);
    expect(hasSpeakerScores(t)).toBe(false);
    expect(planReframe(t)!.every((k) => k.z === undefined)).toBe(true);
  });

  it("keeps keys in order and within bounds over a restless hour-shaped track", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    const t = track(3000, () => GRID.filter(() => rand() > 0.3).map(([x, y]) => face(x + rand() * 40 - 20, y + rand() * 40 - 20, rand() > 0.7 ? 20 : -20)));
    const r = planSpeakerReframe(t, talk([0, 600000, "a"]))!;
    expect(r.keys.every((k, i) => (i === 0 || k.t > r.keys[i - 1]!.t) && k.x >= 0 && k.x <= 10000 && (k.z === undefined || k.z === 0 || (k.z >= 100 && k.z <= 300)))).toBe(true);
    expect(r.shots.slice(0, -1).filter((s) => s.end - s.start < 600).length).toBeLessThan(r.shots.length / 4);
  });

  it("joins words into turns by voice", () => {
    expect(turnsOf(talk([0, 800, "a"], [1000, 1800, "a"], [2000, 2400, "b"])).map((t) => t.speaker)).toEqual(["a", "b"]);
  });
  it("tracks each face separately", () => {
    expect(linkTracks(meeting(() => 0).frames, 0.5)).toHaveLength(4);
  });
  it("refuses a speaking score out of range", () => {
    expect(parseFaceTrack(track(1, () => [face(500, 500, 101)])).ok).toBe(false);
    expect(parseFaceTrack(track(1, () => [face(500, 500, -100)])).ok).toBe(true);
  });
});

describe("choosing by hand", () => {
  const project = (): Project => {
    const tokens = buildTokens({ assetId: "v", words: [{ text: "one", startMs: 0, endMs: 500, speaker: "a" }, { text: "two", startMs: 9500, endMs: 10000, speaker: "b" }] });
    return createClip({ tokens, sequence: [], music: null, captionStyle: {}, version: 0 }, { id: "c", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
  };
  const keysOf = (p: Project) => framingKeys(p.sequence[0]!, "9:16")!;

  it("keeps the voices with the words, through a save", () => {
    const p = project();
    const back = parseDocument(serializeDocument(p));
    expect(back.ok && speechOf(back.project, "v").map((s) => s.speaker)).toEqual(["a", "b"]);
  });

  it("lists the faces at a moment, row by row, each with a framing of its own", () => {
    const list = faceChoices(meeting(() => 0), 1000);
    expect(list.map((f) => [f.box.x > 500, f.box.y > 500])).toEqual([[false, false], [true, false], [false, true], [true, true]]);
    expect(list.every((f) => f.z >= 150)).toBe(true);
  });

  it("shows the chosen face from that moment to the next cut, and saves", () => {
    let r = setReframeShot(project(), "c", 4000, { x: 2500, y: 2500, z: 200 });
    expect(r.changed).toBe(true);
    let keys = keysOf(r.project);
    expect(zoomAt(keys, 2000)).toBe(0); // the whole picture before, as it was
    expect([pathAt(keys, 4000), zoomAt(keys, 4000), zoomAt(keys, 9000)]).toEqual([2500, 200, 200]);
    // A second choice later: the first stays up to it.
    r = setReframeShot(r.project, "c", 7000, { x: 7500, z: 250 });
    keys = keysOf(r.project);
    expect([pathAt(keys, 6999), zoomAt(keys, 6999), pathAt(keys, 7000), zoomAt(keys, 7000)]).toEqual([2500, 200, 7500, 250]);
    // Choosing again just after the cut changes that shot, not from that instant.
    r = setReframeShot(r.project, "c", 7300, { x: 5000, z: 0 });
    keys = keysOf(r.project);
    expect([zoomAt(keys, 7000), zoomAt(keys, 9900), zoomAt(keys, 5000)]).toEqual([0, 0, 200]);
    expect(parseDocument(serializeDocument(r.project)).ok).toBe(true);
  });
});
