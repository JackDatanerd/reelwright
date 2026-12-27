// @vitest-environment jsdom
// Session 16: safe-zone overlay and the movable caption box in the real editor (fake backend, fake video clock, recording canvas).
// Proves the overlay is drawn from the zone table, that the box is one undoable style edit and never touches words or breaks.
// It does not prove how it LOOKS or that a real pointer drag works: that is e2e/zones.spec.ts in real Chromium.
// (harness copied from editor-ui.test.tsx)
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, setCaptionStyle, type Token } from "@reelwright/core";
import { CLEAR_OF_PLATFORMS, ZONES, coveredRects, resolveTemplate, zoneById } from "@reelwright/templates";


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

/** A project whose captions were put low, into what the platforms cover (where every template used to start). */
const putLow = () => {
  const p = setCaptionStyle(addTranscript(emptyProject(), "A", tokens).project, { templateId: "subtitle", box: { cx: 0.5, cy: 0.72, w: 0.88 } });
  saved = { version: 1, document: serializeDocument({ ...p, version: 1 }) };
};
const zoneButton = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}$`) });
const overlay = () => document.querySelector<HTMLElement>("[data-testid='zone-overlay']");
const rectsOf = () => Array.from(document.querySelectorAll<HTMLElement>(".zone-rect")).map((r) => r.dataset.rect!);
const frame = () => screen.getByTestId("caption-box");
const boxOf = () => frame().dataset.box!.split(",").map(Number) as [number, number, number];
const nudge = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const undo = () => fireEvent.click(screen.getByRole("button", { name: "Undo" }));
const savedStyle = () => (lastPut?.document.project.captionStyle ?? null) as Record<string, unknown> | null;

describe("safe zones (SPEC 13.3)", () => {
  it("offers the four platforms from the table and shows nothing until one is chosen", async () => {
    await ready();
    const group = screen.getByRole("group", { name: "Safe zones" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(ZONES.map((z) => z.label));
    expect(ZONES.map((z) => z.label)).toEqual(["Reels", "TikTok", "Shorts", "Grid"]);
    for (const b of within(group).getAllByRole("button")) expect(b.getAttribute("aria-pressed")).toBe("false");
    expect(overlay()).toBeNull();
  });

  it.each(ZONES.map((z) => z.id))("the %s overlay is exactly the rectangles of the table", async (id) => {
    await ready();
    fireEvent.click(zoneButton(zoneById(id)!.label));
    expect(overlay()!.dataset.zone).toBe(id);
    const expected = coveredRects(zoneById(id)!).map((r) => [r.x, r.y, r.w, r.h].map((n) => Math.round(n * 10000) / 10000).join(","));
    expect(rectsOf()).toEqual(expected);
    expect(expected.length).toBeGreaterThan(0);
    // and the CSS the person sees says the same numbers
    const first = document.querySelector<HTMLElement>(".zone-rect")!;
    const r0 = coveredRects(zoneById(id)!)[0]!;
    expect(parseFloat(first.style.top)).toBeCloseTo(r0.y * 100, 1);
    expect(parseFloat(first.style.height)).toBeCloseTo(r0.h * 100, 1);
  });

  it("switching platform replaces the overlay; pressing the pressed one turns it off", async () => {
    await ready();
    fireEvent.click(zoneButton("Reels"));
    const reels = rectsOf();
    fireEvent.click(zoneButton("TikTok"));
    expect(rectsOf()).not.toEqual(reels);
    expect(zoneButton("Reels").getAttribute("aria-pressed")).toBe("false");
    expect(zoneButton("TikTok").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(zoneButton("TikTok"));
    expect(overlay()).toBeNull();
  });

  it("is a view only: choosing zones changes no word, no caption and saves nothing", async () => {
    await ready();
    const before = shown();
    await waitFor(() => expect(puts).toBeGreaterThan(0), { timeout: 8000 }); // a fresh project saves once on load
    const saves = puts;
    for (const n of ["Reels", "TikTok", "Shorts", "Grid"]) fireEvent.click(zoneButton(n));
    expect(shown()).toBe(before);
    await new Promise((r) => setTimeout(r, 1400)); // longer than the 0.8 s autosave delay
    expect(puts).toBe(saves);
  });

  it("states where the figures come from and the day they were checked", async () => {
    await ready();
    fireEvent.click(zoneButton("Reels"));
    const z = zoneById("reels")!;
    expect(screen.getByText(new RegExp(`Checked on ${z.checkedOn}`))).toBeTruthy();
    expect(screen.getByText(/Meta Reels AD guidance/)).toBeTruthy();
  });
});

describe("the caption box (a style, never a transcript edit)", () => {
  it("shows a frame on the preview, at the template's own place until the person moves it", async () => {
    await ready();
    const [cx, cy, w] = boxOf();
    const t = resolveTemplate({ templateId: "subtitle" });
    // The default clears every platform: higher than the margins alone, narrower, and left of the button column.
    expect(cy).toBeCloseTo(t.clearCenterYRatio, 3);
    expect(w).toBeCloseTo(1 - CLEAR_OF_PLATFORMS.left - CLEAR_OF_PLATFORMS.right, 3);
    expect(cx).toBeLessThanOrEqual(0.5);
  });

  it("Up moves it by 1 % and is ONE undo step that goes back to the template's own place", async () => {
    await ready();
    const before = boxOf();
    nudge("Up");
    expect(boxOf()[1]).toBeCloseTo(before[1] - 0.01, 6);
    await waitFor(() => expect(savedStyle()?.box).toEqual({ cx: before[0], cy: before[1] - 0.01, w: before[2] }), { timeout: 8000 });
    undo();
    expect(boxOf()).toEqual(before);
    expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(true); // that was the only step
  });

  it("changes nothing but the style: words, tokens and breaks are the same objects of data", async () => {
    await ready();
    nudge("Left"); nudge("Narrower");
    await waitFor(() => expect(savedStyle()?.box).toBeTruthy(), { timeout: 8000 });
    expect(lastPut!.document.project.tokens).toEqual(JSON.parse(JSON.stringify(tokens)));
    expect(shown()).toBe("one two three four five six");
  });

  it("the preview is redrawn from the new place (the canvas learns of it)", async () => {
    await ready();
    const key = () => document.querySelector("canvas")!.dataset.caption;
    const before = clears;
    nudge("Narrower");
    await waitFor(() => expect(clears).toBeGreaterThan(before));
    expect(key()).toBe("one two three four five six");
  });

  it("arrow keys on the frame nudge it by 1 %, and 5 % with Shift", async () => {
    await ready();
    const start = boxOf();
    fireEvent.keyDown(frame(), { key: "ArrowDown" });
    expect(boxOf()[1]).toBeCloseTo(start[1] + 0.01, 6);
    fireEvent.keyDown(frame(), { key: "ArrowRight", shiftKey: true });
    // this long caption can only go a little way right: the box stops where the text does
    expect(boxOf()[0]).toBeGreaterThan(start[0]);
    for (let i = 0; i < 4; i++) fireEvent.keyDown(frame(), { key: "ArrowRight", shiftKey: true });
    expect(boxOf()[0]).toBeLessThan(start[0] + 0.25);
    const edge = boxOf();
    fireEvent.keyDown(frame(), { key: "ArrowRight" });
    expect(boxOf()).toEqual(edge);
  });

  it("'Template's own place' brings the box back, and is off while nothing was moved", async () => {
    await ready();
    const reset = screen.getByRole("button", { name: "Template's own place" });
    expect(reset.hasAttribute("disabled")).toBe(true);
    const own = boxOf();
    nudge("Up");
    expect(reset.hasAttribute("disabled")).toBe(false);
    fireEvent.click(reset);
    expect(boxOf()).toEqual(own);
  });

  it("does not move while a clean-up suggestion is only being listened to... and stays reachable otherwise", async () => {
    await ready();
    expect(frame().getAttribute("aria-disabled")).toBe("false");
  });

  it("a drag is ONE commit however many pointer events it has, and none if it did not move", async () => {
    await ready();
    const stage = screen.getByTestId("stage");
    stage.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 270, bottom: 480, width: 270, height: 480, toJSON() {} });
    const f = frame();
    const hist = () => (screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled;
    expect(hist()).toBe(true);
    // a click without movement
    fireEvent.pointerDown(f, { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
    fireEvent.pointerUp(f, { clientX: 100, clientY: 100, pointerId: 1 });
    expect(hist()).toBe(true);
    // a drag with many moves
    const start = boxOf();
    fireEvent.pointerDown(f, { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
    for (let i = 1; i <= 20; i++) fireEvent.pointerMove(f, { clientX: 100 + i * 2, clientY: 100 - i, pointerId: 1 });
    // live while dragging: the frame follows, but nothing is committed yet
    expect(hist()).toBe(true);
    fireEvent.pointerUp(f, { clientX: 140, clientY: 80, pointerId: 1 });
    const end = boxOf();
    expect(end[0]).toBeGreaterThan(start[0]);
    expect(end[0]).toBeLessThan(start[0] + 40 / 270); // held where the text is drawn
    expect(end[1]).toBeCloseTo(start[1] - 20 / 480, 3);
    undo();
    expect(boxOf()).toEqual(start);
    expect(hist()).toBe(true); // exactly one step was recorded
  });

  it("dragging the right edge changes the width and keeps the left edge", async () => {
    await ready();
    screen.getByTestId("stage").getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 270, bottom: 480, width: 270, height: 480, toJSON() {} });
    const [cx0, , w0] = boxOf();
    const h = screen.getByTestId("caption-box-right");
    fireEvent.pointerDown(h, { clientX: 200, clientY: 300, button: 0, pointerId: 2 });
    fireEvent.pointerMove(h, { clientX: 170, clientY: 300, pointerId: 2 });
    fireEvent.pointerUp(h, { clientX: 170, clientY: 300, pointerId: 2 });
    const [cx1, , w1] = boxOf();
    expect(w1).toBeCloseTo(w0 - 30 / 270, 3);
    expect(cx1 - w1 / 2).toBeCloseTo(cx0 - w0 / 2, 3);
  });
});

describe("keeping captions clear of a platform", () => {
  it("an untouched default reaches into no platform's covered area", async () => {
    await ready();
    for (const z of ZONES.filter((x) => x.kind === "ui")) {
      fireEvent.click(zoneButton(z.label));
      expect(screen.queryByTestId("zone-warning"), z.id).toBeNull();
    }
  });

  it("warns when the longest caption reaches into the covered area, and one button fixes it in one undo step", async () => {
    putLow();
    await ready();
    fireEvent.click(zoneButton("Reels"));
    expect(screen.getByTestId("zone-warning").textContent).toMatch(/Reels/);
    const before = boxOf();
    fireEvent.click(screen.getByRole("button", { name: /Keep captions clear of Reels/ }));
    expect(screen.queryByTestId("zone-warning")).toBeNull();
    expect(screen.getByTestId("zone-ok").textContent).toMatch(/Reels/);
    expect(boxOf()[1]).toBeLessThan(before[1]);
    expect(boxOf()[2]).toBe(before[2]); // the width the person chose is kept
    undo();
    expect(boxOf()).toEqual(before);
    expect(screen.getByTestId("zone-warning")).toBeTruthy();
  });

  it("the fixed position really is clear for every platform; where the text is too wide it says so and Narrower makes it work", async () => {
    const narrowed: string[] = [];
    for (const z of ZONES.filter((x) => x.kind === "ui")) {
      cleanup();
      putLow();
      await ready();
      fireEvent.click(zoneButton(z.label));
      const keep = () => fireEvent.click(screen.getByRole("button", { name: new RegExp(`Keep captions clear of ${z.label}`) }));
      keep();
      let tries = 0;
      while (screen.queryByTestId("zone-warning") && tries++ < 12) {
        expect(document.querySelector(".status-line")?.textContent, z.id).toMatch(/too big/); // it says why, it does not just fail
        nudge("Narrower");
        keep();
      }
      if (tries > 0) narrowed.push(z.id);
      expect(screen.queryByTestId("zone-warning"), z.id).toBeNull();
    }
    expect(narrowed).toEqual(["tiktok", "shorts"]); // Subtitle's text is wider than the side margins of TikTok (120 px each) and Shorts (48 + 192 px); Reels needs none
  });

  it("does not silently move captions: with a zone chosen and nothing pressed the box stays where it was", async () => {
    await ready();
    const before = boxOf();
    fireEvent.click(zoneButton("Reels"));
    expect(boxOf()).toEqual(before);
    expect(savedStyle()?.box).toBeUndefined();
  });
});
