import { describe, expect, it } from "vitest";
import {
  DOCUMENT_LIMITS, addTranscript, applyCommands, emptyProject, parseDocument, salvageDocument, saveProblem, serializeDocument,
  type Project, type Token,
} from "../src";

const asset = "0b0f7a52-1111-4222-8333-944455556666";
const words: Token[] = Array.from({ length: 80 }, (_, i) => ({ id: `${asset}-w${i}`, assetId: asset, kind: "word" as const, start: i * 400, end: i * 400 + 300, text: `w${i}x.` }));
const base = (): Project => addTranscript(emptyProject(), asset, words).project;
const wire = (p: Project): any => JSON.parse(JSON.stringify(serializeDocument(p)));

describe("line ids made by the command bar", () => {
  it("stay short however often the newest piece is split or copied", () => {
    let p = base();
    for (let n = 1; n <= 14; n++) {
      p = applyCommands(p, [{ op: "split_line", line: p.sequence.length, text: `w${n * 5}x` }]).project;
      p = applyCommands(p, [{ op: "duplicate_line", line: 1 }]).project;
      p = applyCommands(p, [{ op: "duplicate_line", line: 2 }]).project;
      expect(saveProblem(p)).toBeNull();
    }
    expect(p.sequence).toHaveLength(43);
    expect(new Set(p.sequence.map((c) => c.id)).size).toBe(43);
  });
});

describe("repairing", () => {
  it("leaves out the one word with a wrong time, not all that follows it", () => {
    for (const change of [{ end: 1_000_000 }, { start: 0, end: 100 }]) {
      const d = wire(base());
      Object.assign(d.project.tokens[2], change);
      const r = salvageDocument(d)!;
      expect(r.lost).toEqual(["1 word or pause"]);
      expect(r.project.tokens).toHaveLength(79);
    }
  });

  it("shortens a line id that is too long, everywhere it is named, and loses nothing", () => {
    const long = `${base().sequence[0]!.id}${"-split1".repeat(12)}`;
    const p = base();
    const sound = { id: "fx-1", builtin: "hit" as const, anchor: { on: "cut" as const, clipId: long, wordId: words[79]!.id }, gainDb: -6, hitMs: 0 };
    const d = wire({ ...p, sequence: [{ ...p.sequence[0]!, id: long }], sfx: [sound] });
    expect(long.length).toBeGreaterThan(DOCUMENT_LIMITS.maxIdChars);
    expect(parseDocument(d).ok).toBe(false);
    const r = salvageDocument(d)!;
    expect(r.lost).toEqual([]);
    const id = r.project.sequence[0]!.id;
    expect(r.project.sfx![0]!.anchor).toMatchObject({ clipId: id });
    expect(id.length).toBeLessThanOrEqual(DOCUMENT_LIMITS.maxIdChars);
  });
});

describe("a damaged logo saved before logos were checked through", () => {
  const png = (tail: string) => `data:image/png;base64,${btoa("\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\x10\0\0\0\x10\x08\x06\0\0\0" + tail)}`;
  it("is taken out, and the project opens", () => {
    const d = wire(base());
    d.project.brand = { logo: png(""), colors: { text: "#ffffff" } };
    const r = parseDocument(d);
    expect(r.ok && r.project.brand).toEqual({ colors: { text: "#ffffff" } });
  });
  it("but something that was never a logo is still refused", () => {
    const d = wire(base());
    d.project.brand = { logo: "data:image/png;base64,AAAA" };
    expect(parseDocument(d).ok).toBe(false);
  });
});

describe("a copy that outgrew a project", () => {
  it("opens when asked to, and is still refused for saving", () => {
    const d = wire(base());
    expect(parseDocument(d, 100)).toEqual({ ok: false, reason: "document_too_big" });
    expect(parseDocument(d).ok).toBe(true);
  });
});
