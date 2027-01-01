import { describe, expect, it } from "vitest";
import {
  SAVED_LIMITS, addTranscript, buildTokens, closeSaved, commit, createHistory, documentAssetIds, emptyProject, openMoment, openSaved, parseDocument, renderKey,
  removeSaved, removeTokens, removeTranscript, renameSaved, salvageDocument, saveCurrent, saveStretch, savedDurationMs, serializeDocument,
  takenClipIds, transcriptLines, undo, unknownFields, viewSaved, withoutMissingAssets, type Project,
} from "../src";

const words = (assetId: string, n = 100) => buildTokens({ assetId, words: Array.from({ length: n }, (_, i) => ({ text: i % 5 === 4 ? `w${i}.` : `w${i}`, startMs: i * 1000, endMs: i * 1000 + 800 })), durationMs: n * 1000 });
const base = (): Project => addTranscript(emptyProject(), "A", words("A")).project;
const lines = transcriptLines(base(), "A");
const save = (p: Project, id: string, a: number, b: number, hook = "") =>
  saveStretch(p, { id, name: `Clip ${id}`, hook, assetId: "A", firstTokenId: lines[a]!.firstTokenId, lastTokenId: lines[b]!.lastTokenId },
    (from) => openMoment(from, "A", lines[a]!.firstTokenId, lines[b]!.lastTokenId));
const two = () => save(save(base(), "one", 2, 4, "Hook one").project, "two", 10, 12).project;
const saved = (p: Project) => parseDocument(JSON.parse(JSON.stringify(serializeDocument(p))));
const loaded = (p: Project): Project => { const r = saved(p); if (!r.ok) throw new Error(r.reason); return r.project; };
const span = (p: Project) => p.sequence.map((c) => [c.firstTokenId, c.lastTokenId]);

describe("saving clips", () => {
  it("keeps stretches without touching the timeline on screen", () => {
    const start = base();
    const p = two();
    expect(p.sequence).toBe(start.sequence.length ? p.sequence : []);
    expect(span(p)).toEqual(span(start));
    expect(p.saved!.clips.map((c) => c.name)).toEqual(["Clip one", "Clip two"]);
    expect(p.saved!.clips[0]!.publish).toEqual({ title: "Hook one", caption: "", hashtags: [] });
    expect(savedDurationMs(p, "one")).toBeGreaterThan(14_000);
    expect(loaded(p)).toEqual(p);
    expect(unknownFields(serializeDocument(p))).toEqual([]);
  });
  it("refuses the same stretch twice, a bad id and too many", () => {
    expect(save(two(), "three", 2, 4).changed).toBe(false);
    expect(save(two(), "a b", 15, 16).changed).toBe(false);
    let p = base();
    for (let i = 0; i < SAVED_LIMITS.max; i++) p = saveCurrent(p, `c${i}`, "x").project;
    expect(saveCurrent(p, "more", "x")).toMatchObject({ changed: false });
  });
  it("gives every timeline line ids of its own", () => {
    const p = saveCurrent(saveCurrent(base(), "a", "A").project, "b", "B").project;
    const ids = [...p.sequence, ...p.saved!.clips.flatMap((c) => c.sequence)].map((c) => c.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids.every((id) => takenClipIds(p).has(id))).toBe(true);
  });
});

describe("switching", () => {
  it("edits one clip without touching the others or the whole video", () => {
    const open = openSaved(two(), "one").project;
    expect(span(open)).toEqual([[lines[2]!.firstTokenId, lines[4]!.lastTokenId]]);
    expect(open.publish!.title).toBe("Hook one");
    expect(open.saved!.clips[0]!.sequence).toEqual([]);
    const edited = removeTokens(open, open.sequence[0]!.id, [lines[3]!.firstTokenId]);
    const other = openSaved(loaded(edited), "two").project;
    expect(span(other)).toEqual([[lines[10]!.firstTokenId, lines[12]!.lastTokenId]]);
    expect(other.publish).toBeUndefined();
    const back = closeSaved(other).project;
    expect(span(back)).toEqual(span(base()));
    expect(back.sequence[0]!.removed).toEqual([]);
    expect(openSaved(back, "one").project.sequence[0]!.removed).toEqual([lines[3]!.firstTokenId]);
    expect(viewSaved(back, "one")!.sequence[0]!.removed).toEqual([lines[3]!.firstTokenId]);
    expect(viewSaved(edited, "one")!.sequence[0]!.removed).toEqual([lines[3]!.firstTokenId]);
    expect(viewSaved(edited, "one")!.saved).toBeUndefined();
    expect(loaded(back)).toEqual(back);
  });
  it("is one Undo step, and keeps sounds on their cuts", () => {
    let p = base();
    p = { ...p, sfx: [{ id: "s", builtin: "hit", hitMs: 0, gainDb: 0, anchor: { on: "cut", clipId: p.sequence[0]!.id, wordId: lines[3]!.lastTokenId } }] };
    p = save(p, "one", 2, 4).project;
    const h = commit(createHistory(p), openSaved(p, "one").project);
    expect(h.present.sfx).toBeUndefined();
    expect(undo(h).present.sfx).toEqual(p.sfx);
    expect(commit(h, closeSaved(h.present).project).present.sfx).toEqual(p.sfx);
  });
  it("removes and renames, closing an open clip first", () => {
    const p = openSaved(two(), "one").project;
    const gone = removeSaved(p, "one").project;
    expect(span(gone)).toEqual(span(base()));
    expect(gone.saved!.clips.map((c) => c.id)).toEqual(["two"]);
    expect(removeSaved(gone, "two").project.saved).toBeUndefined();
    expect(renameSaved(p, "two", "  New \n name ").project.saved!.clips[1]!.name).toBe("New name");
    expect(openSaved(p, "nope").changed).toBe(false);
  });
});

