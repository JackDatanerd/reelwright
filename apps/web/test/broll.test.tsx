// @vitest-environment jsdom
// Session 21: B-roll in the real editor (fake backend), harness as in effects-editor.test.tsx.
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BrollPreview } from "../lib/broll";
import { addTranscript, buildTokens, emptyProject, serializeDocument, type BeatGrid, type Project, type Token } from "@reelwright/core";

const found = vi.hoisted(() => ({ grid: null as BeatGrid | null, fail: false, decoded: 0 }));
vi.mock("../lib/beats", async () => {
  const actual = await vi.importActual<typeof import("../lib/beats")>("../lib/beats");
  return { ...actual, decodeMono: async () => { found.decoded++; if (found.fail) throw new Error("x"); return new Float32Array(1); }, detectInWorker: async () => ({ grid: found.grid, hits: [700, 2100] }) };
});

const WORDS = ["one", "two", "three", "four", "five", "six"];
// A 600 ms pause after every word, so a cut has silence beside it.
const tokens: Token[] = buildTokens({ assetId: "A", words: WORDS.map((text, i) => ({ text, startMs: i * 1000, endMs: i * 1000 + 400 })), durationMs: 6000 });

const calls: string[] = [];
let puts = 0;
let lastPut: { expectedVersion: number | null; document: { project: { captionStyle: unknown; tokens: unknown[]; music: null | { assetId: string; triggers?: { beats: number[]; hits: number[] } }; sequence: Array<{ id: string; fx?: Record<string, unknown> }> } } } | null = null;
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
      if (m) return m[1] === "M" || m[1] === "N" ? { kind: "audio", audioUrl: `https://r2.example/${m[1]}.m4a` } : { videoUrl: `https://r2.example/${m[1]}.mp4` };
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


const VIDEOS = [{ id: "A", filename: "talk.mp4", status: "ready", durationMs: 6000 }, { id: "B", filename: "cutaway.mp4", status: "ready", durationMs: 1500 }];
const plain = () => addTranscript(emptyProject(), "A", tokens).project;
const load = async () => {
  saved = { version: 3, document: serializeDocument({ ...plain(), version: 3 }) };
  await editor({ videos: VIDEOS });
  await screen.findByRole("button", { name: "four" });
  fireEvent.change(screen.getByLabelText("Video"), { target: { value: "B" } });
};
const stored = () => (lastPut?.document.project as unknown as Project | undefined);
const brolls = () => [...document.querySelectorAll<HTMLVideoElement>("video.broll")];
const press = (name: RegExp | string) => fireEvent.click(screen.getByRole("button", { name }));

