import { describe, expect, it } from "vitest";
import {
  addTranscript, buildTokens, captionSyncProblems, createClip, emptyProject, deriveCaptions, movedCaptionWords, parseDocument, resetCaptionTiming,
  serializeDocument, setCaptionEdge, unknownFields, type Project,
} from "../src";

const project = (): Project => {
  const words = [0, 1, 2].flatMap((s) => ["one", "two", `end${s}.`].map((text, i) => ({ text, startMs: 1000 + s * 3000 + i * 300, endMs: 1200 + s * 3000 + i * 300 })));
  const p = addTranscript(emptyProject(), "A", buildTokens({ assetId: "A", words, durationMs: 10_000 })).project;
  const t = p.tokens.filter((x) => x.kind === "word");
  return createClip({ ...p, sequence: [] }, { id: "c", firstTokenId: t[0]!.id, lastTokenId: t.at(-1)!.id });
};

const caps = (p: Project) => deriveCaptions(p);

describe("the person's own caption timing", () => {
  it("moves a start and an end, and remembers where they would have been", () => {
    const p = project();
    const c = caps(p)[1]!;
    const q = setCaptionEdge(setCaptionEdge(p, c.firstTokenId, "start", c.start - 400), c.firstTokenId, "end", c.end + 500);
    const d = caps(q)[1]!;
    expect([d.start, d.end]).toEqual([c.start - 400, c.end + 500]);
    expect(d.auto).toEqual({ start: c.start, end: c.end });
    expect(d.words).toEqual(c.words);
    expect(captionSyncProblems(q)).toEqual([]);
  });

  it("never overlaps a neighbour and never vanishes", () => {
    const p = project();
    const [a, b, c] = caps(p);
    const early = caps(setCaptionEdge(p, b!.firstTokenId, "start", 0));
    expect(early[1]!.start).toBeGreaterThanOrEqual(a!.start + 100);
    expect(early[0]!.end).toBeLessThanOrEqual(early[1]!.start);
    const late = caps(setCaptionEdge(p, b!.firstTokenId, "end", 60_000));
    expect(late[1]!.end).toBe(c!.start);
    const flat = caps(setCaptionEdge(p, b!.firstTokenId, "end", 0));
    expect(flat[1]!.end - flat[1]!.start).toBe(100);
  });

  it("survives saving, can be reset, and an unchanged drag changes nothing", () => {
    const p = project();
    const c = caps(p)[1]!;
    expect(setCaptionEdge(p, c.firstTokenId, "start", c.start)).toBe(p);
    const q = setCaptionEdge(p, c.firstTokenId, "start", c.start - 200);
    const doc = JSON.parse(JSON.stringify(serializeDocument(q)));
    expect(unknownFields(doc)).toEqual([]);
    const back = parseDocument(doc);
    expect(back.ok && caps(back.project)[1]!.start).toBe(c.start - 200);
    expect(movedCaptionWords(q)).toBe(1);
    // Nothing is stored for a move the clip does not allow.
    expect(setCaptionEdge(p, caps(p)[0]!.firstTokenId, "start", -500)).toBe(p);
    const r = resetCaptionTiming(q);
    expect(movedCaptionWords(r)).toBe(0);
    expect(caps(r)[1]!.start).toBe(c.start);
  });

  it("refuses a saved shift that is out of range", () => {
    const doc = JSON.parse(JSON.stringify(serializeDocument(project())));
    doc.project.tokens.find((t: { kind: string }) => t.kind === "word").inShift = 99_999;
    expect(parseDocument(doc).ok).toBe(false);
  });
});