describe("when the material changes", () => {
  const withB = () => addTranscript(two(), "B", words("B", 10)).project;
  it("sends a new video's line to the whole video, not the open clip", () => {
    const open = openSaved(two(), "one").project;
    const p = addTranscript(open, "B", words("B", 10)).project;
    expect(span(p)).toEqual(span(open));
    expect(closeSaved(p).project.sequence.map((c) => c.assetId)).toEqual(["A", "B"]);
    expect(loaded(p)).toEqual(p);
  });
  it("drops clips whose words are removed and still loads", () => {
    const p = openSaved(withB(), "one").project;
    const r = removeTranscript(p, "A");
    expect(r.changed).toBe(true);
    expect(r.project.saved!.clips.map((c) => c.id)).toEqual(["one"]);
    expect(closeSaved(r.project).project.sequence.map((c) => c.assetId)).toEqual(["B"]);
    expect(loaded(r.project)).toEqual(r.project);
    expect(removeTranscript(withB(), "A").project.saved).toBeUndefined();
  });
  it("names the videos of stored clips, and forgets deleted files", () => {
    let p = openSaved(withB(), "one").project;
    p = closeSaved({ ...p, sfx: [{ id: "s", assetId: "SOUND", licence: "mine", hitMs: 0, gainDb: 0, anchor: { on: "start" } }] }).project;
    expect(documentAssetIds(p).sort()).toEqual(["A", "B", "SOUND"]);
    const cleaned = withoutMissingAssets(p, new Set(["A", "B"])).project;
    expect(documentAssetIds(cleaned).sort()).toEqual(["A", "B"]);
    expect(loaded(cleaned)).toEqual(cleaned);
  });
  it("repairs a stored clip that no longer fits the words instead of refusing the project", () => {
    const p = two();
    const doc = JSON.parse(JSON.stringify(serializeDocument(p)));
    doc.project.saved.clips[0].sequence[0].firstTokenId = "gone";
    doc.project.saved.clips[1].sequence[0].removed = ["gone"];
    const r = parseDocument(doc);
    expect(r.ok).toBe(true);
    expect(r.ok && r.project.saved!.clips.map((c) => [c.id, c.sequence[0]!.removed])).toEqual([["two", []]]);
  });
  it("salvages the good clips from a damaged file", () => {
    const doc = JSON.parse(JSON.stringify(serializeDocument(openSaved(two(), "one").project)));
    doc.project.saved.clips[1].sequence[0].id = 5;
    expect(parseDocument(doc).ok).toBe(false);
    const r = salvageDocument(doc)!;
    expect(r.lost).toEqual(["1 saved clip"]);
    expect(r.project.saved!.open).toBe("one");
    expect(r.project.saved!.clips.map((c) => c.id)).toEqual(["one"]);
  });
  it("knows a field from a newer app inside a stored clip", () => {
    const doc = JSON.parse(JSON.stringify(serializeDocument(two())));
    doc.project.saved.clips[0].sequence[0].zoomish = 1;
    expect(unknownFields(doc)).toEqual(["sequence.zoomish"]);
  });
});

describe("telling whether a clip's video is out of date", () => {
  it("the open clip reads the same as the view an export is made from", () => {
    const opened = openSaved(save(base(), "one", 4, 9, "Hook").project, "one").project;
    expect(renderKey(viewSaved(opened, "one")!)).toBe(renderKey(opened));
    expect(renderKey(opened)).not.toBe(renderKey(closeSaved(opened).project));
  });
});
