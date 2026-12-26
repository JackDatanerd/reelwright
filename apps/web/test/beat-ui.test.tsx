// @vitest-environment jsdom
// Session 19: beats in the real editor (fake backend, fake media clock), harness as in music-ui.test.tsx. The decoder
// and the detector are replaced by a fixed grid: core's tests cover detection, e2e/beats.spec.ts runs it for real.
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, createTimeMap, cutsOf, emptyProject, removeTokens, serializeDocument, setMusicTrack, type BeatGrid, type Token } from "@reelwright/core";

const found = vi.hoisted(() => ({ grid: null as BeatGrid | null, fail: false, decoded: 0 }));
vi.mock("../lib/beats", async () => {
  const actual = await vi.importActual<typeof import("../lib/beats")>("../lib/beats");
  return { ...actual, decodeMono: async () => { found.decoded++; if (found.fail) throw new Error("x"); return new Float32Array(1); }, detectInWorker: async () => ({ grid: found.grid, hits: [] }) };
});

const WORDS = ["one", "two", "three", "four", "five", "six"];
// A 600 ms pause after every word, so a cut has silence beside it.
const tokens: Token[] = buildTokens({ assetId: "A", words: WORDS.map((text, i) => ({ text, startMs: i * 1000, endMs: i * 1000 + 400 })), durationMs: 6000 });

const calls: string[] = [];
let puts = 0;
let lastPut: { expectedVersion: number | null; document: { project: { captionStyle: unknown; tokens: unknown[]; music: null | { assetId: string; gainDb: number; duck: { on: boolean; amountDb: number } } } } } | null = null;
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


const FILES = [{ id: "M", filename: "song.mp3", status: "ready", durationMs: 60_000 }];
const plain = () => addTranscript(emptyProject(), "A", tokens).project;
/** "three" cut out: one jump in the picture. */
const withCut = () => { const p = plain(); return removeTokens(p, p.sequence[0]!.id, [tokens.find((t) => t.text === "three")!.id]); };
const cutAt = (p = withCut()) => cutsOf(createTimeMap(p), p)[0]!.at;
const gridWith = (beat: number): BeatGrid => ({ beats: [beat - 2000, beat - 1500, beat - 1000, beat - 500, beat, beat + 500, beat + 1000].filter((b) => b >= 0), bpm: 120 });
const load = async (project = setMusicTrack(withCut(), "M")) => {
  saved = { version: 3, document: serializeDocument({ ...project, version: 3 }) };
  await editor({ music: FILES });
  await screen.findByRole("button", { name: "four" });
};
const sync = () => screen.getByTestId("beat-sync").textContent;
type SavedClip = { cutAt?: Record<string, number> };
const savedCutAt = () => (lastPut as unknown as { document: { project: { sequence: SavedClip[] } } } | null)?.document.project.sequence[0]?.cutAt;

beforeEach(() => { localStorage.clear(); found.fail = false; found.decoded = 0; found.grid = gridWith(cutAt() - 200); });

