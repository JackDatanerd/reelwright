// @vitest-environment jsdom
// Session 23: sound effects in the real editor (fake backend), harness as in broll.test.tsx.
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dueCues, isShort, jumped, type Cue } from "../lib/sfx";
import { addTranscript, buildTokens, emptyProject, removeTokens, removeMusic, setClipFx, setMusicTrack, serializeDocument, type BeatGrid, type Project, type Token } from "@reelwright/core";

const found = vi.hoisted(() => ({ grid: null as BeatGrid | null, fail: false, decoded: 0, gate: null as Promise<void> | null }));
vi.mock("../lib/beats", async () => {
  const actual = await vi.importActual<typeof import("../lib/beats")>("../lib/beats");
  return { ...actual, decodeMono: async () => { found.decoded++; await found.gate; if (found.fail) throw new Error("x"); const x = new Float32Array(22050); x[2205] = 1; return x; }, detectInWorker: async () => ({ grid: found.grid, hits: [700, 2100] }) };
});

const WORDS = ["one", "two", "three", "four", "five", "six"];
// A 600 ms pause after every word, so a cut has silence beside it.
const tokens: Token[] = buildTokens({ assetId: "A", words: WORDS.map((text, i) => ({ text, startMs: i * 1000, endMs: i * 1000 + 400 })), durationMs: 6000 });

const calls: string[] = [];
let puts = 0;
let lastPut: { expectedVersion: number | null; document: { project: { captionStyle: unknown; tokens: unknown[]; music: null; sfx?: Array<{ builtin?: string; assetId?: string; licence?: string; hitMs: number; anchor: { on: string } }>; sequence: Array<{ id: string; fx?: Record<string, unknown> }> } } } | null = null;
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
      if (m) return m[1] === "S" ? { kind: "audio", audioUrl: `https://r2.example/${m[1]}.m4a` } : { videoUrl: `https://r2.example/${m[1]}.mp4` };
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
afterEach(() => { cleanup(); calls.length = 0; current = []; puts = 0; lastPut = null; saved = { version: null, document: null }; fontState.ok = true; fontState.gate = null; fontState.asked.length = 0; found.fail = false; found.gate = null; });

const editor = async (props: Partial<Parameters<typeof import("../app/project/editor").Editor>[0]> = {}) => {
  const { Editor } = await import("../app/project/editor");
  return render(<Editor projectId="p" transcribed={["A"]} durations={{ A: 2400, B: 3000 }} request={null} {...props} />);
};
const word = (t: string) => screen.getByRole("button", { name: t });
const video = () => document.querySelector("video") as HTMLVideoElement;
/** The media clock moves; the player follows on its next animation frame. */
const clock = (ms: number) => { video().currentTime = ms / 1000; };


const SOUNDS = [{ id: "S", filename: "boom.wav", status: "ready", durationMs: 900 }, { id: "L", filename: "song.mp3", status: "ready", durationMs: 90_000 }];
/** Two cuts: "two" and "four" are removed. */
const cutProject = () => {
  const p = addTranscript(emptyProject(), "A", tokens).project;
  const ids = p.tokens.filter((t) => t.text === "two" || t.text === "four").map((t) => t.id);
  return removeTokens(p, p.sequence[0]!.id, ids);
};
const load = async () => {
  saved = { version: 3, document: serializeDocument({ ...cutProject(), version: 3 }) };
  await editor({ music: SOUNDS });
  await screen.findByRole("button", { name: "six" });
  return screen.getByRole("region", { name: "Sound effects" });
};
const savedSfx = async (n: number) => waitFor(() => expect(lastPut?.document.project.sfx?.length ?? 0).toBe(n), { timeout: 4000 });

