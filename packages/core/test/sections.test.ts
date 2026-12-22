import { describe, expect, it } from "vitest";
import { LABEL_MAX, duplicateClip, parseDocument, serializeDocument, setLabels, splitClip, suggestLabels, type Project } from "../src";
import { speech } from "./speech";

const lines = (n: number): Project => {
  let p = speech(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"]);
  const ids = p.tokens.map((t) => t.id);
  for (let i = 1; i < n; i++) p = splitClip(p, i === 1 ? "c1" : `n${i - 1}`, ids[i * 2]!, `n${i}`).project;
  expect(p.sequence).toHaveLength(n);
  return p;
};

describe("section labels", () => {
  it("sets, cleans and clears in one version step", () => {
    const p = lines(2);
    const r = setLabels(p, { c1: "  My   part ", n1: "CTA" });
    expect(r.project.sequence.map((c) => c.label)).toEqual(["My part", "CTA"]);
    expect(r.project.version).toBe(p.version + 1);
    expect(setLabels(r.project, { c1: "My part" }).changed).toBe(false);
    expect("label" in setLabels(r.project, { c1: " " }).project.sequence[0]!).toBe(false);
  });
  it("suggests by position, only for unlabelled lines", () => {
    expect(Object.values(suggestLabels(lines(5)))).toEqual(["Hook", "Setup", "Proof", "Payoff", "CTA"]);
    expect(Object.values(suggestLabels(lines(2)))).toEqual(["Hook", "CTA"]);
    expect(suggestLabels(setLabels(lines(2), { c1: "Proof" }).project)).toEqual({ n1: "CTA" });
  });
  it("survives save and load, split and reuse; a bad one is refused", () => {
    const p = setLabels(lines(1), { c1: "Hook" }).project;
    const q = duplicateClip(splitClip(p, "c1", p.tokens[3]!.id, "b").project, "b", "d");
    expect(q.sequence.map((c) => c.label)).toEqual(["Hook", "Hook", "Hook"]);
    const back = parseDocument(JSON.parse(JSON.stringify(serializeDocument(q))));
    expect(back.ok && back.project.sequence.map((c) => c.label)).toEqual(["Hook", "Hook", "Hook"]);
    expect(parseDocument(serializeDocument({ ...p, sequence: [{ ...p.sequence[0]!, label: "x".repeat(LABEL_MAX + 1) }] })).ok).toBe(false);
  });
});