describe("B-roll in the editor", () => {
  it("adds B-roll to the picked words as one undo step, and marks them in the script", async () => {
    await load();
    fireEvent.click(word("two"));
    fireEvent.click(word("three"), { shiftKey: true });
    press("Add B-roll to 2 words");
    await waitFor(() => expect(stored()?.overlays).toHaveLength(1));
    expect(stored()!.overlays![0]).toMatchObject({ assetId: "B", srcStartMs: 0 });
    expect(stored()!.overlays![0]!.fromStart).toBeUndefined();
    expect(word("two").className).toContain("brolled");
    expect(word("four").className).not.toContain("brolled");
    expect(screen.getByTestId("broll-lane")).toBeTruthy();
    press("Undo");
    await waitFor(() => expect(screen.queryByTestId("broll-lane")).toBeNull());
    expect(brolls()).toHaveLength(0);
    await waitFor(() => expect(stored()!.overlays).toBeUndefined());
  });

  it("swaps the whole line, says when the video is too short, sets the framing and removes", async () => {
    await load();
    press(/^Swap clip/);
    await waitFor(() => expect(stored()?.overlays?.[0]).toMatchObject({ fromStart: true, toEnd: true }));
    const row = screen.getByRole("listitem", { name: "B-roll 1" });
    expect(row.textContent).toContain("The video ends");
    fireEvent.click(within(row).getByLabelText("Whole picture"));
    await waitFor(() => expect(stored()!.overlays![0]!.fit).toBe(true));
    const startsAt = screen.getByLabelText(/starts at, seconds/);
    fireEvent.change(startsAt, { target: { value: "0.4" } });
    fireEvent.blur(startsAt);
    await waitFor(() => expect(stored()!.overlays![0]!.srcStartMs).toBe(400));
    press("Remove B-roll 1");
    await waitFor(() => expect(stored()!.overlays).toBeUndefined());
  });

  it("shows the muted B-roll over the picture only where it belongs", async () => {
    await load();
    fireEvent.click(word("two"));
    press("Add B-roll to this word");
    await waitFor(() => expect(brolls()).toHaveLength(2));
    for (const v of brolls()) Object.defineProperties(v, { readyState: { configurable: true, get: () => 4 }, duration: { configurable: true, get: () => 1.5 } });
    const visible = () => brolls().filter((v) => v.style.visibility === "visible");
    fireEvent.click(word("two"));
    await waitFor(() => expect(visible()).toHaveLength(1));
    expect(visible()[0]!.src).toBe("https://r2.example/B.mp4");
    expect(visible()[0]!.muted).toBe(true);
    fireEvent.click(word("five"));
    await waitFor(() => expect(visible()).toHaveLength(0));
  });

  it("does not claim a picture check on a picture that B-roll covers", async () => {
    await load();
    press(/^Swap clip/);
    await waitFor(() => expect(screen.getByRole("region", { name: /check/i }).textContent).toContain("B-roll covers this part"));
  });

  it("asks for a second video when there is none", async () => {
    saved = { version: 3, document: serializeDocument({ ...plain(), version: 3 }) };
    await editor({ videos: [] });
    expect(await screen.findByText(/Upload a second video/)).toBeTruthy();
  });
});

describe("the B-roll preview", () => {
  const el = () => {
    const state = { src: "", currentTime: 0, paused: true, seeking: false, readyState: 4, duration: 3, muted: false, playbackRate: 1, style: { visibility: "", objectFit: "" },
      play() { state.paused = false; }, pause() { state.paused = true; }, load() {} };
    return state;
  };
  const spans = [{ assetId: "x", start: 1000, end: 2000, srcStart: 500 }, { assetId: "y", start: 3000, end: 4000, srcStart: 0, fit: true as const }];

  it("loads ahead, follows the clock, swaps elements and gets out of the way", async () => {
    const els = [el(), el()];
    const preview = new BrollPreview(async (id) => `u:${id}`);
    const step = async (t: number, playing: boolean) => { preview.update(els, spans, t, playing, 1); await Promise.resolve(); return preview.update(els, spans, t, playing, 1); };
    expect(await step(0, false)).toBeNull();
    expect(els[0]!.src).toBe("u:x"); // made ready before it shows
    expect(els[0]!.currentTime).toBe(0.5);
    expect(await step(1250, true)).toBe(els[0]);
    expect(els[0]!.currentTime).toBe(0.75);
    expect(els[0]!.paused).toBe(false);
    expect(els[1]!.src).toBe("u:y"); // the next one waits in the other element
    els[0]!.currentTime = 0.8; // a little off while playing: left alone
    preview.update(els, spans, 1250, true, 1);
    expect(els[0]!.currentTime).toBe(0.8);
    expect(await step(3500, false)).toBe(els[1]);
    expect(els[1]!.style.objectFit).toBe("contain");
    expect(els[0]!.style.visibility).toBe("hidden");
    expect(await step(4000, false)).toBeNull();
    expect(els.every((e) => e.style.visibility === "hidden" && e.paused)).toBe(true);
  });

  it("gives the picture back when the video has run out, and reports a video it cannot get", async () => {
    const one = el();
    one.duration = 0.7;
    const preview = new BrollPreview(async () => "u");
    preview.update([one], spans, 1100, false, 1);
    await Promise.resolve();
    expect(preview.update([one], spans, 1100, false, 1)).toBe(one);
    expect(preview.update([one], spans, 1300, false, 1)).toBeNull();
    let failed = 0;
    const broken = new BrollPreview(async () => { throw new Error("x"); }, () => failed++);
    broken.update([el()], spans, 1100, false, 1);
    await new Promise((r) => setTimeout(r, 0));
    expect(failed).toBe(1);
  });
});
