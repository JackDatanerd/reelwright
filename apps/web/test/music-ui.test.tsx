// @vitest-environment jsdom
// Session 13: music in the real editor (fake backend, fake media clock, recording canvas), harness as in editor-ui.test.tsx.
// It proves the logic of the panel, the lane, undo, saving and how the preview's music is started and turned down;
// it does not prove that a browser plays the sound, or how it sounds (see PROGRESS.md).
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, setMusicLevels, setMusicTrack, type Token } from "@reelwright/core";


const WORDS = ["one", "two", "three", "four", "five", "six"];
const tokens: Token[] = buildTokens({ assetId: "A", words: WORDS.map((text, i) => ({ text, startMs: i * 400, endMs: i * 400 + 350 })), durationMs: 2400 });
const startOf = (text: string) => tokens.find((t) => t.text === text)!.start;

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
const breaksBefore = (t: string) => (word(t).previousElementSibling as HTMLElement | null)?.getAttribute("data-caption-start") ?? null;


const FILES = [{ id: "M", filename: "song.mp3", status: "ready", durationMs: 1000 }, { id: "N", filename: "other.wav", status: "ready", durationMs: 60_000 }, { id: "X", filename: "broken.mp3", status: "processing", durationMs: null }];
const base = () => addTranscript(emptyProject(), "A", tokens).project;
const track = () => screen.getByLabelText("Track") as HTMLSelectElement;
const audio = () => document.querySelector("audio") as HTMLAudioElement;
const loadEditor = async (project = base(), version = 3) => {
  saved = { version, document: serializeDocument({ ...project, version }) };
  await editor({ music: FILES });
  await screen.findByRole("button", { name: "four" });
};
const lastMusic = () => lastPut?.document.project.music ?? null;

describe("the Music panel", () => {
  it("lists the ready music files, not the unfinished one, and starts with no music", async () => {
    await loadEditor();
    expect(track().value).toBe("");
    expect([...track().options].map((o) => o.text)).toEqual(["No music", "song.mp3", "other.wav"]);
    expect(screen.queryByLabelText("Music level", { exact: false })).toBeNull();
  });

  it("choosing a track puts it under the video with the default levels, and the change is saved", async () => {
    await loadEditor();
    fireEvent.change(track(), { target: { value: "M" } });
    await waitFor(() => expect(track().value).toBe("M"));
    expect(screen.getByTestId("music-level-text").textContent).toBe("-18 dB");
    expect(screen.getByTestId("music-duck-text").textContent).toBe("12 dB");
    await waitFor(() => expect(puts).toBeGreaterThan(0), { timeout: 8000 });
    expect(lastMusic()).toEqual({ assetId: "M", gainDb: -18, duck: { on: true, amountDb: 12 } });
  });

  it("the level and the duck settings change the project; switching ducking off disables the amount", async () => {
    await loadEditor(setMusicTrack(base(), "M"));
    expect(track().value).toBe("M");
    fireEvent.change(screen.getByLabelText("Music level", { exact: false }), { target: { value: "-30" } });
    await waitFor(() => expect(screen.getByTestId("music-level-text").textContent).toBe("-30 dB"));
    fireEvent.change(screen.getByLabelText("Lower by", { exact: false }), { target: { value: "20" } });
    await waitFor(() => expect(screen.getByTestId("music-duck-text").textContent).toBe("20 dB"));
    fireEvent.click(screen.getByLabelText("Lower the music while someone speaks"));
    await waitFor(() => expect((screen.getByLabelText("Lower by", { exact: false }) as HTMLInputElement).disabled).toBe(true));
    await waitFor(() => expect(lastMusic()).toEqual({ assetId: "M", gainDb: -30, duck: { on: false, amountDb: 20 } }), { timeout: 8000 });
  });

  it("each change is one undo step: Undo takes the track away again", async () => {
    await loadEditor();
    fireEvent.change(track(), { target: { value: "M" } });
    await waitFor(() => expect(track().value).toBe("M"));
    fireEvent.change(screen.getByLabelText("Music level", { exact: false }), { target: { value: "-6" } });
    await waitFor(() => expect(screen.getByTestId("music-level-text").textContent).toBe("-6 dB"));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByTestId("music-level-text").textContent).toBe("-18 dB"));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(track().value).toBe(""));
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    await waitFor(() => expect(track().value).toBe("M"));
  });

  it("\"No music\" removes it, and a saved track that is still processing says so instead of failing silently", async () => {
    await loadEditor(setMusicTrack(base(), "X"));
    expect(screen.getByRole("alert").textContent).toContain("not ready");
    expect([...track().options].map((o) => o.text)).toContain("broken.mp3 (not ready)");
    fireEvent.change(track(), { target: { value: "" } });
    await waitFor(() => expect(screen.queryByTestId("music-level-text")).toBeNull());
  });

  it("opens a saved project with its levels", async () => {
    await loadEditor(setMusicLevels(setMusicTrack(base(), "N"), { gainDb: -9, duckAmountDb: 7 }));
    expect(track().value).toBe("N");
    expect(screen.getByTestId("music-level-text").textContent).toBe("-9 dB");
    expect(screen.getByTestId("music-duck-text").textContent).toBe("7 dB");
  });
});

