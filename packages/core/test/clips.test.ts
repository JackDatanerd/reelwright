import { describe, expect, it } from "vitest";
import {
  CoreError,
  createClip,
  deleteClip,
  duplicateClip,
  moveClip,
  removeTokens,
  restoreTokens,
  validateProject,
} from "../src";
import { BASIC } from "./helpers";

const withClip = () => createClip(BASIC(), { id: "c1", firstTokenId: "t0", lastTokenId: "t5" });

describe("clips", () => {
  it("creates a clip over a token range and rejects bad ranges", () => {
    const p = withClip();
    expect(p.sequence).toEqual([{ id: "c1", assetId: "a1", firstTokenId: "t0", lastTokenId: "t5", removed: [] }]);
    expect(validateProject(p)).toEqual([]);
    expect(() => createClip(BASIC(), { id: "x", firstTokenId: "t3", lastTokenId: "t1" })).toThrow(CoreError);
    expect(() => createClip(BASIC(), { id: "x", firstTokenId: "nope", lastTokenId: "t1" })).toThrow(CoreError);
    expect(() => createClip(p, { id: "c1", firstTokenId: "t0", lastTokenId: "t1" })).toThrow(CoreError);
  });

  it("cuts and restores, keeping removed in token order, without mutating the input", () => {
    const p = withClip();
    const cut = removeTokens(p, "c1", ["t3", "t1"]);
    expect(cut.sequence[0]!.removed).toEqual(["t1", "t3"]);
    expect(p.sequence[0]!.removed).toEqual([]);
    expect(removeTokens(cut, "c1", ["t1"]).sequence[0]!.removed).toEqual(["t1", "t3"]); // idempotent
    const back = restoreTokens(cut, "c1", ["t3", "t1"]);
    expect(back.sequence).toEqual(p.sequence);
  });

  it("refuses to cut tokens outside the clip", () => {
    const p = createClip(BASIC(), { id: "c1", firstTokenId: "t1", lastTokenId: "t3" });
    expect(() => removeTokens(p, "c1", ["t5"])).toThrow(CoreError);
    expect(() => removeTokens(p, "nope", ["t1"])).toThrow(CoreError);
  });

  it("reuses a line as an independent clip with its own cuts", () => {
    let p = withClip();
    p = removeTokens(p, "c1", ["t2"]);
    p = duplicateClip(p, "c1", "c2");
    expect(p.sequence.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(p.sequence[1]!.removed).toEqual(["t2"]); // starts as a copy
    p = removeTokens(p, "c2", ["t3"]);
    expect(p.sequence[0]!.removed).toEqual(["t2"]);
    expect(p.sequence[1]!.removed).toEqual(["t2", "t3"]);
    p = restoreTokens(p, "c1", ["t2"]);
    expect(p.sequence[0]!.removed).toEqual([]);
    expect(p.sequence[1]!.removed).toEqual(["t2", "t3"]);
  });

  it("reorders and deletes clips without touching tokens", () => {
    let p = createClip(BASIC(), { id: "a", firstTokenId: "t0", lastTokenId: "t0" });
    p = createClip(p, { id: "b", firstTokenId: "t2", lastTokenId: "t2" });
    p = createClip(p, { id: "c", firstTokenId: "t5", lastTokenId: "t5" });
    const moved = moveClip(p, "c", 0);
    expect(moved.sequence.map((c) => c.id)).toEqual(["c", "a", "b"]);
    expect(moved.tokens).toBe(p.tokens);
    expect(deleteClip(moved, "a").sequence.map((c) => c.id)).toEqual(["c", "b"]);
    expect(() => moveClip(p, "a", 3)).toThrow(CoreError);
  });

  it("bumps the version on every edit", () => {
    const p = withClip();
    expect(removeTokens(p, "c1", ["t1"]).version).toBe(p.version + 1);
  });
});

describe("validateProject", () => {
  it("reports overlapping tokens, unknown ids and bad removed lists", () => {
    const p = withClip();
    const broken = {
      ...p,
      tokens: p.tokens.map((t, i) => (i === 3 ? { ...t, start: 450 } : t)),
      sequence: [{ ...p.sequence[0]!, removed: ["zzz"], lastTokenId: "t5" }],
    };
    const issues = validateProject(broken);
    expect(issues.some((s) => s.includes("overlaps"))).toBe(true);
    expect(issues.some((s) => s.includes("removed token zzz"))).toBe(true);
  });
});
