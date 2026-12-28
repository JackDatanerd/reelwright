import { describe, expect, it } from "vitest";
import * as C from "../src";

const tokens = (assetId: string, texts = ["one", "two", "three", "four", "five", "six"]) =>
  C.transcriptTokens({ assetId, words: texts.map((text, i) => ({ text, startMs: i * 900, endMs: i * 900 + 400 })), durationMs: texts.length * 900 + 400 });
const base = () => C.addTranscript(C.addTranscript(C.emptyProject(), "a", tokens("a")).project, "b", tokens("b")).project;
/** The saved form, as plain JSON a test can spoil. */
const saved = (p: C.Project): any => JSON.parse(JSON.stringify(C.serializeDocument(p))); // eslint-disable-line @typescript-eslint/no-explicit-any

describe("repairing a project that cannot be read", () => {
  it("changes nothing in a sound one", () => {
    const p = base();
    expect(C.salvageDocument(saved(p))).toEqual({ project: p, lost: [] });
  });

  it("leaves out only what is wrong, and says what", () => {
    const p = C.setClipFx(C.setLabels(base(), { "clip-a": "Hook" }).project, "clip-a", { punch: true });
    const d = saved(p);
    d.project.brand = { colors: { text: "red" }, font: "inter" };
    d.project.publish = { title: "T".repeat(10_000), caption: "c", hashtags: [] };
    d.project.sequence[0].label = "x".repeat(500);
    d.project.overlays = [{ id: "o", clipId: "nope", firstTokenId: "a-w0", lastTokenId: "a-w0", assetId: "v", srcStartMs: 0 }];
    expect(C.parseDocument(d).ok).toBe(false);
    const out = C.salvageDocument(d)!;
    expect(out.lost).toEqual(["settings on 1 line", "B-roll (1)", "the title and post text", "part of the brand"]);
    expect(out.project.tokens).toEqual(p.tokens);
    expect(out.project.sequence[0]!.fx).toEqual({ punch: true });
    expect(out.project.sequence[0]!.label).toBeUndefined();
    expect(out.project.brand).toEqual({ font: "inter" });
  });

  it("shortens a line whose end word cannot be kept", () => {
    const d = saved(base());
    const last = d.project.tokens.findIndex((t: C.Token) => t.id === d.project.sequence[0].lastTokenId);
    d.project.tokens[last].start = -5;
    const out = C.salvageDocument(d)!;
    expect(out.lost).toEqual(["1 word or pause"]);
    expect(out.project.sequence).toHaveLength(2);
    expect(C.saveProblem(out.project)).toBeNull();
  });

  it("never cuts down a newer version's project, and gives up on what is not one", () => {
    const d = saved(base());
    expect(C.salvageDocument({ ...d, project: { ...d.project, stickers: [] } })).toBeNull();
    expect(C.salvageDocument({ ...d, schemaVersion: 2 })).toBeNull();
    for (const bad of [null, 1, "x", [], {}, { schemaVersion: 1, project: { tokens: "gone" } }]) expect(C.salvageDocument(bad)).toBeNull();
  });
});

describe("older documents", () => {
  it("go through every step up to today's version", () => {
    const steps: C.DocumentUpgrades = { 1: (d) => ({ ...d, a: true }), 2: (d) => ({ ...d, b: true }) };
    expect(C.upgradeDocument({ schemaVersion: 1 }, steps, 3)).toEqual({ schemaVersion: 3, a: true, b: true });
    expect(C.upgradeDocument({ schemaVersion: 1 }, {}, 3)).toEqual({ schemaVersion: 1 });
  });
});

describe("a copy that names deleted files", () => {
  it("loses their words and whatever hangs on them, the cover included", () => {
    let p = base();
    p = C.setPublish(p, { cover: { clipId: "clip-b", assetId: "b", srcMs: 100 } });
    p = { ...C.rippleDeleteClip(p, "clip-b").project, music: { assetId: "m", gainDb: -12, duck: { on: true, amountDb: 8 } } };
    const out = C.withoutMissingAssets(p, new Set(["a"]));
    expect(out.removed).toBe(2);
    expect(C.documentAssetIds(out.project)).toEqual(["a"]);
    expect(C.saveProblem(out.project)).toBeNull();
  });
});

describe("a newer choice", () => {
  it.each([
    ["sequence.reframeAt=fill", (c: any) => { c.reframeAt = { "4:5": "fill" }; }], // eslint-disable-line @typescript-eslint/no-explicit-any
    ["sequence.reframe=auto", (c: any) => { c.reframe = "auto"; }], // eslint-disable-line @typescript-eslint/no-explicit-any
    ["sequence.fx.punch=hard", (c: any) => { c.fx = { punch: "hard" }; }], // eslint-disable-line @typescript-eslint/no-explicit-any
  ])("is named, not taken for damage: %s", (name, change) => {
    const d = saved(base());
    change(d.project.sequence[0]);
    expect(C.unknownFields(d)).toEqual([name]);
  });
});

describe("a slider moved and moved back", () => {
  it("leaves no step that does nothing, and the next move is its own step", () => {
    const start = { ...base(), music: { assetId: "m", gainDb: -12, duck: { on: true, amountDb: 8 } } };
    let h = C.commit(C.createHistory(C.emptyProject()), start);
    const move = (gainDb: number, at: number) => { h = C.commit(h, C.setMusicLevels(h.present, { gainDb }), { key: "gain", at }); };
    move(-11, 0);
    move(-12, 100);
    expect(h.past).toHaveLength(1);
    move(-9, 200);
    expect(h.past).toHaveLength(2);
    expect(C.undo(h).present.music!.gainDb).toBe(-12);
  });
});
