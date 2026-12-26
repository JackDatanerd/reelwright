import { describe, expect, it, vi } from "vitest";
import { addTranscript, createHistory, removeTranscript, transcriptTokens, type Project } from "@reelwright/core";
import { createSaver, emptyProject, mergeTranscript, type SaveState } from "../lib/editor";

const at = (version: number): Project => ({ ...emptyProject(), version });
const fail = (status: number, code = "") => Object.assign(new Error(code), { status, code });

describe("saving after a refusal", () => {
  it("a refused document is not the end: the next edit is saved", async () => {
    vi.useFakeTimers();
    const states: SaveState[] = [];
    const sent: number[] = [];
    let refuse = true;
    const saver = createSaver(null, async (b) => {
      sent.push((b.document as { project: Project }).project.version);
      if (refuse) throw fail(413, "document_too_large");
    }, (s) => states.push(s), 10);
    saver.schedule(at(1));
    await vi.advanceTimersByTimeAsync(20);
    expect([states.at(-1), saver.refusal()]).toEqual(["rejected", "document_too_large"]);
    await vi.advanceTimersByTimeAsync(60_000); // the same thing is not sent over and over
    expect(sent).toEqual([1]);
    refuse = false;
    saver.schedule(at(2));
    await vi.advanceTimersByTimeAsync(20);
    expect([states.at(-1), sent, saver.version(), saver.dirty()]).toEqual(["saved", [1, 2], 2, false]);
    vi.useRealTimers();
  });

  it("an edit made while a save is in flight is still sent after the editor closes", async () => {
    vi.useFakeTimers();
    const sent: number[] = [];
    let answer = () => {};
    const saver = createSaver(null, (b) => {
      sent.push((b.document as { project: Project }).project.version);
      return new Promise<void>((done) => { answer = done; });
    }, () => {}, 10);
    saver.schedule(at(1));
    await vi.advanceTimersByTimeAsync(20);
    saver.schedule(at(2));
    saver.dispose();
    saver.schedule(at(3)); // nothing new is taken once it is closed
    answer();
    await vi.advanceTimersByTimeAsync(20);
    expect(sent).toEqual([1, 2]);
    vi.useRealTimers();
  });
});

describe("a removed script stays removed", () => {
  const tokens = transcriptTokens({ assetId: "a1", words: [{ text: "hello", startMs: 0, endMs: 400 }], durationMs: 500 });
  it("a transcript that is loaded again is not merged back", () => {
    const p = removeTranscript(addTranscript(emptyProject(), "a1", tokens).project, "a1").project;
    const h = createHistory(p);
    expect(mergeTranscript(h, "a1", tokens)).toBe(h);
    expect(p.excluded).toEqual(["a1"]);
  });
});
