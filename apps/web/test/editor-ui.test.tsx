// @vitest-environment jsdom
// Session 6 "Done when", as far as a chat sandbox can check it: the real editor, with a fake backend, a fake
// video clock and a recording canvas. It proves the logic; it does not prove Chrome or Safari (see PROGRESS.md).
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, setCaptionStyle, type Token } from "@reelwright/core";


const WORDS = ["one", "two", "three", "four", "five", "six"];
const tokens: Token[] = buildTokens({ assetId: "A", words: WORDS.map((text, i) => ({ text, startMs: i * 400, endMs: i * 400 + 350 })), durationMs: 2400 });
const startOf = (text: string) => tokens.find((t) => t.text === text)!.start;

const calls: string[] = [];
/** The files the project still has. */
let existing = ["A", "B"];
let puts = 0;
let lastPut: { expectedVersion: number | null; document: { project: { captionStyle: unknown; tokens: unknown[] } } } | null = null;
/** What GET /document returns: nothing saved yet, or a document a test puts here. */
let saved: { version: number | null; document: unknown } = { version: null, document: null };
// The real loader needs a browser; here a test says whether the font "loads" and sees which fonts were asked for.
const fontState = vi.hoisted(() => ({ ok: true, asked: [] as string[], gate: null as Promise<void> | null }));
vi.mock("../lib/fonts", () => ({
  FONT_URL: (f: string) => `/fonts/${f}`,
  resetFontCache: () => {},
  ensureTemplateFont: async (t: { font: { family: string } }) => { fontState.asked.push(t.font.family); await fontState.gate; return fontState.ok; },
}));
vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: async (path: string, init?: { method?: string; body?: unknown }) => {
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (path.endsWith("/assets")) return { ids: existing };
      if (path.endsWith("/document/backup")) return { savedAt: "2026-12-01T00:00:00Z" };
      if (path.endsWith("/document")) { if (init?.method === "PUT") { puts++; lastPut = JSON.parse(JSON.stringify(init.body)); return {}; } return saved; }
      if (path === "/api/assets/A/transcript") return { tokens };
      const m = /^\/api\/assets\/(\w+)\/playback$/.exec(path);
      if (m) return { videoUrl: `https://r2.example/${m[1]}.mp4` };
      throw new Error(`unexpected ${path}`);
    },
  };
});

// ---- a media element with a clock the test controls, and a canvas that remembers what it was asked to draw ----
const media = new WeakMap<object, { t: number; paused: boolean }>();
const m = (el: object) => { let s = media.get(el); if (!s) media.set(el, (s = { t: 0, paused: true })); return s; };
let current: string[] = [];
let clears = 0;
const ctx = {
  font: "", fillStyle: "", strokeStyle: "", lineWidth: 0, lineJoin: "", textAlign: "", textBaseline: "", globalAlpha: 1,
  save() {}, restore() {}, translate() {}, scale() {}, beginPath() {}, moveTo() {}, arcTo() {}, closePath() {}, fill() {},
  clearRect() { current = []; clears++; }, strokeText() {},
  fillText(t: string) { current.push(t); }, measureText: (t: string) => ({ width: t.length * 30 }),
};
/** What a viewer reads on the canvas right now. */
const shown = () => current.join(" ");
/** The same words, as the page publishes them for browser tests. */
const published = () => document.querySelector("canvas")?.dataset.caption;

beforeAll(() => {
  configure({ asyncUtilTimeout: 4000 }); // a slow CI machine should not fail a correct test
  const P = HTMLMediaElement.prototype;
  Object.defineProperty(P, "currentTime", { configurable: true, get() { return m(this).t; }, set(v: number) { m(this).t = v; } });
  Object.defineProperty(P, "paused", { configurable: true, get() { return m(this).paused; } });
  Object.defineProperty(P, "ended", { configurable: true, get() { return false; } });
  P.play = function () { m(this).paused = false; return Promise.resolve(); };
  P.pause = function () { m(this).paused = true; };
  P.load = function (this: HTMLMediaElement) { m(this).t = 0; queueMicrotask(() => this.dispatchEvent(new Event("loadedmetadata"))); };
  HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as HTMLCanvasElement["getContext"];
});
afterEach(() => { cleanup(); localStorage.clear(); existing = ["A", "B"]; calls.length = 0; current = []; puts = 0; lastPut = null; saved = { version: null, document: null }; fontState.ok = true; fontState.gate = null; fontState.asked.length = 0; });

