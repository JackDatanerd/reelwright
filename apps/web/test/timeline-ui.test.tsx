// @vitest-environment jsdom
// Session 12: the timeline in the real editor (fake backend, fake video clock, recording canvas), like editor-ui.test.tsx.
// Proves the logic of the keys and buttons; it does not prove drag and drop or pointer trimming in Chrome or Safari.
// (harness copied from editor-ui.test.tsx) a fake
// video clock and a recording canvas. It proves the logic; it does not prove Chrome or Safari (see PROGRESS.md).
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, setCaptionStyle, type Token } from "@reelwright/core";


const WORDS = ["one", "two", "three", "four", "five", "six"];
const tokens: Token[] = buildTokens({ assetId: "A", words: WORDS.map((text, i) => ({ text, startMs: i * 400, endMs: i * 400 + 350 })), durationMs: 2400 });
const startOf = (text: string) => tokens.find((t) => t.text === text)!.start;

const calls: string[] = [];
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
afterEach(() => { cleanup(); calls.length = 0; current = []; puts = 0; lastPut = null; saved = { version: null, document: null }; fontState.ok = true; fontState.gate = null; fontState.asked.length = 0; });

const editor = async (props: Partial<Parameters<typeof import("../app/project/editor").Editor>[0]> = {}) => {
  const { Editor } = await import("../app/project/editor");
  return render(<Editor projectId="p" transcribed={["A"]} durations={{ A: 2400, B: 3000 }} request={null} {...props} />);
};
const word = (t: string) => screen.getByRole("button", { name: t });
const video = () => document.querySelector("video") as HTMLVideoElement;
/** The media clock moves; the player follows on its next animation frame. */
const clock = (ms: number) => { video().currentTime = ms / 1000; };
const breaksBefore = (t: string) => (word(t).previousElementSibling as HTMLElement | null)?.getAttribute("data-caption-start") ?? null;


const clips = () => Array.from(document.querySelectorAll<HTMLElement>(".tl-clip"));
const labels = () => clips().map((c) => c.querySelector(".tl-label")!.textContent);
const total = () => document.querySelector(".tl-help")!.textContent!.match(/, ([\d.]+)s\./)![1];

async function ready() {
  await editor();
  await screen.findByRole("button", { name: "four" });
  await waitFor(() => expect(shown()).toBe("one two three four five six"));
  await waitFor(() => expect(clips()).toHaveLength(1));
}
async function splitAtFour() {
  fireEvent.click(word("four"));
  await waitFor(() => expect(word("four").className).toContain("active"));
  fireEvent.keyDown(word("four"), { key: "s" });
  await waitFor(() => expect(clips()).toHaveLength(2));
}

