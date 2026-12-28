import { beforeEach, describe, expect, it } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, setPublish } from "@reelwright/core";
import { LoadProblem, readDocument } from "../lib/editor";

const project = addTranscript(emptyProject(), "A", buildTokens({ assetId: "A", words: [{ text: "one", startMs: 0, endMs: 300 }] })).project;
const wire = () => JSON.parse(JSON.stringify(serializeDocument(project))) as { schemaVersion: number; project: Record<string, unknown> };
const kind = (document: unknown) => {
  try { readDocument({ version: 1, document }); return "read"; } catch (e) { return e instanceof LoadProblem ? e.kind : "other"; }
};

describe("opening a saved project", () => {
  it("tells a newer project from a broken one", () => {
    expect(kind(wire())).toBe("read");
    const newer = wire();
    newer.project.stickers = [];
    expect(kind(newer)).toBe("newer");
    const broken = wire();
    broken.project.sequence = "gone";
    expect(kind(broken)).toBe("unreadable");
  });
});

describe("the copy kept in this browser", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) } });
  });
  it("is kept, not offered, when a newer version wrote it", async () => {
    const { keepRecovery, readRecovery } = await import("../lib/recovery");
    keepRecovery("p", setPublish(project, { title: "mine" }), 1);
    const key = "rw-recovery:p";
    const v = JSON.parse(store.get(key)!) as { document: { project: Record<string, unknown> } };
    v.document.project.stickers = [];
    store.set(key, JSON.stringify(v));
    expect(readRecovery("p", project)).toBeNull();
    expect(store.has(key)).toBe(true);
  });
});
