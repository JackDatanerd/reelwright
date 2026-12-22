import { describe, expect, it } from "vitest";
import {
  applyRealignment,
  CoreError,
  duplicateClip,
  createTimeMap,
  deriveCaptions,
  editWordText,
  insertWord,
  mergeAtCursor,
  mergeCaption,
  removeTokens,
  snapCursor,
  splitAtCursor,
  splitCaption,
  validateProject,
  type Project,
} from "../src";
import { S, speech, texts } from "./speech";

const tok = (p: Project, id: string) => p.tokens.find((t) => t.id === id)!;
const setBreak = (p: Project, id: string, f: "force" | "forbid"): Project => ({ ...p, tokens: p.tokens.map((t) => (t.id === id ? { ...t, break: f } : t)) });
const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof CoreError ? e.code : "other";
  }
  return undefined;
};

describe("split", () => {
  it("sets 'force' on the word that starts the new caption and leaves everything else alone", () => {
    const p = speech(S("one two three four"));
    const r = splitCaption(p, "c1", "a-w2");
    expect(r.changed).toBe(true);
    expect(tok(r.project, "a-w2").break).toBe("force");
    expect(r.project.tokens.filter((t) => t.break !== undefined)).toHaveLength(1);
    expect(r.project.version).toBe(p.version + 1);
    expect(p.tokens.every((t) => t.break === undefined)).toBe(true); // input untouched
    expect(texts(deriveCaptions(r.project))).toEqual(["one two", "three four"]);
  });

  it("clears 'forbid' when the chunker would break there anyway", () => {
    // sentence end before a-w2 would break, but the user forbade it
    const p = setBreak(speech(S("Yes. Right so")), "a-w1", "forbid");
    expect(deriveCaptions(p)).toHaveLength(1);
    const r = splitCaption(p, "c1", "a-w1");
    expect(tok(r.project, "a-w1").break).toBeUndefined();
    expect(deriveCaptions(r.project)).toHaveLength(2);
  });

  it("sets 'force' when a stale 'forbid' no longer changes anything, so the split is visible", () => {
    const p = setBreak(speech(S("one two three")), "a-w1", "forbid"); // nothing would break there anyway
    const r = splitCaption(p, "c1", "a-w1");
    expect(tok(r.project, "a-w1").break).toBe("force");
    expect(texts(deriveCaptions(r.project))).toEqual(["one", "two three"]);
  });

  it("does nothing, with a reason, where a caption already starts or at a clip start", () => {
    const p = speech(S("Yes. Right so"));
    for (const id of ["a-w0", "a-w1"]) {
      const r = splitCaption(p, "c1", id);
      expect(r.changed).toBe(false);
      expect(r.project).toBe(p);
      expect(r.reason).toBeTruthy();
    }
  });

  it("rejects gaps, cut words and unknown ids", () => {
    const p = removeTokens(speech([...S("one"), 400, ...S("two three")]), "c1", ["a-w1"]);
    expect(code(() => splitCaption(p, "c1", "a-g0"))).toBe("not_a_word");
    expect(code(() => splitCaption(p, "c1", "a-w1"))).toBe("not_a_word");
    expect(code(() => splitCaption(p, "c1", "nope"))).toBe("not_a_word");
    expect(code(() => splitCaption(p, "zz", "a-w2"))).toBe("unknown_clip");
  });
});

describe("merge", () => {
  it("clears 'force'", () => {
    const p = setBreak(speech(S("one two three four")), "a-w2", "force");
    const r = mergeCaption(p, "c1", "a-w2");
    expect(tok(r.project, "a-w2").break).toBeUndefined();
    expect(texts(deriveCaptions(r.project))).toEqual(["one two three four"]);
  });

  it("clears 'force' and sets 'forbid' when the chunker would still break there", () => {
    const base = speech(S("Yes. Right so"));
    const p = setBreak(base, "a-w1", "force"); // also a sentence end
    const r = mergeCaption(p, "c1", "a-w1");
    expect(tok(r.project, "a-w1").break).toBe("forbid");
    expect(deriveCaptions(r.project)).toHaveLength(1);
  });

  it("sets 'forbid' on an automatic break, including a pause and a sentence end", () => {
    const p = speech([...S("so today I"), 600, ...S("want to talk")]);
    const r = mergeCaption(p, "c1", "a-w3");
    expect(tok(r.project, "a-w3").break).toBe("forbid");
    expect(texts(deriveCaptions(r.project))).toEqual(["so today I want to talk"]);
  });

  it("does nothing at a clip start or where the word does not start a caption", () => {
    const p = speech(S("one two three"));
    expect(mergeCaption(p, "c1", "a-w0").changed).toBe(false);
    expect(mergeCaption(p, "c1", "a-w1").changed).toBe(false);
  });

  it("a flag on a cut word is overridden by the merge, not moved", () => {
    const base = setBreak(speech(S("one two three four")), "a-w1", "force");
    const p = removeTokens(base, "c1", ["a-w1"]);
    expect(texts(deriveCaptions(p))).toEqual(["one", "three four"]);
    const r = mergeCaption(p, "c1", "a-w2");
    expect(texts(deriveCaptions(r.project))).toEqual(["one three four"]);
    expect(tok(r.project, "a-w1").break).toBe("force"); // storage of the cut word is untouched
    expect(tok(r.project, "a-w2").break).toBe("forbid");
  });
});

