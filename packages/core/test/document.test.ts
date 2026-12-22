import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DOCUMENT_LIMITS,
  DOCUMENT_SCHEMA_VERSION,
  buildTokens,
  commit,
  createClip,
  createHistory,
  documentAssetIds,
  editWordText,
  emptyProject,
  parseDocument,
  serializeDocument,
  splitCaption,
  undo,
  type Project,
} from "../src";
import { S, speech } from "./speech";

const roundTrip = (p: Project) => parseDocument(JSON.parse(JSON.stringify(serializeDocument(p))));
const mutate = (p: Project, f: (doc: any) => void) => {
  const doc = JSON.parse(JSON.stringify(serializeDocument(p)));
  f(doc);
  return parseDocument(doc);
};
const reason = (r: ReturnType<typeof parseDocument>) => (r.ok ? "ok" : r.reason);

describe("parseDocument: round trip", () => {
  it("returns an equal project after JSON", () => {
    let p = speech([...S("so today we talk"), 600, ...S("about money")]);
    p = splitCaption(p, "c1", "a-w2").project;
    p = editWordText(p, "a-w1", "Today").project;
    const r = roundTrip(p);
    expect(r).toEqual({ ok: true, project: p });
  });
  it("keeps flags, conf, cuts and the version", () => {
    const tokens = buildTokens({ assetId: "a", words: [{ text: "hi", startMs: 0, endMs: 100, conf: 0.42 }, { text: "there", startMs: 150, endMs: 400 }] });
    tokens[0] = { ...tokens[0]!, break: "force", captionHidden: true, estimated: true, timingFlag: "realign_failed" };
    const p: Project = { ...createClip({ ...emptyProject(), tokens }, { id: "c", firstTokenId: tokens[0]!.id, lastTokenId: tokens[1]!.id }), version: 41 };
    const q = { ...p, sequence: [{ ...p.sequence[0]!, removed: [tokens[1]!.id] }] };
    expect(roundTrip(q)).toEqual({ ok: true, project: q });
  });
  it("accepts an empty project", () => {
    expect(roundTrip(emptyProject())).toEqual({ ok: true, project: emptyProject() });
  });
  it("property: any project reached by edits, undo and splits survives serialisation exactly", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("we", "the", "talk,", "money.", "Nairobi", "kwa", "5,000", "ok?"), { minLength: 1, maxLength: 25 }),
        fc.array(fc.tuple(fc.integer({ min: 0, max: 24 }), fc.constantFrom("edit", "split", "undo")), { maxLength: 12 }),
        (words, ops) => {
          let h = createHistory(speech(words));
          for (const [i, op] of ops) {
            const ids = h.present.tokens.filter((t) => t.kind === "word").map((t) => t.id);
            const id = ids[i % ids.length]!;
            if (op === "edit") h = commit(h, editWordText(h.present, id, `x${i}`).project);
            else if (op === "split") h = commit(h, splitCaption(h.present, "c1", id).project);
            else h = undo(h);
          }
          const r = roundTrip(h.present);
          expect(r).toEqual({ ok: true, project: h.present });
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("parseDocument: untrusted input", () => {
  const base = () => speech(S("one two three"));
  it("rejects non-objects, wrong schema versions and missing parts", () => {
    for (const bad of [null, 5, "x", [], {}, { schemaVersion: 1 }, { schemaVersion: 2, project: base() }, { schemaVersion: "1", project: base() }])
      expect(parseDocument(bad).ok).toBe(false);
    expect(reason(parseDocument({ schemaVersion: 2, project: base() }))).toBe("unsupported_schema");
  });
  it("rejects fractional, negative, huge and non-numeric times", () => {
    for (const v of [1.5, -1, DOCUMENT_LIMITS.maxTimeMs + 1, "5", null, NaN])
      expect(mutate(base(), (d) => { d.project.tokens[0].start = v; }).ok, String(v)).toBe(false);
  });
  it("rejects tokens that end before they start or overlap", () => {
    expect(mutate(base(), (d) => { d.project.tokens[0].end = d.project.tokens[0].start - 1; }).ok).toBe(false);
    expect(mutate(base(), (d) => { d.project.tokens[1].start = 0; }).ok).toBe(false);
  });
  it("rejects bad ids, kinds, flags, text and confidence", () => {
    const cases: Array<(d: any) => void> = [
      (d) => { d.project.tokens[0].id = ""; },
      (d) => { d.project.tokens[0].id = "x".repeat(101); },
      (d) => { d.project.tokens[0].assetId = 5; },
      (d) => { d.project.tokens[0].kind = "silence"; },
      (d) => { d.project.tokens[0].break = "maybe"; },
      (d) => { d.project.tokens[0].captionHidden = "yes"; },
      (d) => { d.project.tokens[0].timingFlag = "other"; },
      (d) => { d.project.tokens[0].text = ""; },
      (d) => { d.project.tokens[0].text = "x".repeat(101); },
      (d) => { d.project.tokens[0].text = 5; },
      (d) => { d.project.tokens[0].conf = 1.5; },
      (d) => { d.project.tokens[0] = "word"; },
    ];
    for (const [i, f] of cases.entries()) expect(mutate(base(), f).ok, `case ${i}`).toBe(false);
  });
  it("rejects clips that point at unknown tokens, backwards ranges and foreign removals", () => {
    expect(mutate(base(), (d) => { d.project.sequence[0].firstTokenId = "nope"; }).ok).toBe(false);
    expect(mutate(base(), (d) => { const c = d.project.sequence[0]; [c.firstTokenId, c.lastTokenId] = [c.lastTokenId, c.firstTokenId]; }).ok).toBe(false);
    expect(mutate(base(), (d) => { d.project.sequence[0].removed = ["nope"]; }).ok).toBe(false);
    expect(mutate(base(), (d) => { d.project.sequence[0].removed = "a-w0"; }).ok).toBe(false);
    expect(mutate(base(), (d) => { d.project.sequence.push({ ...d.project.sequence[0] }); }).ok).toBe(false); // duplicate clip id
  });
  it("rejects a bad version, a non-null music and an oversized caption style", () => {
    for (const v of [-1, 1.2, "3", DOCUMENT_LIMITS.maxVersion + 1, null]) expect(mutate(base(), (d) => { d.project.version = v; }).ok, String(v)).toBe(false);
    expect(mutate(base(), (d) => { d.project.music = {}; }).ok).toBe(false);
    expect(mutate(base(), (d) => { d.project.captionStyle = { x: "y".repeat(DOCUMENT_LIMITS.maxCaptionStyleBytes) }; }).ok).toBe(false);
    expect(mutate(base(), (d) => { d.project.captionStyle = []; }).ok).toBe(false);
  });
  it("rejects too many tokens and clips", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, assetId: "a", kind: "word", start: i, end: i, text: "w" }));
    expect(parseDocument({ schemaVersion: 1, project: { tokens: many(DOCUMENT_LIMITS.maxTokens + 1), sequence: [], music: null, captionStyle: {}, version: 1 } }).ok).toBe(false);
    expect(mutate(base(), (d) => { d.project.sequence = Array.from({ length: DOCUMENT_LIMITS.maxClips + 1 }, (_, i) => ({ id: `c${i}`, assetId: "a", firstTokenId: "a-w0", lastTokenId: "a-w0", removed: [] })); }).ok).toBe(false);
  });
  it("drops unknown fields instead of storing them, and does not alias the input", () => {
    const doc = JSON.parse(JSON.stringify(serializeDocument(base())));
    doc.project.tokens[0].evil = "<script>";
    doc.project.sequence[0].extra = 1;
    doc.project.extraTop = true;
    doc.project.captionStyle = { a: 1 };
    const r = parseDocument(doc);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(JSON.stringify(r.project)).not.toContain("evil");
    expect(JSON.stringify(r.project)).not.toContain("extra");
    (doc.project.captionStyle as { a: number }).a = 2;
    expect(r.project.captionStyle).toEqual({ a: 1 });
  });
  it("ignores text on a gap and false flags", () => {
    const r = mutate(base(), (d) => { const g = d.project.tokens.find((t: any) => t.kind === "gap"); if (g) g.text = "junk"; d.project.tokens[0].hold = false; });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.project.tokens.every((t) => t.kind === "word" || t.text === undefined)).toBe(true);
  });
  it("does not throw on hostile shapes", () => {
    const hostile: unknown[] = [{ schemaVersion: 1, project: { tokens: [null], sequence: [], music: null, captionStyle: {}, version: 1 } }, { schemaVersion: 1, project: { tokens: [], sequence: [[]], music: null, captionStyle: {}, version: 1 } }, JSON.parse('{"__proto__":{"x":1},"schemaVersion":1}')];
    for (const h of hostile) expect(() => parseDocument(h)).not.toThrow();
    expect(DOCUMENT_SCHEMA_VERSION).toBe(1);
  });
});

describe("documentAssetIds", () => {
  it("lists each asset once, from tokens and clips", () => {
    const p = speech(S("a b"));
    expect(documentAssetIds(p)).toEqual(["a"]);
    expect(documentAssetIds(emptyProject())).toEqual([]);
  });
});
