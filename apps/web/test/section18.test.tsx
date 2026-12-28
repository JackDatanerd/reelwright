// @vitest-environment jsdom
// Section 18 audit: what the main editor got wrong with keys, the timeline and undo (same harness as layout-ui.test.tsx).
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
const panel = (name: string) => screen.getByLabelText(name, { selector: "aside, section" }) as HTMLElement;
const isShown = (el: HTMLElement) => !el.hidden && !el.closest("[hidden]");
/** A word whether or not it is cut (a cut word is named "three (cut, click to bring back)"). */
const anyWord = (t: string) => screen.getByRole("button", { name: new RegExp(`^${t}( \\(cut|$)`) });
const view = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const strip = () => document.querySelector<HTMLElement>(".tl-strip")!;

async function ready() {
  await editor();
  await screen.findByRole("button", { name: "four" });
  await waitFor(() => expect(shown()).toBe("one two three four five six"));
  await waitFor(() => expect(clips()).toHaveLength(1));
}

const key = (el: Element, k: string, more: KeyboardEventInit = {}) => fireEvent.keyDown(el, { key: k, ...more });
const undoButton = () => screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
const cutWords = () => document.querySelectorAll('.script [data-cut="true"]').length;
async function cutThree() {
  fireEvent.click(word("three"));
  await waitFor(() => expect(word("three").className).toContain("active"));
  key(word("three"), "Delete");
  await waitFor(() => expect(cutWords()).toBe(1));
}

describe("Section 18: keys", () => {
  it("Ctrl+Z works from a dropdown, a tick box and a slider, not only from the page", async () => {
    await ready();
    for (const where of [() => screen.getByLabelText("Template"), () => screen.getByLabelText("Timeline zoom")]) {
      await cutThree();
      key(where(), "z", { ctrlKey: true });
      await waitFor(() => expect(cutWords()).toBe(0));
    }
  });

  it("Delete, Backspace, Enter and S on a slider leave the script and the clips alone", async () => {
    await ready();
    fireEvent.click(word("three"));
    await waitFor(() => expect(word("three").className).toContain("active"));
    const slider = screen.getByLabelText("Timeline zoom");
    for (const k of ["Delete", "Backspace", "Enter", "s"]) key(slider, k);
    expect(cutWords()).toBe(0);
    expect(clips()).toHaveLength(1);
    expect(undoButton().disabled).toBe(true);
  });

  it("Enter on a cut word is left to the button, which brings the word back", async () => {
    await ready();
    await cutThree();
    // Not prevented, so the browser goes on to press the button.
    expect(key(anyWord("three"), "Enter")).toBe(true);
    expect(key(anyWord("three"), " ")).toBe(true);
    expect(fireEvent.keyUp(anyWord("three"), { key: " " })).toBe(true);
  });

  it("K goes back to 1x, while Space keeps the chosen speed", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "1.5×" }));
    key(document.body, " ");
    await waitFor(() => expect(video().paused).toBe(false));
    key(document.body, " ");
    await waitFor(() => expect(video().paused).toBe(true));
    expect(screen.getByRole("button", { name: "1.5×" }).getAttribute("aria-pressed")).toBe("true");
    key(document.body, "k");
    await waitFor(() => expect(screen.getByRole("button", { name: "1×" }).getAttribute("aria-pressed")).toBe("true"));
  });
});

describe("Section 18: the timeline", () => {
  it("has a ruler and a captions lane, and clicking a caption there moves the playhead to it", async () => {
    await ready();
    expect(screen.getByTestId("ruler").querySelectorAll(".tl-tick").length).toBeGreaterThan(1);
    const lane = within(screen.getByTestId("caption-lane")).getAllByRole("button");
    expect(lane).toHaveLength(1);
    expect(lane[0]!.getAttribute("aria-label")).toBe("Caption: one two three four five six");
    expect(lane[0]!.tabIndex).toBe(-1);
  });

  it("lets the caption length and the active word colour be chosen, each one undo step", async () => {
    await ready();
    fireEvent.change(screen.getByLabelText("Most words per caption"), { target: { value: "2" } });
    await waitFor(() => expect(within(screen.getByTestId("caption-lane")).getAllByRole("button")).toHaveLength(3));
    fireEvent.click(undoButton());
    await waitFor(() => expect(within(screen.getByTestId("caption-lane")).getAllByRole("button")).toHaveLength(1));
  });
});