describe("cursor inside a word snaps", () => {
  const p = speech(S("hello world again"));
  it("first half goes before the word, second half after it", () => {
    expect(snapCursor(p, "c1", "a-w1", 0)).toBe("a-w1");
    expect(snapCursor(p, "c1", "a-w1", 2)).toBe("a-w1"); // "wo|rld"
    expect(snapCursor(p, "c1", "a-w1", 3)).toBe("a-w2"); // "wor|ld"
    expect(snapCursor(p, "c1", "a-w1", 5)).toBe("a-w2");
    expect(snapCursor(p, "c1", "a-w2", 5)).toBeNull();
  });
  it("splits and merges at the snapped word", () => {
    const s = splitAtCursor(p, "c1", "a-w1", 3);
    expect(texts(deriveCaptions(s.project))).toEqual(["hello world", "again"]);
    const m = mergeAtCursor(s.project, "c1", "a-w1", 4);
    expect(texts(deriveCaptions(m.project))).toEqual(["hello world again"]);
    expect(splitAtCursor(p, "c1", "a-w2", 5).changed).toBe(false);
  });
  it("rejects a cursor outside the word", () => {
    expect(code(() => snapCursor(p, "c1", "a-w1", 6))).toBe("bad_range");
    expect(code(() => snapCursor(p, "c1", "a-w1", -1))).toBe("bad_range");
  });
});

describe("text edits", () => {
  it("a typo fix changes text only", () => {
    const p = setBreak(speech(S("teh cat")), "a-w1", "force");
    const r = editWordText(p, "a-w0", " the ");
    expect(tok(r.project, "a-w0")).toEqual({ ...tok(p, "a-w0"), text: "the" });
    expect(r.project.tokens.slice(1)).toEqual(p.tokens.slice(1));
    expect(editWordText(p, "a-w0", "teh").changed).toBe(false);
  });
  it("rejects empty text, spaces and gaps", () => {
    const p = speech([...S("one"), 400, ...S("two")]);
    expect(code(() => editWordText(p, "a-w0", "  "))).toBe("bad_text");
    expect(code(() => editWordText(p, "a-w0", "two words"))).toBe("bad_text");
    expect(code(() => editWordText(p, "a-g0", "x"))).toBe("not_a_word");
  });
});

describe("re-alignment of replaced speech", () => {
  const base = () => speech([...S("one"), 400, ...S("two"), 400, ...S("three")]); // w0 g0 w1 g1 w2
  it("applies new timing and moves the neighbouring gaps with it", () => {
    const p = base();
    const w = tok(p, "a-w1");
    const r = applyRealignment(p, "a-w1", { ok: true, start: w.start + 50, end: w.end + 80 });
    expect(r.changed).toBe(true);
    expect(tok(r.project, "a-w1").start).toBe(w.start + 50);
    expect(tok(r.project, "a-g0").end).toBe(w.start + 50);
    expect(tok(r.project, "a-g1").start).toBe(w.end + 80);
    expect(validateProject(r.project)).toEqual([]);
  });
  it("clears 'estimated' and an earlier failure flag on success", () => {
    let p = base();
    p = { ...p, tokens: p.tokens.map((t) => (t.id === "a-w1" ? { ...t, estimated: true, timingFlag: "realign_failed" as const } : t)) };
    const w = tok(p, "a-w1");
    const r = applyRealignment(p, "a-w1", { ok: true, start: w.start, end: w.end });
    expect(tok(r.project, "a-w1").estimated).toBeUndefined();
    expect(tok(r.project, "a-w1").timingFlag).toBeUndefined();
  });
  it("on failure keeps the old timing and flags the word", () => {
    const p = base();
    const r = applyRealignment(p, "a-w1", { ok: false, reason: "no match" });
    expect(tok(r.project, "a-w1")).toEqual({ ...tok(p, "a-w1"), timingFlag: "realign_failed" });
    expect(r.reason).toBe("no match");
    expect(applyRealignment(r.project, "a-w1", { ok: false }).changed).toBe(false); // already flagged
  });
  it("treats a span that overlaps a neighbouring word as a failure", () => {
    const p = base();
    const w0 = tok(p, "a-w0");
    const r = applyRealignment(p, "a-w1", { ok: true, start: w0.end - 10, end: tok(p, "a-w1").end });
    expect(tok(r.project, "a-w1").timingFlag).toBe("realign_failed");
    expect(tok(r.project, "a-w1").start).toBe(tok(p, "a-w1").start);
  });
});

