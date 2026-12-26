// @vitest-environment jsdom
// Section 10: adding and hiding words, cursor split, arrow keys and preview guards in the real editor.
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, setCaptionStyle, type Project, type Token } from "@reelwright/core";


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

const loaded = async () => { await editor(); await screen.findByRole("button", { name: "four" }); };
const pickWord = async (t: string) => { fireEvent.click(word(t)); await waitFor(() => expect(word(t).className).toContain("active")); };
const project = () => (lastPut!.document.project as unknown as Project);
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("words in the script", () => {
  it("adds a word after the picked one, marks it estimated and saves it", async () => {
    await loaded();
    await pickWord("two");
    fireEvent.click(button("Add a word after"));
    const box = screen.getByLabelText("New word after two");
    fireEvent.change(box, { target: { value: "extra" } });
    fireEvent.blur(box);
    await waitFor(() => expect(word("extra").className).toContain("est"));
    await waitFor(() => expect(project()?.tokens.some((t) => t.text === "extra" && t.estimated)).toBe(true), { timeout: 8000 });
  });

  it("hides a word from the captions and shows it again", async () => {
    await loaded();
    await pickWord("two");
    fireEvent.click(button("Hide from captions"));
    await waitFor(() => expect(word("two").className).toContain("hidden-word"));
    await waitFor(() => expect(shown()).not.toContain("two"));
    fireEvent.click(button("Show in captions"));
    await waitFor(() => expect(word("two").className).not.toContain("hidden-word"));
  });

  it("Ctrl+Enter in the word box starts a caption there", async () => {
    await loaded();
    fireEvent.doubleClick(word("four"));
    const box = screen.getByLabelText("Edit word") as HTMLInputElement;
    expect(box.maxLength).toBe(100);
    box.setSelectionRange(0, 0);
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    fireEvent.blur(box);
    await waitFor(() => expect(breaksBefore("four")).toBe("user_break"));
  });

  it("Left and Right move from word to word", async () => {
    await loaded();
    await pickWord("two");
    fireEvent.keyDown(word("two"), { key: "ArrowRight" });
    await waitFor(() => expect(document.activeElement).toBe(word("three")));
    fireEvent.keyDown(word("three"), { key: "ArrowLeft" });
    await waitFor(() => expect(document.activeElement).toBe(word("two")));
  });
});
