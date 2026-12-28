import { describe, expect, it } from "vitest";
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
  it("is kept, not offered, when a newer version wrote it", async () => {
    const stored = new Map<string, string>();
    Object.assign(globalThis, { localStorage: new Proxy({
      getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k),
    }, { ownKeys: () => [...stored.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }) });
    const { keepRecovery, readRecoveries, recoveryKey } = await import("../lib/recovery");
    await keepRecovery("p", "a", setPublish(project, { title: "mine" }), 1);
    const key = recoveryKey("p", "a");
    const v = JSON.parse(stored.get(key)!) as { document: { project: Record<string, unknown> } };
    v.document.project.stickers = [];
    stored.set(key, JSON.stringify(v));
    expect(await readRecoveries("p", project)).toEqual([]);
    expect(stored.has(key)).toBe(true);
  });
});