const editor = async (props: Partial<Parameters<typeof import("../app/project/editor").Editor>[0]> = {}) => {
  const { Editor } = await import("../app/project/editor");
  return render(<Editor projectId="p" transcribed={["A"]} durations={{ A: 2400, B: 3000 }} request={null} {...props} />);
};
const word = (t: string) => screen.getByRole("button", { name: t });
const video = () => document.querySelector("video") as HTMLVideoElement;
/** The media clock moves; the player follows on its next animation frame. */
const clock = (ms: number) => { video().currentTime = ms / 1000; };
const breaksBefore = (t: string) => (word(t).previousElementSibling as HTMLElement | null)?.getAttribute("data-caption-start") ?? null;

describe("edits this browser kept", () => {
  const mine = () => serializeDocument({ ...setCaptionStyle(addTranscript(emptyProject(), "A", tokens).project, { templateId: "kinetic-pop" }), version: 9 });
  const keep = () => localStorage.setItem("rw-recovery:p", JSON.stringify({ base: null, at: Date.now(), document: mine() }));

  it("offers them, and restoring saves them as one edit that Undo takes back", async () => {
    keep();
    await editor();
    fireEvent.click(await screen.findByRole("button", { name: "Restore them" }));
    await waitFor(() => expect(lastPut?.document.project.captionStyle).toMatchObject({ templateId: "kinetic-pop" }), { timeout: 4000 });
    expect(screen.queryByRole("button", { name: "Restore them" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(lastPut?.document.project.captionStyle).not.toMatchObject({ templateId: "kinetic-pop" }), { timeout: 4000 });
  });

  it("leaves out what used a file deleted since, so the copy can still be saved", async () => {
    keep();
    existing = ["B"];
    await editor();
    fireEvent.click(await screen.findByRole("button", { name: "Restore them" }));
    await screen.findByText(/has been deleted since/);
    await waitFor(() => expect(lastPut?.document.project.captionStyle).toMatchObject({ templateId: "kinetic-pop" }), { timeout: 4000 });
    expect(lastPut!.document.project.tokens).toEqual([]);
  });

  it("keeps a copy that could only be restored in part, since its download cannot be confirmed", async () => {
    const d = mine();
    localStorage.setItem("rw-recovery:p", JSON.stringify({ base: null, at: Date.now(), document: { ...d, project: { ...d.project, brand: { colors: { text: "red" } } } } }));
    URL.createObjectURL = () => "blob:x";
    URL.revokeObjectURL = () => {};
    await editor();
    fireEvent.click(await screen.findByRole("button", { name: "Restore them" }));
    await waitFor(() => expect(lastPut?.document.project.captionStyle).toMatchObject({ templateId: "kinetic-pop" }), { timeout: 4000 });
    expect(localStorage.getItem("rw-recovery:p")).not.toBeNull();
  });

  it("restores a copy too large to save, as the offer says, so that room can then be made", async () => {
    const doc = mine();
    const extra = Array.from({ length: 30_000 }, (_, i) => ({ id: `B:${i}`, assetId: "B", kind: "word" as const, start: i * 10, end: i * 10 + 5, text: "w", pin: "p".repeat(200) }));
    const big = { ...doc, project: { ...doc.project, tokens: [...doc.project.tokens, ...extra] } };
    const { setBigStore } = await import("../lib/recovery");
    const held = new Map([["rw-recovery:p:old", JSON.stringify({ base: null, at: Date.now(), document: big })]]);
    setBigStore({ put: async (k, v) => { held.set(k, v); }, delete: async (k) => { held.delete(k); }, entries: async () => [...held] });
    try {
      await editor();
      fireEvent.click(await screen.findByRole("button", { name: "Restore them" }));
      // It is in the editor and being sent (the server is what says it is too big), and the old copy stays.
      await waitFor(() => expect(lastPut?.document.project.tokens.length).toBeGreaterThan(30_000), { timeout: 20_000 });
      expect(screen.queryByText(/that change was not made/)).toBeNull();
      expect(held.has("rw-recovery:p:old")).toBe(true);
    } finally { setBigStore(undefined); }
  }, 60_000);

  it("keeps the offer's copy while other saves succeed, and drops it on Discard", async () => {
    keep();
    await editor();
    await screen.findByRole("button", { name: "Discard" });
    await waitFor(() => expect(puts).toBeGreaterThan(0), { timeout: 4000 });
    expect(localStorage.getItem("rw-recovery:p")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(localStorage.getItem("rw-recovery:p")).toBeNull();
  });
});

describe("preview and caption keys", () => {
  it("shows the first caption, jumps to a clicked word, and Enter starts a caption exactly on it", async () => {
    await editor();
    await screen.findByRole("button", { name: "four" });
    await waitFor(() => expect(shown()).toBe("one two three four five six"));

    fireEvent.click(word("four"));
    await waitFor(() => expect(word("four").className).toContain("active"));
    expect(video().currentTime * 1000).toBeCloseTo(startOf("four"), 0);
    expect(breaksBefore("four")).toBeNull();

    fireEvent.keyDown(word("four"), { key: "Enter" });
    await waitFor(() => expect(breaksBefore("four")).toBe("user_break"));
    // The playhead is on "four", so the caption on screen is the one that now starts there.
    await waitFor(() => expect(shown()).toBe("four five six"));
    expect(published()).toBe("four five six");

    // One millisecond earlier it is still the first caption; at the word's start it is the new one.
    clock(startOf("four") - 1);
    await waitFor(() => expect(shown()).toBe("one two three"));
    clock(startOf("four"));
    await waitFor(() => expect(shown()).toBe("four five six"));
  });

  it("Backspace joins the caption to the one before; undo and redo bring the break back and take it away", async () => {
    await editor();
    await screen.findByRole("button", { name: "four" });
    fireEvent.click(word("four"));
    await waitFor(() => expect(word("four").className).toContain("active"));
    fireEvent.keyDown(word("four"), { key: "Enter" });
    await waitFor(() => expect(shown()).toBe("four five six"));

    fireEvent.keyDown(word("four"), { key: "Backspace" });
    await waitFor(() => expect(shown()).toBe("one two three four five six"));
    expect(breaksBefore("four")).toBeNull();

    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(breaksBefore("four")).toBe("user_break"));
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(breaksBefore("four")).toBeNull());
    await waitFor(() => expect(shown()).toBe("one two three four five six"));
  });

  it("says why Enter did nothing: no word chosen yet, or the caption already starts there", async () => {
    await editor();
    await screen.findByRole("button", { name: "one" });
    fireEvent.keyDown(document.body, { key: "Enter" }); // before the first frame is up there is no word under the playhead
    await screen.findByText(/Click a word, or pause on one/i);
    await waitFor(() => expect(word("one").className).toContain("active"));
    fireEvent.keyDown(document.body, { key: "Enter" }); // the playhead is now on "one", the first word of the clip
    await screen.findByText(/always starts at the start of a clip/i);
  });

  it("a word pressed the moment the script appears keeps the playhead there", async () => {
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
    const before = g.IS_REACT_ACT_ENVIRONMENT;
    g.IS_REACT_ACT_ENVIRONMENT = false; // as in a browser: effects run later, so a press can get in first
    try {
      const clicked = new Promise<HTMLButtonElement>((resolve) => {
        const seen = new MutationObserver(() => {
          const b = [...document.querySelectorAll("button")].find((x) => x.textContent === "four");
          if (b) { seen.disconnect(); b.click(); resolve(b); }
        });
        seen.observe(document.body, { childList: true, subtree: true });
      });
      await editor();
      const four = await clicked;
      await new Promise((r) => setTimeout(r, 300));
      expect(four.className).toContain("active");
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = before;
    }
  });

  it("Space plays and pauses, K pauses, and the highlight follows the clock", async () => {
    await editor();
    await screen.findByRole("button", { name: "three" });
    await waitFor(() => expect(shown()).not.toBe(""));
    fireEvent.keyDown(document.body, { key: " " });
    await waitFor(() => expect(video().paused).toBe(false));
    clock(startOf("five") + 10);
    await waitFor(() => expect(word("five").className).toContain("active"));
    fireEvent.keyDown(document.body, { key: "k" });
    expect(video().paused).toBe(true);
    fireEvent.keyDown(document.body, { key: "l" });
    await waitFor(() => expect(video().paused).toBe(false));
  });

  it("keys are left alone while typing a spelling fix, and Enter there does not split", async () => {
    await editor();
    await screen.findByRole("button", { name: "three" });
    fireEvent.doubleClick(word("three"));
    const input = await screen.findByLabelText("Edit word");
    fireEvent.keyDown(input, { key: " " });
    fireEvent.keyDown(input, { key: "Backspace" });
    expect(video().paused).toBe(true);
    fireEvent.change(input, { target: { value: "tree" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByRole("button", { name: "tree" });
    expect(document.querySelectorAll("[data-caption-start]").length).toBe(0); // no break was added
  });

  it("the clip list's Play button drives the same player, including a clip with no transcript yet", async () => {
    const { rerender } = await editor();
    await screen.findByRole("button", { name: "one" });
    await waitFor(() => expect(shown()).not.toBe(""));
    const { Editor } = await import("../app/project/editor");

    rerender(<Editor projectId="p" transcribed={["A"]} durations={{ A: 2400, B: 3000 }} request={{ assetId: "B", n: 1 }} />);
    await screen.findByText(/Previewing one clip without captions/);
    await waitFor(() => expect(video().src).toContain("B.mp4"));
    await waitFor(() => expect(video().paused).toBe(false));
    await waitFor(() => expect(shown()).toBe("")); // no captions on a clip that has no transcript
    expect(document.querySelectorAll("video:not([data-testid=standby-video])").length).toBe(1); // one preview (the parked standby element is separate)

    // Clicking a word returns to the script and its video.
    fireEvent.click(word("three"));
    await waitFor(() => expect(video().src).toContain("A.mp4"));
    await waitFor(() => expect(screen.queryByText(/Previewing one clip/)).toBeNull());
    await waitFor(() => expect(word("three").className).toContain("active"));
  });

  it("Delete cuts the word being spoken, a crossed-out word brings it back with one click, and undo works", async () => {
    await editor();
    await screen.findByRole("button", { name: "three" });
    await waitFor(() => expect(shown()).toBe("one two three four five six"));
    fireEvent.click(word("three"));
    await waitFor(() => expect(word("three").className).toContain("active"));

    fireEvent.keyDown(word("three"), { key: "Delete" });
    const cutWord = await screen.findByRole("button", { name: "three (cut, click to bring back)" });
    expect(cutWord.className).toContain("cut");
    await waitFor(() => expect(shown()).toBe("one two four five six")); // the preview and its captions no longer have it
    await screen.findByText(/Cut 1 word/);

    fireEvent.click(cutWord);
    await screen.findByRole("button", { name: "three" });
    await waitFor(() => expect(shown()).toBe("one two three four five six"));
    await screen.findByText(/Brought back 1 word/);

    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true }); // undo the restore: cut again
    await screen.findByRole("button", { name: "three (cut, click to bring back)" });
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true }); // undo the cut
    await screen.findByRole("button", { name: "three" });
  });

  it("Shift+click picks a stretch of words; the Cut button cuts them; Bring all cuts back undoes every cut; the cut is saved", async () => {
    await editor();
    await screen.findByRole("button", { name: "two" });
    fireEvent.click(word("two"));
    await waitFor(() => expect(word("two").className).toContain("active"));
    fireEvent.click(word("four"), { shiftKey: true });
    await waitFor(() => expect(word("three").className).toContain("selected"));
    expect(word("two").className).toContain("selected");
    expect(word("four").className).toContain("selected");

    fireEvent.click(screen.getByRole("button", { name: "Cut the picked words" }));
    await waitFor(() => expect(shown()).toBe("one five six"));
    await screen.findByText(/Cut 3 words/);
    // Wait for the save that holds the cut: on a slow machine the first save seen is the one made when the project loads.
    await waitFor(() => {
      const doc = lastPut!.document as unknown as { project: { sequence: Array<{ removed: string[] }> } };
      expect(doc.project.sequence[0]!.removed.length).toBeGreaterThanOrEqual(3);
    }, { timeout: 8000 });

    fireEvent.click(screen.getByRole("button", { name: "Bring all cuts back" }));
    await waitFor(() => expect(shown()).toBe("one two three four five six"));
    expect((screen.getByRole("button", { name: "Bring all cuts back" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Delete with no word chosen says what to do, and changes nothing", async () => {
    await editor();
    await screen.findByRole("button", { name: "one" });
    fireEvent.keyDown(document.body, { key: "Delete" });
    await waitFor(() => expect(shown()).toBe("one two three four five six"));
    expect(document.querySelectorAll("[data-cut]").length).toBe(0);
  });

  it("autosaves the split", async () => {
    await editor();
    await screen.findByRole("button", { name: "four" });
    fireEvent.click(word("four"));
    await waitFor(() => expect(word("four").className).toContain("active"));
    fireEvent.keyDown(word("four"), { key: "Enter" });
    await waitFor(() => expect(puts).toBeGreaterThan(0), { timeout: 8000 }); // an 0.8 s autosave delay; generous because the whole suite runs in parallel
  });
});

// ---- Session 7: templates ----
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const selected = (label: string) => (screen.getByLabelText(label) as HTMLSelectElement).value;
const scriptWords = () => Array.from(document.querySelectorAll("button.word")).map((b) => b.textContent);
const undoButton = () => screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;

describe("caption templates", () => {
  it("starts on Subtitle, which shows the words exactly as typed", async () => {
    await editor();
    await screen.findByRole("button", { name: "four" });
    await waitFor(() => expect(shown()).toBe("one two three four five six"));
    expect(selected("Template")).toBe("subtitle");
    expect(document.querySelector("canvas")?.dataset.template).toBe("subtitle");
    expect(fontState.asked).toEqual(["inter"]);
  });

  it("First Pop Highlight shows UPPER CASE words in shorter, balanced captions, and its font is loaded", async () => {
    await editor();
    await screen.findByRole("button", { name: "four" });
    await waitFor(() => expect(shown()).toBe("one two three four five six"));
    pick("Template", "first-pop");
    await waitFor(() => expect(shown()).toBe("ONE TWO THREE"));
    expect(document.querySelector("canvas")?.dataset.template).toBe("first-pop");
    expect(fontState.asked).toContain("montserrat");
    clock(startOf("four"));
    await waitFor(() => expect(shown()).toBe("FOUR FIVE SIX"));
  });

  it("DONE WHEN: switching templates and back keeps the words and the break you set", async () => {
    await editor();
    await screen.findByRole("button", { name: "four" });
    fireEvent.click(word("four"));
    await waitFor(() => expect(word("four").className).toContain("active"));
    fireEvent.keyDown(word("four"), { key: "Enter" });
    await waitFor(() => expect(breaksBefore("four")).toBe("user_break"));
    await waitFor(() => expect(shown()).toBe("four five six"));
    const wordsBefore = scriptWords();
    expect(wordsBefore).toEqual(WORDS);

    for (const id of ["first-pop", "boxed-word", "subtitle"]) {
      pick("Template", id);
      await waitFor(() => expect(document.querySelector("canvas")?.dataset.template).toBe(id));
      // Same words, same break, and the caption on screen at that word still starts with it.
      expect(scriptWords()).toEqual(wordsBefore);
      expect(breaksBefore("four")).toBe("user_break");
      clock(startOf("four"));
      await waitFor(() => expect(shown().toLowerCase().startsWith("four")).toBe(true));
      clock(startOf("four") - 1);
      await waitFor(() => expect(shown().toLowerCase().endsWith("four")).toBe(false));
    }
    // Back on Subtitle: exactly what it was.
    clock(startOf("four"));
    await waitFor(() => expect(shown()).toBe("four five six"));
    clock(startOf("four") - 1);
    await waitFor(() => expect(shown()).toBe("one two three"));
  });

  it("choosing the template that is already shown is not an edit", async () => {
    await editor();
    await screen.findByRole("button", { name: "four" });
    expect(undoButton().disabled).toBe(true);
    pick("Template", "subtitle");
    expect(undoButton().disabled).toBe(true);
    pick("Template", "boxed-word");
    await waitFor(() => expect(undoButton().disabled).toBe(false));
  });

  it("undo and redo walk back through template choices", async () => {
    await editor();
    await screen.findByRole("button", { name: "four" });
    pick("Template", "first-pop");
    pick("Template", "boxed-word");
    await waitFor(() => expect(selected("Template")).toBe("boxed-word"));
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(selected("Template")).toBe("first-pop"));
    await waitFor(() => expect(shown()).toBe("ONE TWO THREE"));
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(selected("Template")).toBe("subtitle"));
    fireEvent.keyDown(document.body, { key: "y", ctrlKey: true });
    await waitFor(() => expect(selected("Template")).toBe("first-pop"));
  });

  it("Letters and Punctuation change only how words are shown, and 'template's own' goes back", async () => {
    await editor();
    await screen.findByRole("button", { name: "four" });
    pick("Template", "first-pop");
    await waitFor(() => expect(shown()).toBe("ONE TWO THREE"));
    expect((screen.getByLabelText("Letters") as HTMLSelectElement).options[0]!.text).toBe("Template's own (UPPER CASE)");
    pick("Letters", "lower");
    await waitFor(() => expect(shown()).toBe("one two three"));
    pick("Letters", "title");
    await waitFor(() => expect(shown()).toBe("One Two Three"));
    pick("Letters", "");
    await waitFor(() => expect(shown()).toBe("ONE TWO THREE"));
    expect(scriptWords()).toEqual(WORDS); // the script keeps the words as transcribed
  });

  it("autosaves the choice with the project, and nothing but the choice", async () => {
    await editor();
    await screen.findByRole("button", { name: "four" });
    pick("Template", "boxed-word");
    pick("Letters", "upper");
    await waitFor(() => expect(lastPut?.document.project.captionStyle).toEqual({ templateId: "boxed-word", case: "upper" }), { timeout: 8000 });
    expect((lastPut!.document.project.tokens as Token[]).filter((t) => t.kind === "word").map((t) => t.text)).toEqual(WORDS);
  });

  it("opens a saved project with its template, and an old project with no template as Subtitle", async () => {
    const base = addTranscript(emptyProject(), "A", tokens).project;
    const styled = { ...setCaptionStyle(base, { templateId: "boxed-word", case: "upper" }), version: 7 };
    saved = { version: 7, document: serializeDocument(styled) };
    await editor();
    await screen.findByRole("button", { name: "four" });
    await waitFor(() => expect(selected("Template")).toBe("boxed-word"));
    expect(selected("Letters")).toBe("upper");
    await waitFor(() => expect(shown()).toBe("ONE TWO THREE"));
    cleanup();

    saved = { version: 3, document: serializeDocument({ ...base, version: 3 }) };
    await editor();
    await screen.findByRole("button", { name: "four" });
    expect(selected("Template")).toBe("subtitle");
    await waitFor(() => expect(shown()).toBe("one two three four five six"));
  });

  it("a saved style with an unknown template does not break the page: it shows Subtitle", async () => {
    const base = addTranscript(emptyProject(), "A", tokens).project;
    saved = { version: 4, document: serializeDocument({ ...base, captionStyle: { templateId: "retired-template", case: "sparkle" }, version: 4 }) };
    await editor();
    await screen.findByRole("button", { name: "four" });
    expect(selected("Template")).toBe("subtitle");
    await waitFor(() => expect(shown()).toBe("one two three four five six"));
  });

  it("redraws the caption when its font finishes loading, so a first draw in the fallback font does not stay", async () => {
    let open!: () => void;
    fontState.gate = new Promise<void>((r) => { open = r; });
    await editor();
    await screen.findByRole("button", { name: "four" });
    await waitFor(() => expect(shown()).toBe("one two three four five six"));
    await new Promise((r) => setTimeout(r, 100)); // several animation frames pass; nothing changes, so nothing is redrawn
    const before = clears;
    open();
    await waitFor(() => expect(clears).toBeGreaterThan(before));
  });

  it("says so when a font cannot be loaded, and still shows captions", async () => {
    fontState.ok = false;
    await editor();
    await screen.findByRole("button", { name: "four" });
    await screen.findByText(/caption font could not be loaded/i);
    await waitFor(() => expect(shown()).toBe("one two three four five six"));
    fontState.ok = true;
    pick("Template", "first-pop");
    await waitFor(() => expect(screen.queryByText(/caption font could not be loaded/i)).toBeNull());
  });

  it("splitting uses the template's limits: under First Pop a caption already starts at \"four\", under Subtitle it does not", async () => {
    await editor();
    await screen.findByRole("button", { name: "four" });
    pick("Template", "first-pop");
    await waitFor(() => expect(shown()).toBe("ONE TWO THREE"));
    await waitFor(() => expect(breaksBefore("four")).toBe("auto"));
    fireEvent.click(word("four"));
    await waitFor(() => expect(word("four").className).toContain("active"));
    fireEvent.keyDown(word("four"), { key: "Enter" });
    await screen.findByText(/already starts/i);
    // Under Subtitle the same word is in the middle of a caption, and the split works.
    pick("Template", "subtitle");
    await waitFor(() => expect(breaksBefore("four")).toBeNull());
    fireEvent.keyDown(word("four"), { key: "Enter" });
    await waitFor(() => expect(breaksBefore("four")).toBe("user_break"));
  });
});

describe("clean-up", () => {
  // "one", a 2 s pause, "um", then "two": both kinds of suggestion.
  const rough: Token[] = buildTokens({ assetId: "A", words: [{ text: "one", startMs: 0, endMs: 300 }, { text: "um", startMs: 2300, endMs: 2500 }, { text: "two", startMs: 2550, endMs: 2900 }], durationMs: 2900 });
  const open = async () => {
    saved = { version: 1, document: serializeDocument({ ...addTranscript(emptyProject(), "A", rough).project, version: 1 }) };
    await editor();
    await screen.findByRole("button", { name: "um" });
  };
  const project = () => (lastPut!.document as unknown as { project: { tokens: Array<{ hold?: boolean }>; sequence: Array<{ removed: string[]; tightened?: string[] }>; audio?: unknown } }).project;
  const autosaved = (check: () => void) => waitFor(check, { timeout: 8000 });

  it("changes nothing until Remove is pressed; a click on the word and on the pause brings each back", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Clean up fillers and pauses" }));
    expect(screen.getByRole("list", { name: "Suggested removals" }).children.length).toBe(2);
    expect(puts).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Remove 2 ticked" }));
    await screen.findByRole("button", { name: /um \(cut/ });
    screen.getByRole("button", { name: /Pause 2\.0s, shortened/ });
    await autosaved(() => expect(project().sequence[0]).toMatchObject({ removed: [rough[2]!.id], tightened: [rough[1]!.id] }));

    fireEvent.click(screen.getByRole("button", { name: /um \(cut/ }));
    await screen.findByRole("button", { name: "um" });
    fireEvent.click(screen.getByRole("button", { name: /shortened/ }));
    await screen.findByRole("button", { name: "Pause 2.0s" });
    await autosaved(() => { expect(project().sequence[0]!.removed).toEqual([]); expect(project().sequence[0]!.tightened).toBeUndefined(); });
  }, 20_000);

  it("an unticked filler stays, and Undo takes back the whole clean-up", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Clean up fillers and pauses" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Cut “um”/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove 1 ticked" }));
    await screen.findByRole("button", { name: /shortened/ });
    screen.getByRole("button", { name: "um" });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByRole("button", { name: "Pause 2.0s" });
  });

  it("a held pause is not suggested", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Pause 2.0s" }));
    await screen.findByRole("button", { name: "Pause 2.0s, held" });
    fireEvent.click(screen.getByRole("button", { name: "Clean up fillers and pauses" }));
    expect(screen.getByRole("list", { name: "Suggested removals" }).children.length).toBe(1);
    await autosaved(() => expect(project().tokens[1]!.hold).toBe(true));
  }, 20_000);

  it("leaves Enter and Space to a focused pause button", async () => {
    await open();
    const pause = screen.getByRole("button", { name: "Pause 2.0s" });
    for (const key of ["Enter", " "]) expect(fireEvent.keyDown(pause, { key }), key).toBe(true); // true: the browser still gets to "click" it
    expect(video().paused).toBe(true);
  });

  it("listening plays the suggestion without saving it", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Clean up fillers and pauses" }));
    fireEvent.click(screen.getByRole("button", { name: /^Listen: Shorten a pause/ }));
    await waitFor(() => expect(video().paused).toBe(false));
    screen.getByRole("button", { name: /shortened/ });
    fireEvent.click(screen.getByRole("button", { name: /^Stop:/ }));
    await screen.findByRole("button", { name: "Pause 2.0s" });
    expect(puts).toBe(0);
  });

  it("saves the sound settings; loudness starts on", async () => {
    await open();
    const loud = screen.getByRole("checkbox", { name: "Even loudness" }) as HTMLInputElement;
    expect(loud.checked).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Reduce background noise" }));
    await autosaved(() => expect(project().audio).toEqual({ loudness: true, denoise: true }));
  }, 20_000);
});

describe("a saved project that cannot be read", () => {
  it("says so, and offers the earlier copy", async () => {
    saved = { version: 3, document: { schemaVersion: 1, project: { tokens: "gone" } } };
    await editor();
    await waitFor(() => expect(screen.getByRole("button", { name: /Restore the copy saved/ })).toBeTruthy());
    expect(document.body.textContent).toContain("cannot be read");
    expect(puts).toBe(0);
  });
});
