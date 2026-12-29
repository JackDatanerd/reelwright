// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument } from "@reelwright/core";
import { readRecoveries, recoveryKey, setBigStore } from "../lib/recovery";

const project = () => addTranscript(emptyProject(), "A", buildTokens({ assetId: "A", words: [{ text: "one", startMs: 0, endMs: 300 }, { text: "two", startMs: 400, endMs: 700 }] })).project;
const keep = (document: unknown) => localStorage.setItem(recoveryKey("p", "s"), JSON.stringify({ base: 1, at: 1, document }));

beforeEach(() => { localStorage.clear(); setBigStore(null); });

describe("a kept copy that cannot be read", () => {
  it("is offered repaired, saying what is left out", async () => {
    const d = serializeDocument(project());
    keep({ ...d, project: { ...d.project, brand: { colors: { text: "red" } } } });
    const [r] = await readRecoveries("p", emptyProject());
    expect(r!.project?.tokens.length).toBeGreaterThan(0);
    expect(r!.lost).toEqual(["part of the brand"]);
  });
  it("stays on offer after a lossy repair even when what is left matches the server", async () => {
    const d = serializeDocument(project());
    keep({ ...d, project: { ...d.project, brand: { colors: { text: "red" } } } });
    expect(await readRecoveries("p", project())).toHaveLength(1);
  });
  it("is kept for download when nothing can be made of it", async () => {
    keep({ schemaVersion: 1, project: "gone" });
    const [r] = await readRecoveries("p", emptyProject());
    expect(r!.project).toBeNull();
  });
});
