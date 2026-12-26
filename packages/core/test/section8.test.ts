// Section 8 audit: nothing the app lets a person do may leave a project that cannot be saved.
import { describe, expect, it } from "vitest";
import * as C from "../src";

const words = (assetId: string, n: number, text = "word") =>
  C.transcriptTokens({ assetId, words: Array.from({ length: n }, (_, i) => ({ text, startMs: i * 400, endMs: i * 400 + 300 })), durationMs: n * 400 + 100 });
const project = (n = 6, assetId = "a1") => C.addTranscript(C.emptyProject(), assetId, words(assetId, n)).project;
const roundTrip = (p: C.Project) => {
  const r = C.parseDocument(JSON.parse(JSON.stringify(C.serializeDocument(p))));
  if (!r.ok) throw new Error(r.reason);
  return r.project;
};

describe("the parser", () => {
  it("never throws, however deeply a document is nested", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 50_000; i++) deep = { a: deep };
    const d = C.serializeDocument(project()) as unknown as { project: Record<string, unknown> };
    d.project.captionStyle = deep;
    expect(C.parseDocument(d)).toEqual({ ok: false, reason: "document is nested too deeply" });
  });
  it("takes out characters the database cannot store", () => {
    const p = project();
    p.tokens[0]!.text = "a\u0000b\ud800c😀";
    expect(roundTrip(p).tokens[0]!.text).toBe("abc😀");
  });
  it("cutting text to length never leaves half a character", () => {
    const long = `${"a".repeat(29)}😀`;
    expect(C.cleanLabel(long)).toBe("a".repeat(29));
    expect(C.parseHashtags(`${"a".repeat(C.PUBLISH_LIMITS.hashtagChars - 1)}𠀋`)[0]).toBe("a".repeat(C.PUBLISH_LIMITS.hashtagChars - 1));
  });
  it("refuses a document over the size limit", () => {
    const p = project(2);
    p.tokens = words("a1", 60_000, "x".repeat(100)).slice(0, 59_000);
    p.sequence[0]!.lastTokenId = p.tokens.at(-1)!.id;
    expect(C.saveProblem(p)).toBe("document_too_big");
  });
  it("names the fields it would drop", () => {
    const d = C.serializeDocument(project()) as unknown as { project: Record<string, unknown> & { sequence: Record<string, unknown>[] } };
    expect(C.unknownFields(d)).toEqual([]);
    d.project.later = 1;
    d.project.sequence[0]!.later = 1;
    expect(C.unknownFields(d)).toEqual(["later", "sequence.later"]);
  });
});

describe("edits stay inside what a document takes", () => {
  it("opening moves do not grow line ids without end", () => {
    // Each move takes the second word of a line that an earlier move made, which used to stack "-hook-1" on its id.
    let p = project(40);
    const wordsOf = (c: C.Clip) => p.tokens.slice(p.tokens.findIndex((t) => t.id === c.firstTokenId), p.tokens.findIndex((t) => t.id === c.lastTokenId) + 1).filter((t) => t.kind === "word");
    const first = wordsOf(p.sequence[0]!);
    const opening = C.moveLineToStart(p, { clipId: p.sequence[0]!.id, firstTokenId: first[10]!.id, lastTokenId: first[39]!.id });
    p = opening.project;
    let moves = opening.changed ? 1 : 0;
    for (let i = 0; i < 15; i++) {
      const from = p.sequence[0]!;
      const mine = wordsOf(from);
      if (mine.length < 3) break;
      // Put another line in front, so that moving part of this one is a real move.
      p = C.reorderClip(p, from.id, p.sequence.length - 1).project;
      const r = C.moveLineToStart(p, { clipId: from.id, firstTokenId: mine[1]!.id, lastTokenId: mine.at(-1)!.id });
      expect(r.note).toBeUndefined();
      p = r.project;
      moves++;
    }
    expect(moves).toBeGreaterThan(10);
    expect(Math.max(...p.sequence.map((c) => c.id.length))).toBeLessThan(40);
    roundTrip(p);
  });
  it("splitting stops at the line limit", () => {
    let p = project(600);
    for (let i = 1; i < 600; i++) {
      const r = C.splitClip(p, p.sequence.at(-1)!.id, p.tokens.filter((t) => t.kind === "word")[i]!.id, `c${i}`);
      if (!r.changed) { expect(r.note).toBe("too_many_clips"); break; }
      p = r.project;
    }
    expect(p.sequence).toHaveLength(C.DOCUMENT_LIMITS.maxClips);
    expect(C.saveProblem(p)).toBeNull();
  });
  it("cutting what is already cut is not an edit", () => {
    const p = project();
    const once = C.removeTokens(p, p.sequence[0]!.id, [p.tokens[1]!.id]);
    expect(C.removeTokens(once, once.sequence[0]!.id, [once.tokens[1]!.id])).toBe(once);
    expect(C.restoreTokens(p, p.sequence[0]!.id, [p.tokens[1]!.id])).toBe(p);
  });
});

describe("removing a video's script", () => {
  const two = () => C.addTranscript(project(4, "a1"), "a2", words("a2", 4)).project;
  it("takes its words and lines, remembers it, and leaves the other alone", () => {
    const p = two();
    const r = C.removeTranscript(p, "a1");
    expect(r.changed).toBe(true);
    expect(new Set(r.project.tokens.map((t) => t.assetId))).toEqual(new Set(["a2"]));
    expect(r.project.sequence.map((c) => c.assetId)).toEqual(["a2"]);
    expect(r.project.excluded).toEqual(["a1"]);
    expect(r.project.version).toBe(p.version + 1);
    expect(roundTrip(r.project)).toEqual(r.project);
    expect(C.documentAssetIds(r.project)).toEqual(["a2"]);
  });
  it("adding it again ends the removal", () => {
    const gone = C.removeTranscript(two(), "a1").project;
    expect(C.addTranscript(gone, "a1", words("a1", 4)).project.excluded).toBeUndefined();
  });
  it("does nothing for a video that is not there", () => {
    const p = two();
    expect(C.removeTranscript(p, "zz").project).toBe(p);
  });
});

describe("the export fingerprint", () => {
  it("ignores section names and held pauses, which are not in the video", () => {
    const p = project();
    const labelled = C.setLabels(p, { [p.sequence[0]!.id]: "Hook" }).project;
    const held: C.Project = { ...p, tokens: p.tokens.map((t) => (t.kind === "gap" ? { ...t, hold: true } : t)) };
    expect(C.renderKey(labelled)).toBe(C.renderKey(p));
    expect(C.renderKey(held)).toBe(C.renderKey(p));
    expect(C.renderKey(C.removeTokens(p, p.sequence[0]!.id, [p.tokens[1]!.id]))).not.toBe(C.renderKey(p));
  });
});