describe("the music lane on the timeline", () => {
  it("is there only when there is music, names the track, and says when it is lowered", async () => {
    await loadEditor();
    expect(screen.queryByTestId("music-lane")).toBeNull();
    fireEvent.change(track(), { target: { value: "M" } });
    const lane = await screen.findByTestId("music-lane");
    expect(lane.getAttribute("aria-label")).toContain("song.mp3");
    expect(lane.getAttribute("aria-label")).toContain("-18 dB");
    expect(lane.getAttribute("aria-label")).toContain("lowered under speech");
    fireEvent.click(screen.getByLabelText("Lower the music while someone speaks"));
    await waitFor(() => expect(screen.getByTestId("music-lane").getAttribute("aria-label")).not.toContain("lowered"));
  });

  it("a track shorter than the video is drawn shorter and says it ends early; a longer one fills the lane", async () => {
    await loadEditor(setMusicTrack(base(), "M")); // 1 s of music under 2.35 s of video
    const lane = await screen.findByTestId("music-lane");
    expect(lane.getAttribute("aria-label")).toContain("ends before the video does");
    const w = parseFloat((screen.getByTestId("music-bar") as HTMLElement).style.width);
    expect(w).toBeGreaterThan(35);
    expect(w).toBeLessThan(50);
    cleanup();
    await loadEditor(setMusicTrack(base(), "N"));
    expect((await screen.findByTestId("music-bar") as HTMLElement).style.width).toBe("100%");
  });
});

describe("the music in the preview", () => {
  it("is not loaded without music; with music it gets the track's own audio link", async () => {
    await loadEditor();
    expect(calls.some((c) => c.includes("/api/assets/M/playback"))).toBe(false);
    fireEvent.change(track(), { target: { value: "M" } });
    await waitFor(() => expect(audio().getAttribute("src")).toBe("https://r2.example/M.m4a"));
    fireEvent.change(track(), { target: { value: "" } });
    await waitFor(() => expect(audio().getAttribute("src")).toBeNull());
  });

  it("plays with the video, is lowered under speech by the same curve as the export, and stops with it", async () => {
    await loadEditor(setMusicLevels(setMusicTrack(base(), "N"), { gainDb: -18, duckAmountDb: 12 }));
    await waitFor(() => expect(audio().getAttribute("src")).toBe("https://r2.example/N.m4a"));
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await waitFor(() => expect(audio().paused).toBe(false));
    // all six words run on (their gaps are under 200 ms), so the whole video is one stretch of speech: music at -30 dB
    clock(800);
    await waitFor(() => expect(audio().volume).toBeCloseTo(10 ** (-30 / 20), 3));
    // The speech starts at about 0, so the volume can already be right before the next frame resyncs the track:
    // wait for the position itself (a read straight after the volume check was a race).
    await waitFor(() => expect(audio().currentTime).toBeGreaterThan(0.5)); // started where the player is, not at 0
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await waitFor(() => expect(audio().paused).toBe(true));
  });

  it("with ducking off the preview stays at the music's own level; the level slider moves it while playing", async () => {
    await loadEditor(setMusicLevels(setMusicTrack(base(), "N"), { gainDb: -12, duckOn: false }));
    await waitFor(() => expect(audio().getAttribute("src")).toBe("https://r2.example/N.m4a"));
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await waitFor(() => expect(audio().paused).toBe(false));
    clock(800);
    await waitFor(() => expect(audio().volume).toBeCloseTo(10 ** (-12 / 20), 3));
    fireEvent.change(screen.getByLabelText("Music level", { exact: false }), { target: { value: "-24" } });
    await waitFor(() => expect(audio().volume).toBeCloseTo(10 ** (-24 / 20), 3));
  });

  it("a music file that cannot be played is said so in the panel, and nothing else breaks", async () => {
    await loadEditor(setMusicTrack(base(), "N"));
    await waitFor(() => expect(audio().getAttribute("src")).toBe("https://r2.example/N.m4a"));
    const orig = HTMLMediaElement.prototype.play;
    const mediaPlay = vi.spyOn(audio(), "play").mockRejectedValue(new Error("blocked"));
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await waitFor(() => expect(screen.getAllByRole("alert").some((a) => a.textContent?.includes("music could not be played"))).toBe(true));
    expect(video().paused).toBe(false); // the video still plays
    mediaPlay.mockRestore();
    expect(HTMLMediaElement.prototype.play).toBe(orig);
  });
});

describe("details", () => {
  it("the music starts where the video is when Play is pressed, not at zero and then catching up", async () => {
    await loadEditor(setMusicTrack(base(), "N"));
    await waitFor(() => expect(audio().getAttribute("src")).toBe("https://r2.example/N.m4a"));
    fireEvent.click(word("four")); // the player is now at the start of "four": 1.2 s
    await waitFor(() => expect(word("four").className).toContain("active"));
    const atPlay: number[] = [];
    const real = HTMLMediaElement.prototype.play;
    vi.spyOn(audio(), "play").mockImplementation(function (this: HTMLMediaElement) { atPlay.push(this.currentTime); return real.call(this); });
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await waitFor(() => expect(atPlay.length).toBeGreaterThan(0));
    expect(atPlay[0]!).toBeGreaterThan(1.1);
    expect(atPlay[0]!).toBeLessThan(1.3);
  });

  it("the lane marks where the music is lowered only while ducking is on", async () => {
    await loadEditor(setMusicTrack(base(), "N"));
    await screen.findByTestId("music-lane");
    expect(document.querySelectorAll(".tl-duck").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByLabelText("Lower the music while someone speaks"));
    await waitFor(() => expect(document.querySelectorAll(".tl-duck").length).toBe(0));
  });
});