describe("sound effects in the editor", () => {
  it("puts a built-in sound on every cut, shows the lane, and Undo takes all of it back", async () => {
    const panel = await load();
    fireEvent.click(within(panel).getByRole("button", { name: "Put on every cut" }));
    await savedSfx(2);
    expect(lastPut!.document.project.sfx!.map((s) => [s.builtin, s.anchor.on])).toEqual([["hit", "cut"], ["hit", "cut"]]);
    expect(within(screen.getByTestId("sfx-lane")).getAllByRole("button")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await savedSfx(0);
    expect(screen.queryByTestId("sfx-lane")).toBeNull();
  });

  it("an uploaded sound needs a licence first; its hit point is read from the file; long files are not offered", async () => {
    const panel = await load();
    const list = within(panel).getByLabelText("Effect");
    expect([...list.querySelectorAll("option")].map((o) => o.textContent)).not.toContain("song.mp3");
    fireEvent.change(list, { target: { value: "asset:S" } });
    const button = within(panel).getByRole("button", { name: "Put on this cut" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(within(panel).getByLabelText("Source and licence"), { target: { value: "CC0, my own" } });
    fireEvent.click(button);
    await savedSfx(1);
    expect(lastPut!.document.project.sfx![0]).toMatchObject({ assetId: "S", licence: "CC0, my own", hitMs: 100 });
    expect((within(panel).getByLabelText("Effect 1: source and licence") as HTMLInputElement).value).toBe("CC0, my own");
  });

  const putUpload = (panel: HTMLElement) => {
    fireEvent.change(within(panel).getByLabelText("Effect"), { target: { value: "asset:S" } });
    fireEvent.change(within(panel).getByLabelText("Source and licence"), { target: { value: "CC0" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Put at the start of the video" }));
  };

  it("the licence of a placed sound can be corrected, and cannot be emptied", async () => {
    const panel = await load();
    putUpload(panel);
    await savedSfx(1);
    const box = () => within(panel).getByLabelText("Effect 1: source and licence") as HTMLInputElement;
    fireEvent.change(box(), { target: { value: "  " } });
    fireEvent.blur(box());
    expect(box().value).toBe("CC0");
    fireEvent.change(box(), { target: { value: "bought from X" } });
    fireEvent.blur(box());
    await waitFor(() => expect(lastPut!.document.project.sfx![0]!.licence).toBe("bought from X"), { timeout: 4000 });
  });

  it("a sound whose cut is restored is listed as not played", async () => {
    const panel = await load();
    fireEvent.click(within(panel).getByRole("button", { name: "Put on every cut" }));
    await savedSfx(2);
    fireEvent.click(screen.getByRole("button", { name: "Bring all cuts back" }));
    expect(within(panel).getAllByText("Not played: its cut is gone.")).toHaveLength(2);
    expect(screen.queryByTestId("sfx-lane")).toBeNull();
  });
});

describe("sound effects: what the preview starts", () => {
  const cue = (id: string, atMs: number, hitMs = 0): Cue => ({ id, key: "k", atMs, hitMs, gainDb: 0 });
  const length = () => 500;
  it("starts a sound so that its hit point lands on the mark", () => {
    const due = dueCues([cue("a", 2000, 300)], 1600, 250, length, new Set());
    expect(due).toEqual([{ cue: cue("a", 2000, 300), inMs: 100, offsetMs: 0 }]);
  });
  it("joins a sound already going after a seek, and leaves the finished, the far and the started alone", () => {
    const cues = [cue("over", 100), cue("on", 900), cue("far", 3000), cue("done", 1100)];
    expect(dueCues(cues, 1000, 250, length, new Set(["done"]))).toEqual([{ cue: cue("on", 900), inMs: 0, offsetMs: 100 }]);
    expect(dueCues(cues, 1000, 250, () => null, new Set())).toEqual([]); // not loaded yet
  });
  it("knows a seek from playing on, and which uploads are short enough", () => {
    expect([jumped(1000, 1016), jumped(1000, 200), jumped(1000, 2000)]).toEqual([false, true, true]);
    expect(SOUNDS.filter(isShort).map((f) => f.id)).toEqual(["S"]);
  });
});

// Section 12 audit.
describe("sound and effects: what the audit found", () => {
  const upload = (panel: HTMLElement) => {
    fireEvent.change(within(panel).getByLabelText("Effect"), { target: { value: "asset:S" } });
    fireEvent.change(within(panel).getByLabelText("Source and licence"), { target: { value: "CC0" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Put on this cut" }));
  };

  it("keeps saying that a hit point was not found", async () => {
    const panel = await load();
    found.fail = true;
    upload(panel);
    await savedSfx(1);
    expect(screen.getByText(/could not be read here/)).toBeTruthy();
    found.fail = false;
  });

  it("leaves the level alone when its box is emptied", async () => {
    const panel = await load();
    fireEvent.click(within(panel).getByRole("button", { name: "Put on this cut" }));
    await savedSfx(1);
    const box = within(panel).getByLabelText("Effect 1: level in dB") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.blur(box);
    expect(box.value).toBe("-6");
  });

  it("keeps an edit made while a hit point is being found as its own undo step", async () => {
    const panel = await load();
    let open!: () => void;
    found.gate = new Promise<void>((r) => { open = r; });
    upload(panel);
    await new Promise((r) => setTimeout(r, 50));
    fireEvent.click(word("six"));
    fireEvent.keyDown(document.body, { key: "Delete" });
    const removed = () => (lastPut?.document.project.sequence[0] as unknown as { removed: string[] } | undefined)?.removed.length;
    await waitFor(() => expect(removed()).toBe(3), { timeout: 4000 });
    open();
    found.gate = null;
    await savedSfx(1);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await savedSfx(0);
    expect(removed()).toBe(3);
  }, 20000);

  it("lets shake be turned off after the music is removed, and says the export would leave it out", async () => {
    let p = addTranscript(emptyProject(), "A", tokens).project;
    p = removeMusic(setClipFx(setMusicTrack(p, "M"), p.sequence[0]!.id, { shake: "hit" }));
    saved = { version: 9, document: serializeDocument({ ...p, version: 9 }) };
    await editor({ music: SOUNDS });
    await screen.findByRole("button", { name: "six" });
    expect(screen.getByTestId("export-warning").textContent).toMatch(/no music/);
    fireEvent.click(word("one"));
    await waitFor(() => expect(document.getElementById("fx-shake")).toBeTruthy());
    const shake = document.getElementById("fx-shake") as HTMLSelectElement;
    expect(shake.disabled).toBe(false);
    fireEvent.change(shake, { target: { value: "" } });
    await waitFor(() => expect(screen.queryByTestId("export-warning")).toBeNull());
  });
});