describe("beats in the editor", () => {
  it("shows nothing about beats without music", async () => {
    await load(withCut());
    expect(screen.queryByRole("heading", { name: "Beats" })).toBeNull();
    expect(screen.queryByLabelText("Snap to beats")).toBeNull();
    expect(found.decoded).toBe(0);
  });

  it("shows the BPM, the sync share, the beat marks and the last-cut check", async () => {
    await load();
    expect((await screen.findByTestId("bpm")).textContent).toContain("120 BPM");
    expect(sync()).toBe("Beat sync: 0% (0 of 1 cut within 50 ms of a beat).");
    expect(screen.getAllByTestId("tl-beat").length).toBeGreaterThan(3);
    expect((screen.getByLabelText("Snap to beats") as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(document.querySelector('[data-check="last-cut"]')?.getAttribute("data-status")).toBe("fail"));
  });

  it("Nudge to beat moves the cut onto the beat, saves it, and Undo puts it back", async () => {
    await load();
    fireEvent.click(await screen.findByRole("button", { name: /^Nudge to beat/ }));
    await waitFor(() => expect(sync()).toBe("Beat sync: 100% (1 of 1 cut within 50 ms of a beat)."));
    expect(screen.getByText(/Moved the cut 200 ms earlier/)).toBeTruthy();
    await waitFor(() => expect(Object.keys(savedCutAt() ?? {})).toHaveLength(1), { timeout: 8000 });
    await waitFor(() => expect(document.querySelector('[data-check="last-cut"]')?.getAttribute("data-status")).toBe("pass"));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(sync()).toContain("0%"));
  });

  it("says why when a cut cannot reach a beat, and changes nothing", async () => {
    found.grid = { beats: [0, 9000], bpm: 60 };
    await load();
    fireEvent.click(await screen.findByRole("button", { name: /^Nudge to beat/ }));
    expect(await screen.findByText(/without going into a word/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Auto-cut to beat lists the moves first; unticking all changes nothing; applying is one undo step", async () => {
    await load();
    fireEvent.click(await screen.findByRole("button", { name: "Auto-cut to beat" }));
    const review = screen.getByTestId("beat-review");
    expect(sync()).toContain("0%"); // nothing has changed yet
    const box = within(review).getByRole("checkbox");
    fireEvent.click(box);
    expect((within(review).getByRole("button", { name: /^Move 0 cuts$/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(box);
    fireEvent.click(within(review).getByRole("button", { name: "Move 1 cut" }));
    await waitFor(() => expect(sync()).toContain("100%"));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(sync()).toContain("0%"));
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Loop beat plays the beat around the playhead again and again, and changes nothing", async () => {
    found.grid = { beats: [100, 600, 1100, 1600, 2100], bpm: 120 };
    await load();
    const button = await screen.findByRole("button", { name: "Loop beat" });
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-pressed")).toBe("true"));
    await waitFor(() => expect(video().paused).toBe(false));
    await waitFor(() => expect(video().currentTime).toBeCloseTo(0.1, 2));
    clock(650); // past the end of the beat
    await waitFor(() => expect(video().currentTime).toBeCloseTo(0.1, 2));
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-pressed")).toBe("false"));
    clock(900);
    await new Promise((r) => setTimeout(r, 100));
    expect(video().currentTime).toBeCloseTo(0.9, 2);
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a Loop beat press the moment the button appears is not undone", async () => {
    found.grid = { beats: [100, 600, 1100, 1600, 2100], bpm: 120 };
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
    const before = g.IS_REACT_ACT_ENVIRONMENT;
    g.IS_REACT_ACT_ENVIRONMENT = false; // as in a browser: effects run later, so a press can get in first
    try {
      saved = { version: 3, document: serializeDocument({ ...setMusicTrack(withCut(), "M"), version: 3 }) };
      const clicked = new Promise<HTMLButtonElement>((resolve) => {
        const seen = new MutationObserver(() => {
          const b = [...document.querySelectorAll("button")].find((x) => x.textContent === "Loop beat");
          if (b) { seen.disconnect(); b.click(); resolve(b); }
        });
        seen.observe(document.body, { childList: true, subtree: true });
      });
      await editor({ music: FILES });
      const button = await clicked;
      await new Promise((r) => setTimeout(r, 300));
      expect(button.getAttribute("aria-pressed")).toBe("true");
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = before;
    }
  });

  it("says so when there is no steady beat, and offers to try again after a failure", async () => {
    found.grid = null;
    await load();
    expect(await screen.findByText(/No steady beat was found/)).toBeTruthy();
    expect(screen.queryByLabelText("Snap to beats")).toBeNull();
    cleanup();
    localStorage.clear();
    found.fail = true;
    await load();
    const again = await screen.findByRole("button", { name: "Try again" });
    found.fail = false; found.grid = gridWith(cutAt());
    fireEvent.click(again);
    expect(await screen.findByTestId("bpm")).toBeTruthy();
  });

  it("does not decode a track again once its beats are remembered", async () => {
    await load();
    await screen.findByTestId("bpm");
    cleanup();
    await load();
    await screen.findByTestId("bpm");
    expect(found.decoded).toBe(1);
  });
});
