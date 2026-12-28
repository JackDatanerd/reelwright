// @vitest-environment jsdom
// Session 12b: the three-column layout in the real editor (fake backend, fake video clock, recording canvas), like timeline-ui.test.tsx.
// Proves views, speed buttons, zoom, the export panel and that the keys still work in every view.
// It does not prove how the page LOOKS or fits at 1280 and 1440 px: jsdom has no layout (see PROGRESS.md).
// (harness copied from editor-ui.test.tsx)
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

describe("layout: three columns and three views", () => {
  it("opens in Split: script, preview, inspector and timeline are all there", async () => {
    await ready();
    expect(screen.getByRole("button", { name: "Split" }).getAttribute("aria-pressed")).toBe("true");
    for (const name of ["Script panel", "Preview", "Inspector", "Timeline panel"]) expect(isShown(panel(name)), name).toBe(true);
    // the three columns are siblings, in this order, with the timeline below them
    const cols = document.querySelector(".cols")!;
    expect(Array.from(cols.children).map((c) => c.getAttribute("aria-label"))).toEqual(["Script panel", "Preview", "Inspector"]);
    expect(cols.nextElementSibling?.getAttribute("aria-label")).toBe("Timeline panel");
  });

  it("Script view hides the timeline, Timeline view hides the script; the preview and inspector stay in all three", async () => {
    await ready();
    const stage = screen.getByTestId("stage");
    view("Script");
    expect(isShown(panel("Script panel"))).toBe(true);
    expect(isShown(panel("Timeline panel"))).toBe(false);
    view("Timeline");
    expect(isShown(panel("Script panel"))).toBe(false);
    expect(isShown(panel("Timeline panel"))).toBe(true);
    for (const v of ["Script", "Timeline", "Split"]) {
      view(v);
      expect(isShown(panel("Preview")), v).toBe(true);
      expect(isShown(panel("Inspector")), v).toBe(true);
      expect(isShown(stage), v).toBe(true);
      expect(screen.getByTestId("stage")).toBe(stage); // the same element: switching views never rebuilds the player
      expect(screen.getByRole("button", { name: v }).getAttribute("aria-pressed")).toBe("true");
    }
  });

  it("switching views loses nothing: a cut made in one view is still there in the others, and the video does not reload", async () => {
    await ready();
    // Watch the video element itself. Counting /playback requests is not enough: the Checks panel also asks for that link,
    // 800 ms after an edit, so a slow machine counted its request as a reload.
    const before = video(), src = before.getAttribute("src");
    const load = vi.spyOn(HTMLMediaElement.prototype, "load");
    fireEvent.click(word("three"));
    await waitFor(() => expect(word("three").className).toContain("active"));
    fireEvent.keyDown(word("three"), { key: "Delete" });
    await waitFor(() => expect(anyWord("three").getAttribute("data-cut")).toBe("true"));
    view("Timeline"); view("Script"); view("Split");
    expect(anyWord("three").getAttribute("data-cut")).toBe("true");
    expect(video()).toBe(before);
    expect(before.getAttribute("src")).toBe(src);
    expect(load).not.toHaveBeenCalled();
    load.mockRestore();
  });

  it("the keys work in every view: S splits with the timeline hidden, and with the script hidden", async () => {
    await ready();
    view("Script"); // timeline hidden
    fireEvent.click(word("four"));
    await waitFor(() => expect(word("four").className).toContain("active"));
    fireEvent.keyDown(document.body, { key: "s" });
    view("Timeline"); // script hidden
    await waitFor(() => expect(clips()).toHaveLength(2));
    fireEvent.keyDown(document.body, { key: " " });
    await waitFor(() => expect(video().paused).toBe(false));
    fireEvent.keyDown(document.body, { key: "k" });
    expect(video().paused).toBe(true);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(clips()).toHaveLength(1));
  });

  it("every control the editor had is still there, under the same name", async () => {
    await ready();
    for (const name of ["Undo", "Redo", "Export", "Play", "Cut this word", "Start a caption on this word", "Join with the caption before", "Bring all cuts back",
      "Clean up fillers and pauses", "Split clip at the playhead", "Remove the selected clip", "Fit"]) {
      expect(screen.getByRole("button", { name }), name).toBeTruthy();
    }
    for (const label of ["Template", "Letters", "Punctuation", "Position", "Timeline zoom", "Theme"]) expect(screen.getByLabelText(label), label).toBeTruthy();
    for (const name of ["Even loudness", "Reduce background noise"]) expect(screen.getByRole("checkbox", { name }), name).toBeTruthy();
  });

  it("Undo and Redo in the top bar work", async () => {
    await ready();
    fireEvent.click(word("three"));
    await waitFor(() => expect(word("three").className).toContain("active"));
    fireEvent.keyDown(word("three"), { key: "Delete" });
    await waitFor(() => expect(anyWord("three").getAttribute("data-cut")).toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(anyWord("three").getAttribute("data-cut")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    await waitFor(() => expect(anyWord("three").getAttribute("data-cut")).toBe("true"));
  });
});

describe("layout: preview speed", () => {
  it("has 0.5x, 1x, 1.5x and 2x; a press sets the playback speed and marks the button", async () => {
    await ready();
    const group = within(screen.getByRole("group", { name: "Playback speed" }));
    expect(group.getAllByRole("button").map((b) => b.textContent)).toEqual(["0.5×", "1×", "1.5×", "2×"]);
    expect(group.getByRole("button", { name: "1×" }).getAttribute("aria-pressed")).toBe("true");
    for (const [label, rate] of [["0.5×", 0.5], ["1.5×", 1.5], ["2×", 2], ["1×", 1]] as const) {
      fireEvent.click(group.getByRole("button", { name: label }));
      await waitFor(() => expect(video().playbackRate).toBe(rate));
      expect(group.getByRole("button", { name: label }).getAttribute("aria-pressed")).toBe("true");
      expect(group.getAllByRole("button").filter((b) => b.getAttribute("aria-pressed") === "true")).toHaveLength(1);
    }
  });

  it("the standby video follows, and K still goes back to 1x as before", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "1.5×" }));
    const standby = screen.getByTestId("standby-video") as HTMLVideoElement;
    await waitFor(() => expect(standby.playbackRate).toBe(1.5));
    fireEvent.keyDown(document.body, { key: "k" });
    await waitFor(() => expect(video().playbackRate).toBe(1));
    expect(screen.getByRole("button", { name: "1×" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("layout: timeline zoom and Fit", () => {
  it("starts at Fit; the slider widens the strip; Fit brings it back; the range is limited", async () => {
    await ready();
    const slider = screen.getByLabelText("Timeline zoom") as HTMLInputElement;
    expect(screen.getByTestId("zoom-text").textContent).toBe("Fit");
    expect(strip().style.width).toBe("100%");
    expect(screen.getByRole("button", { name: "Fit" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(slider, { target: { value: "2.5" } });
    expect(strip().style.width).toBe("250%");
    expect(screen.getByTestId("zoom-text").textContent).toBe("250%");
    expect(screen.getByRole("button", { name: "Fit" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.change(slider, { target: { value: "99" } });
    expect(strip().style.width).toBe("800%");
    fireEvent.click(screen.getByRole("button", { name: "Fit" }));
    expect(strip().style.width).toBe("100%");
    expect(slider.value).toBe("1");
  });

  it("zooming changes only the width: the clips, their order and the captions are the same", async () => {
    await ready();
    fireEvent.click(word("four"));
    await waitFor(() => expect(word("four").className).toContain("active"));
    fireEvent.keyDown(document.body, { key: "s" });
    await waitFor(() => expect(clips()).toHaveLength(2));
    const before = clips().map((c) => c.getAttribute("aria-label"));
    const ticks = document.querySelectorAll(".tl-cap").length;
    const v = puts;
    fireEvent.change(screen.getByLabelText("Timeline zoom"), { target: { value: "4" } });
    expect(clips().map((c) => c.getAttribute("aria-label"))).toEqual(before);
    expect(document.querySelectorAll(".tl-cap").length).toBe(ticks);
    await new Promise((r) => setTimeout(r, 50));
    expect(puts).toBe(v); // zoom is a view setting, never a document change
  });
});

describe("layout: the zoomed timeline follows the playhead", () => {
  // jsdom has no layout, so give the scroller a size: 800 px visible of 3200 px.
  const sizes = { clientWidth: 800, scrollWidth: 3200 };
  beforeAll(() => {
    // At Fit the strip fits the panel; zoomed in it is wider.
    for (const k of ["clientWidth", "scrollWidth"] as const) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get() {
      if (!this.classList?.contains("tl-scroll")) return 0;
      return k === "scrollWidth" && (this.querySelector(".tl-strip") as HTMLElement | null)?.style.width === "100%" ? sizes.clientWidth : sizes[k];
    } });
  });
  afterAll(() => { for (const k of ["clientWidth", "scrollWidth"] as const) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k]; });
  const scroller = () => screen.getByTestId("timeline-scroll");

  it("when zoomed in and the playhead moves out of view, the strip scrolls to bring it a quarter of the way in", async () => {
    await ready();
    fireEvent.change(screen.getByLabelText("Timeline zoom"), { target: { value: "4" } });
    fireEvent.click(word("five")); // the playhead goes to 1600 ms of the 2350 ms that play (the last word ends at 2350): 2179 px of 3200
    await waitFor(() => expect(scroller().scrollLeft).toBe(Math.round((startOf("five") / 2350) * 3200 - 200)));
  });

  it("at Fit nothing scrolls, and scrolling by hand is not fought while the playhead stands still", async () => {
    await ready();
    fireEvent.click(word("five"));
    await waitFor(() => expect(word("five").className).toContain("active"));
    expect(scroller().scrollLeft).toBe(0);
    fireEvent.change(screen.getByLabelText("Timeline zoom"), { target: { value: "4" } });
    await waitFor(() => expect(scroller().scrollLeft).toBeGreaterThan(0)); // zooming in brings the playhead into view
    scroller().scrollLeft = 5; fireEvent.scroll(scroller());
    await new Promise((r) => setTimeout(r, 60));
    expect(scroller().scrollLeft).toBe(5);
  });
});

describe("layout: export and media", () => {
  it("Export in the top bar opens the export panel and Escape closes it", async () => {
    await ready();
    const pop = () => document.getElementById("export-pop") as HTMLElement;
    expect(pop().hidden).toBe(true);
    const button = screen.getByRole("button", { name: "Export" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(pop().hidden).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(within(pop()).getByRole("button", { name: "Export video" })).toBeTruthy();
    fireEvent.keyDown(button, { key: "Escape" });
    expect(pop().hidden).toBe(true);
  });

  it("Export is off until there is a script", async () => {
    await editor({ transcribed: [] });
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("the Media tab shows what the page gives it and the Script tab brings the script back", async () => {
    await editor({ media: <p>upload things here</p> });
    await screen.findByRole("button", { name: "four" });
    const script = screen.getByRole("tab", { name: "Script" });
    const mediaTab = screen.getByRole("tab", { name: "Media" });
    expect(script.getAttribute("aria-selected")).toBe("true");
    expect(isShown(screen.getByText("upload things here"))).toBe(false);
    fireEvent.click(mediaTab);
    expect(isShown(screen.getByText("upload things here"))).toBe(true);
    expect(mediaTab.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(script);
    expect(isShown(screen.getByText("upload things here"))).toBe(false);
    expect(isShown(word("four"))).toBe(true);
  });

  it("there is no Media tab when the page gives no media, and the project name shows in the top bar", async () => {
    await editor({ name: "Morning routine" });
    await screen.findByRole("button", { name: "four" });
    expect(screen.queryByRole("tab", { name: "Media" })).toBeNull();
    expect(screen.getByText("Morning routine")).toBeTruthy();
  });

  it("nothing is built for features that do not exist yet", async () => {
    await ready();
    for (const text of [/^share$/i, /\/100/]) expect(screen.queryByText(text), String(text)).toBeNull();
  });
});
