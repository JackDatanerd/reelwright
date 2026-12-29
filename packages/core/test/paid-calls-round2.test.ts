// Section 5 audit, round 2: the command bar.
import { describe, expect, it } from "vitest";
import { applyCommands, checkOperations, describeCommand, sentencesOf, splitClip, type Project } from "../src";
import { sampleProject } from "../../../apps/workers/scripts/plan-cases";

const templates = [{ id: "bold-pop", name: "Bold pop" }];
const apply = (p: Project, ops: unknown[]) => {
  const checked = checkOperations({ operations: ops }, p, templates);
  if (!checked.ok) throw new Error(checked.reason);
  return applyCommands(p, checked.operations);
};
const heard = (p: Project) => sentencesOf(p).flatMap((s) => s.words.map((w) => w.text)).join(" ");
/** Line 2 ("They wait, uh, | for perfect gear. It costs 500 dollars.") split in the middle of its first sentence. */
const halved = () => {
  const p = sampleProject();
  return splitClip(p, p.sequence[1]!.id, p.tokens.find((t) => t.text === "for")!.id, "half2").project;
};

describe("starting the video with a sentence that two lines share", () => {
  it.each([[2, "wait"], [3, "perfect"]])("moves all of it, quoted from line %i", (line, text) => {
    const r = apply(halved(), [{ op: "start_with", line, text }]);
    expect(r.changed).toBe(true);
    expect(heard(r.project).startsWith("They wait, uh, for perfect gear. Um, here is")).toBe(true);
  });
  it("says so when it already opens the video", () => {
    const first = apply(halved(), [{ op: "start_with", line: 2, text: "wait" }]).project;
    const line = first.sequence.length && 1;
    const again = apply(first, [{ op: "start_with", line, text: "wait" }]);
    expect(again.changed).toBe(false);
    expect(again.outcomes[0]!.why).toContain("already opens");
  });
});

describe("caption case and punctuation", () => {
  it("can go back to the template's own", () => {
    const set = apply(sampleProject(), [{ op: "set_style", case: "upper", punctuation: "strip" }]).project;
    const r = apply(set, [{ op: "set_style", case: "default", punctuation: "default" }]);
    expect(r.project.captionStyle).not.toHaveProperty("case");
    expect(r.project.captionStyle).not.toHaveProperty("punctuation");
    expect(describeCommand(r.outcomes[0]!.command, templates)).toBe("Captions: case: the template's own, punctuation: the template's own");
  });
});

describe("what a change leaves undone is said", () => {
  it("names fillers with estimated times that were left", () => {
    const p = sampleProject();
    const q = { ...p, tokens: p.tokens.map((t) => (t.text === "uh," ? { ...t, estimated: true as const } : t)) };
    const r = apply(q, [{ op: "remove_fillers" }]);
    expect(r.changed).toBe(true);
    expect(r.outcomes[0]!.note).toContain("1 with estimated times was left");
  });
  it("says a highlight will not show while highlighting is off", () => {
    const off = apply(sampleProject(), [{ op: "set_style", highlight: false }]).project;
    const mark = { op: "mark_keywords", line: 2, text: "500" };
    expect(apply(off, [mark]).outcomes[0]!.note).toContain("Highlighting is off");
    expect(apply(off, [mark, { op: "set_style", highlight: true }]).outcomes[0]!.note).toBeUndefined();
  });
});