describe("hand-added words", () => {
  it("1: uses silence that no token covers, and is marked estimated", () => {
    const p = speech([...S("one"), 150, ...S("three")]); // 150 ms uncovered (under the 200 ms gap threshold)
    const r = insertWord(p, "c1", { id: "x1", afterTokenId: "a-w0", text: "two" });
    const x = tok(r.project, "x1");
    expect(x.estimated).toBe(true);
    expect(x.start).toBeGreaterThanOrEqual(tok(p, "a-w0").end);
    expect(x.end).toBeLessThanOrEqual(tok(p, "a-w1").start);
    expect(r.project.tokens.map((t) => t.id)).toEqual(["a-w0", "x1", "a-w1"]);
    expect(validateProject(r.project)).toEqual([]);
    expect(texts(deriveCaptions(r.project))).toEqual(["one two three"]);
  });
  it("2: borrows from an adjacent gap token, keeping part of it", () => {
    const p = speech([...S("one"), 600, ...S("three")]);
    const gap = tok(p, "a-g0");
    const r = insertWord(p, "c1", { id: "x1", afterTokenId: "a-g0", text: "two" });
    const x = tok(r.project, "x1");
    expect(x.end).toBe(gap.end);
    expect(tok(r.project, "a-g0").end).toBe(x.start);
    expect(tok(r.project, "a-g0").end - gap.start).toBeGreaterThanOrEqual(40);
    expect(tok(r.project, "a-w0")).toEqual(tok(p, "a-w0")); // audio words untouched
    expect(validateProject(r.project)).toEqual([]);
  });
  it("3: with no free time, shares a neighbour's span and marks both estimated", () => {
    const p = speech(S("one three")); // back to back
    const r = insertWord(p, "c1", { id: "x1", afterTokenId: "a-w0", text: "two" });
    expect(tok(r.project, "x1").estimated).toBe(true);
    expect(tok(r.project, "a-w0").estimated).toBe(true);
    expect(tok(r.project, "a-w0").end).toBe(tok(r.project, "x1").start);
    expect(tok(r.project, "x1").end).toBe(tok(p, "a-w0").end);
    expect(validateProject(r.project)).toEqual([]);
  });
  it("extends only this clip when added after its last token, and keeps the time map valid", () => {
    const p = speech([...S("one two"), 300]);
    const lastId = p.sequence[0]!.lastTokenId; // the trailing gap
    const r = insertWord(p, "c1", { id: "x1", afterTokenId: lastId, text: "end" });
    expect(r.project.sequence[0]!.lastTokenId).toBe("x1");
    expect(() => createTimeMap(r.project)).not.toThrow();
  });
  it("rejects duplicate ids, bad text and tokens outside the clip", () => {
    const p = speech(S("one two"));
    expect(code(() => insertWord(p, "c1", { id: "a-w0", afterTokenId: "a-w0", text: "x" }))).toBe("duplicate_id");
    expect(code(() => insertWord(p, "c1", { id: "n", afterTokenId: "a-w0", text: "a b" }))).toBe("bad_text");
    expect(code(() => insertWord(p, "c1", { id: "n", afterTokenId: "nope", text: "a" }))).toBe("unknown_token");
  });
});

describe("break flags are stored on tokens, so reused clips share them (SPEC 4)", () => {
  it("a split made in one clip also shows in a clip that reuses the same words", () => {
    const p = duplicateClip(speech(S("one two three four")), "c1", "c2");
    const r = splitCaption(p, "c1", "a-w2");
    expect(texts(deriveCaptions(r.project).filter((c) => c.clipId === "c1"))).toEqual(["one two", "three four"]);
    expect(texts(deriveCaptions(r.project).filter((c) => c.clipId === "c2"))).toEqual(["one two", "three four"]);
  });
});
