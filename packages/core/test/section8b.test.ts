import { describe, expect, it } from "vitest";
import {
  addSfx, addTranscript, buildTokens, commit, createHistory, deleteClip, emptyProject, moveLineToStart, openingLines, parseDocument,
  redo, reuseClip, saveProblem, serializeDocument, setPublish, undo, unknownFields, type Project,
} from "../src";

const toks = (asset: string, words = ["so", "this"]) =>
  buildTokens({ assetId: asset, words: words.map((text, i) => ({ text, startMs: i * 900, endMs: i * 900 + 300 })), durationMs: words.length * 900 + 800 });
const base = (): Project => addTranscript(emptyProject(), "A", toks("A")).project;
const full = (): Project => {
  let p = base();
  for (let i = 1; i < 500; i++) p = reuseClip(p, "clip-A", `r${i}`).project;
  return p;
};

describe("undo never leads to a project that cannot be saved", () => {
  const tooBig = addTranscript(full(), "B", toks("B"), { verify: false }).project;
  const fits = deleteClip(full(), "r1");

  it("stays put when the step behind no longer fits", () => {
    const h = { ...createHistory(fits), past: [tooBig] };
    expect(undo(h)).toBe(h);
  });
  it("does the same for redo", () => {
    const h = { ...createHistory(fits), future: [tooBig] };
    expect(redo(h)).toBe(h);
  });
  it("still undoes out of a project that was already too big", () => {
    const h = commit(createHistory(fits), tooBig);
    expect(saveProblem(undo(h).present)).toBeNull();
  });
});

describe("changes from a moving control are one undo step", () => {
  const titled = (p: Project, title: string) => setPublish(p, { title });
  const at = (ms: number) => ({ key: "level", at: ms });

  it("joins changes that follow closely", () => {
    let h = createHistory(base());
    for (let i = 1; i <= 5; i++) h = commit(h, titled(h.present, `t${i}`), at(i * 100));
    expect(h.past).toHaveLength(1);
    expect(undo(h).present.publish).toBeUndefined();
  });
  it("starts a new step after a pause, another control, a plain edit or an undo", () => {
    let h = commit(createHistory(base()), titled(base(), "a"), at(0));
    h = commit(h, titled(h.present, "b"), at(5000));
    h = commit(h, titled(h.present, "c"), { key: "other", at: 5001 });
    h = commit(h, titled(h.present, "d"));
    h = commit(h, titled(h.present, "e"), { key: "other", at: 5002 });
    expect(h.past).toHaveLength(5);
    h = redo(undo(h));
    expect(commit(h, titled(h.present, "f"), { key: "other", at: 5003 }).past).toHaveLength(6);
  });
});

describe("fields from a newer version are named, wherever they are", () => {
  const doc = (): any => JSON.parse(JSON.stringify(serializeDocument({
    ...base(), music: { assetId: "M", gainDb: -12, duck: { on: true, amountDb: 8 }, triggers: { beats: [1], hits: [2] } },
    audio: { loudness: true, denoise: false }, publish: { title: "t", caption: "", hashtags: [], cover: { clipId: "clip-A", assetId: "A", srcMs: 1 } },
    brand: { colors: { text: "#ffffff" }, endCard: { lines: ["a"], ms: 2000 } },
    overlays: [{ id: "o", clipId: "clip-A", firstTokenId: "A-w0", lastTokenId: "A-w1", assetId: "V", srcStartMs: 0 }],
    sfx: [{ id: "s", builtin: "hit", hitMs: 0, anchor: { on: "start" }, gainDb: -6 }],
  })));

  it("accepts a current document", () => {
    expect(unknownFields(doc())).toEqual([]);
  });
  it.each<[string, (p: any) => void]>([
    ["music.x", (p) => { p.music.x = 1; }],
    ["music.duck.x", (p) => { p.music.duck.x = 1; }],
    ["music.triggers.x", (p) => { p.music.triggers.x = 1; }],
    ["music.tempo=triple", (p) => { p.music.tempo = "triple"; }],
    ["audio.x", (p) => { p.audio.x = 1; }],
    ["publish.x", (p) => { p.publish.x = 1; }],
    ["publish.cover.x", (p) => { p.publish.cover.x = 1; }],
    ["brand.x", (p) => { p.brand.x = 1; }],
    ["brand.colors.x", (p) => { p.brand.colors.x = 1; }],
    ["brand.endCard.x", (p) => { p.brand.endCard.x = 1; }],
    ["overlays.x", (p) => { p.overlays[0].x = 1; }],
    ["sfx.x", (p) => { p.sfx[0].x = 1; }],
    ["sfx.anchor.x", (p) => { p.sfx[0].anchor.x = 1; }],
    ["sfx.builtin=boom", (p) => { p.sfx[0].builtin = "boom"; }],
    ["sfx.anchor.on=end", (p) => { p.sfx[0].anchor.on = "end"; }],
    ["sequence.fx.x", (p) => { p.sequence[0].fx = { x: 1 }; }],
    ["sequence.fx.shake=bar", (p) => { p.sequence[0].fx = { shake: "bar" }; }],
    ["sequence.speed.x", (p) => { p.sequence[0].speed = [{ t: 0, pct: 100, x: 1 }]; }],
    ["sequence.reframe.keys.q", (p) => { p.sequence[0].reframe = { keys: [{ t: 0, x: 1, q: 1 }] }; }],
    ["sequence.reframeAt.16:9", (p) => { p.sequence[0].reframeAt = { "16:9": "fit" }; }],
    ["tokens.kind=laugh", (p) => { p.tokens[0].kind = "laugh"; }],
  ])("%s", (name, change) => {
    const d = doc();
    change(d.project);
    expect(unknownFields(d)).toEqual([name]);
  });
  it("knows a newer schema", () => {
    expect(unknownFields({ ...doc(), schemaVersion: 2 })).toEqual(["schemaVersion"]);
  });
});

describe("small ones", () => {
  it("does not take a licence of characters that cannot be stored", () => {
    const r = addSfx(base(), { assetId: "S", licence: "\u0000\ud800", hitMs: 0 }, [{ on: "start" }]);
    expect(r).toMatchObject({ changed: false, note: "licence_needed" });
    const ok = addSfx(base(), { assetId: "S", licence: "CC0\u0000", hitMs: 0 }, [{ on: "start" }]);
    expect(parseDocument(JSON.parse(JSON.stringify(serializeDocument(ok.project)))).ok).toBe(true);
    expect(ok.project.sfx![0]!.licence).toBe("CC0");
  });
  it("moving the opening line again changes nothing", () => {
    const words = ["so", "this", "is.", "the", "best", "trick.", "watch", "now."];
    const start = addTranscript(emptyProject(), "A", toks("A", words)).project;
    const moved = moveLineToStart(start, openingLines(start).at(-1)!);
    expect(moved.changed).toBe(true);
    const line = openingLines(moved.project).find((l) => l.clipId === moved.project.sequence[0]!.id)!;
    const again = moveLineToStart(moved.project, line);
    expect(again.changed).toBe(false);
    expect(again.project).toBe(moved.project);
  });
});
