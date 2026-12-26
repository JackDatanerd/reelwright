import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHistory, commit, undo, tryEditWord, type Token } from "@reelwright/core";
import { createSaver, emptyProject, mergeTranscript, readDocument, type SaveState } from "../lib/editor";

const tokens: Token[] = [{ id: "a-w0", assetId: "a", kind: "word", start: 0, end: 300, text: "helo" }];
const merged = () => mergeTranscript(createHistory(emptyProject()), "a", tokens);
const edited = () => tryEditWord(merged().present, "a-w0", "hello").project;

describe("editor state", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("survives a save and reload, and undo keeps the transcript", async () => {
    let body: any;
    const saver = createSaver(null, async (b) => { body = JSON.parse(JSON.stringify(b)); }, () => {});
    saver.schedule(edited());
    await vi.advanceTimersByTimeAsync(800);
    expect(body.expectedVersion).toBeNull();
    const back = readDocument({ version: body.document.project.version, document: body.document });
    expect(back.project.tokens[0]!.text).toBe("hello");
    const h = undo(commit(merged(), edited()));
    expect(h.present.tokens[0]!.text).toBe("helo");
    expect(mergeTranscript(h, "a", tokens)).toBe(h);
  });

  it("stops on a conflict and retries a network failure", async () => {
    const states: SaveState[] = [];
    const put = vi.fn().mockRejectedValueOnce({ status: 0 }).mockRejectedValueOnce({ status: 409 });
    const saver = createSaver(null, put, (s) => states.push(s));
    saver.schedule(edited());
    await vi.advanceTimersByTimeAsync(800 + 5000);
    expect(states.at(-1)).toBe("conflict");
    saver.schedule({ ...edited(), version: 99 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(put).toHaveBeenCalledTimes(2);
    expect(saver.dirty()).toBe(true);
  });
});

describe("a save whose answer was lost", () => {
  it("is sent again unchanged before anything newer", async () => {
    vi.useFakeTimers();
    const sent: number[] = [];
    let fail = true;
    const s = createSaver(null, async (b) => {
      sent.push((b.document as { project: { version: number } }).project.version);
      if (fail) { fail = false; throw new Error("network"); }
    }, () => {}, 10, 50);
    s.schedule({ ...emptyProject(), version: 1 });
    await vi.advanceTimersByTimeAsync(10);
    s.schedule({ ...emptyProject(), version: 2 });
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toEqual([1, 1, 2]);
    vi.useRealTimers();
  });
});
