// @vitest-environment jsdom
// Session 20: effects, keywords and the pacing fix in the real editor (fake backend), harness as in beat-ui.test.tsx.
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, setMusicTrack, type BeatGrid, type Token } from "@reelwright/core";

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


const FILES = [{ id: "M", filename: "song.mp3", status: "ready", durationMs: 60_000 }];
const plain = () => addTranscript(emptyProject(), "A", tokens).project;
const load = async (project = setMusicTrack(plain(), "M")) => {
  saved = { version: 3, document: serializeDocument({ ...project, version: 3 }) };
  await editor({ music: FILES });
  await screen.findByRole("button", { name: "four" });
};
const stored = () => lastPut?.document.project;
const shake = () => screen.getByLabelText("Shake") as HTMLSelectElement;

describe("effects in the editor", () => {
  it("saves a beat effect together with the track's times, as one undo step", async () => {
    found.grid = { beats: [500, 1000, 1500], bpm: 120 };
    await load();
    await waitFor(() => expect((within(shake()).getByRole("option", { name: "On the music's beats" }) as HTMLOptionElement).disabled).toBe(false));
    fireEvent.change(shake(), { target: { value: "beat" } });
    await waitFor(() => expect(stored()?.sequence[0]!.fx).toEqual({ shake: "beat" }));
    expect(stored()!.music!.triggers).toEqual({ beats: [500, 1000, 1500], hits: [700, 2100] });
    expect(screen.getByTestId("fx-shake-count").textContent).toBe("Fires 3 times in this clip.");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(shake().value).toBe(""));
    await waitFor(() => expect(stored()!.music!.triggers).toBeUndefined());
  });

  it("punches in without needing music, and shows it on the picture", async () => {
    await load(plain());
    fireEvent.click(screen.getByLabelText(/Punch in/));
    await waitFor(() => expect(stored()?.sequence[0]!.fx).toEqual({ punch: true }));
    await waitFor(() => expect(video().style.transform).toContain("scale(1.15)"));
  });

  it("marks a picked word as a keyword and shows it in the script", async () => {
    await load(plain());
    fireEvent.click(word("two"));
    fireEvent.click(screen.getByRole("button", { name: "Mark as keyword" }));
    await waitFor(() => expect(word("two").className).toContain("emph"));
    await waitFor(() => expect((stored()?.tokens as Array<{ text?: string; emphasis?: boolean }> | undefined)?.filter((t) => t.emphasis).map((t) => t.text)).toEqual(["two"]));
    fireEvent.click(screen.getByRole("button", { name: "Remove keyword mark" }));
    await waitFor(() => expect(word("two").className).not.toContain("emph"));
  });

  it("fixes a long shot by splitting at a word and punching in the second part", async () => {
    await load(plain());
    fireEvent.click(await screen.findByRole("button", { name: /Change the framing 5 s into the shot/ }));
    await waitFor(() => expect(stored()?.sequence.length).toBe(2));
    expect(stored()!.sequence.map((c) => c.fx)).toEqual([undefined, { punch: true }]);
    await waitFor(() => expect(screen.queryByTestId("long-shot")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(stored()?.sequence.length).toBe(1));
  });
});