describe("timeline", () => {
  it("S splits the clip at the playhead without moving anything; the captions are the same as pressing Enter there", async () => {
    await ready();
    const before = total();
    await splitAtFour();
    expect(labels()).toEqual(["one two three", "four five six"]);
    expect(total()).toBe(before);
    // A clip start starts a caption: exactly what Enter on "four" gives.
    await waitFor(() => expect(shown()).toBe("four five six"));
    fireEvent.click(word("three")); // a seek back into the first clip
    await waitFor(() => expect(shown()).toBe("one two three"));
    fireEvent.click(word("four"));
    await waitFor(() => expect(shown()).toBe("four five six"));
  });

  it("splitting, then Undo, gives back one clip; the split is saved", async () => {
    await ready();
    await splitAtFour();
    await waitFor(() => expect(puts).toBeGreaterThan(0), { timeout: 4000 });
    await waitFor(() => expect((lastPut!.document.project as unknown as { sequence: unknown[] }).sequence).toHaveLength(2));
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(clips()).toHaveLength(1));
    fireEvent.keyDown(document.body, { key: "y", ctrlKey: true });
    await waitFor(() => expect(clips()).toHaveLength(2));
  });

  it("S with the playhead at the very start says why and changes nothing", async () => {
    await ready();
    clock(0);
    fireEvent.keyDown(document.body, { key: "s" });
    await waitFor(() => expect(screen.getByText(/Move the playhead into a clip/)).toBeTruthy());
    expect(clips()).toHaveLength(1);
  });

  it("Delete on a selected clip removes it and closes the gap; Undo brings it back", async () => {
    await ready();
    await splitAtFour();
    const before = total();
    const second = clips()[1]!;
    fireEvent.click(second);
    expect(second.getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(second, { key: "Delete" });
    await waitFor(() => expect(clips()).toHaveLength(1));
    expect(labels()).toEqual(["one two three"]);
    expect(Number(total())).toBeLessThan(Number(before));
    fireEvent.click(clips()[0]!);
    await waitFor(() => expect(shown()).toBe("one two three"));
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(clips()).toHaveLength(2));
    expect(total()).toBe(before);
  });

  it("Delete in the script still cuts words when a clip is selected on the timeline", async () => {
    await ready();
    await splitAtFour();
    fireEvent.click(clips()[1]!); // a clip is selected...
    fireEvent.click(word("five")); // ...then the person goes back to the script
    await waitFor(() => expect(word("five").className).toContain("active"));
    fireEvent.keyDown(word("five"), { key: "Delete" });
    await screen.findByRole("button", { name: "five (cut, click to bring back)" });
    expect(clips()).toHaveLength(2); // no clip was removed
  });

  it("will not remove the only clip", async () => {
    await ready();
    const only = clips()[0]!;
    fireEvent.click(only);
    fireEvent.keyDown(only, { key: "Delete" });
    await waitFor(() => expect(screen.getByText(/at least one clip/)).toBeTruthy());
    expect(clips()).toHaveLength(1);
  });

  it("Delete with no clip selected still cuts words in the script", async () => {
    await ready();
    fireEvent.click(word("two"));
    await waitFor(() => expect(word("two").className).toContain("active"));
    fireEvent.keyDown(word("two"), { key: "Delete" });
    await screen.findByRole("button", { name: "two (cut, click to bring back)" });
    expect(clips()).toHaveLength(1);
  });

  it("the arrow keys on a trim handle move the end and the start one word edge at a time", async () => {
    await ready();
    const end = () => document.querySelector<HTMLElement>(".tl-trim.end")!;
    fireEvent.keyDown(end(), { key: "ArrowLeft" }); // shorter
    await waitFor(() => expect(shown()).toBe("one two three four five"));
    fireEvent.keyDown(end(), { key: "ArrowLeft" });
    await waitFor(() => expect(shown()).toBe("one two three four"));
    fireEvent.keyDown(end(), { key: "ArrowRight" }); // longer again
    await waitFor(() => expect(shown()).toBe("one two three four five"));
    const start = () => document.querySelector<HTMLElement>(".tl-trim.start")!;
    fireEvent.keyDown(start(), { key: "ArrowRight" }); // shorter from the front
    await waitFor(() => expect(shown()).toBe("two three four five"));
    fireEvent.keyDown(start(), { key: "ArrowLeft" }); // longer again
    await waitFor(() => expect(shown()).toBe("one two three four five"));
    fireEvent.keyDown(start(), { key: "ArrowLeft" }); // already at the first word of the video: says so, no change
    await waitFor(() => expect(screen.getByText(/Nothing to change/)).toBeTruthy());
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(shown()).toBe("two three four five"));
  });

  it("Alt+arrow reorders clips; captions move with them and the length does not change", async () => {
    await ready();
    await splitAtFour();
    const before = total();
    fireEvent.keyDown(clips()[0]!, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(labels()).toEqual(["four five six", "one two three"]));
    expect(total()).toBe(before);
    fireEvent.click(clips()[0]!); // seeks to the start of the timeline, which is now "four five six"
    await waitFor(() => expect(shown()).toBe("four five six"));
    expect(video().currentTime * 1000).toBeCloseTo(startOf("four"), 0);
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => { errors.push(e.error); e.preventDefault(); };
    window.addEventListener("error", onError);
    fireEvent.keyDown(clips()[0]!, { key: "ArrowLeft", altKey: true }); // already first
    fireEvent.keyDown(clips()[1]!, { key: "ArrowRight", altKey: true }); // already last
    await new Promise((r) => setTimeout(r, 50));
    window.removeEventListener("error", onError);
    expect(errors).toEqual([]); // moving past either end is ignored, not an error
    expect(labels()).toEqual(["four five six", "one two three"]);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(labels()).toEqual(["one two three", "four five six"]));
  });

  it("clicking a clip selects it and moves the playhead to where it starts (snapped)", async () => {
    await ready();
    await splitAtFour();
    fireEvent.click(clips()[1]!);
    await waitFor(() => expect(video().currentTime * 1000).toBeCloseTo(startOf("four"), 0));
  });

  it("a click on the ruler snaps as a click on a clip does", async () => {
    await ready();
    await splitAtFour();
    const ruler = screen.getByTestId("ruler");
    const width = parseFloat((ruler as HTMLElement).style.width);
    const duration = Number(total()) * 1000;
    // two pixels past the start of the second line
    fireEvent.click(ruler, { clientX: (startOf("four") / duration) * width + 2 });
    await waitFor(() => expect(video().currentTime * 1000).toBeCloseTo(startOf("four"), 0));
  });

  it("is on the page once the project has loaded", async () => {
    await editor({ request: null });
    await screen.findByRole("button", { name: "four" });
    expect(document.querySelector(".timeline")).toBeTruthy();
  });
});
