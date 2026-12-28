// @vitest-environment jsdom
// Session 16: the checks panel in the real editor (fake backend, fake video clock, recording canvas, a fake picture reader).
// Proves each check shows its status from what was measured, that an unmeasurable one says so, and that no score exists.
// It does not prove that a real video is read correctly: that is e2e/checks.spec.ts in real Chromium.
// (harness copied from editor-ui.test.tsx)
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, setCaptionStyle, type Token } from "@reelwright/core";


const WORDS = ["one", "two", "three", "four", "five", "six"];
const tokens: Token[] = buildTokens({ assetId: "A", words: WORDS.map((text, i) => ({ text, startMs: i * 400, endMs: i * 400 + 350 })), durationMs: 2400 });
const startOf = (text: string) => tokens.find((t) => t.text === text)!.start;

/** What the fake world looks like: the test sets it before the editor opens. */
const world = vi.hoisted(() => ({
  still: false, cors: false, quiet: 0, face: 0 as number | "none", exports: [] as unknown[], loud: undefined as unknown, grabs: [] as number[][],
}));
vi.mock("../lib/frame-source", () => ({
  grabFrames: async (_u: string, times: number[]) => {
    world.grabs.push([...times]);
    if (world.cors) return { ok: false, reason: "cors" };
    const v = (t: number) => (world.still ? 100 : Math.min(255, Math.round(t * 10)));
    return { ok: true, frames: times.map((t) => { const d = new Uint8ClampedArray(4 * 4 * 4); for (let i = 0; i < 16; i++) d.set([v(t), v(t), v(t), 255], i * 4); return { width: 4, height: 4, data: d }; }) };
  },
}));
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
      if (m) return { videoUrl: `https://r2.example/${m[1]}.mp4`, waveformUrl: `https://w.example/${m[1]}.json` };
      if (path === "/api/assets/A/faces") {
        if (world.face === "none") throw new actual.ApiError(404, "not_found");
        return { v: 1, width: 640, height: 360, durationMs: 2400, sampleMs: 200, detector: "t", frames: Array.from({ length: 12 }, (_, i) => ({ t: i * 200, faces: i * 200 >= (world.face as number) ? [{ x: 400, y: 300, w: 200, h: 300, s: 0.9 }] : [] })) };
      }
      if (path === "/api/projects/p/exports") return { exports: world.exports };
      if (/^\/api\/exports\/\w+\/downloads$/.test(path)) return { videoUrl: "https://r2.example/x.mp4", srtUrl: "https://r2.example/x.srt", vttUrl: "https://r2.example/x.vtt", loudness: world.loud };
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
  clearRect() { current = []; clears++; }, strokeText() {}, lineTo() {}, stroke() {}, createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), putImageData() {},
  fillText(t: string) { current.push(t); }, measureText: (t: string) => ({ width: t.length * 30 }),
};
/** What a viewer reads on the canvas right now. */
const shown = () => current.join(" ");
/** The same words, as the page publishes them for browser tests. */
const published = () => document.querySelector("canvas")?.dataset.caption;

beforeAll(() => {
  vi.stubGlobal("fetch", async (url: string) => ({ ok: true, json: async () => ({ peaksPerSec: 50, peaks: [...Array<number>(Math.round(world.quiet * 50)).fill(0.01), ...Array<number>(300).fill(0.8)], url }) }));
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
afterEach(() => { world.still = false; world.cors = false; world.quiet = 0; world.face = 0; world.exports = []; world.loud = undefined; world.grabs = []; cleanup(); calls.length = 0; current = []; puts = 0; lastPut = null; saved = { version: null, document: null }; fontState.ok = true; fontState.gate = null; fontState.asked.length = 0; });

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
const zoneBtn = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}$`) });
const doneExport = (docVersion = 1000) => ({ id: "e1", status: "done", attempts: 1, error: null, docVersion, durationMs: 2400, videoBytes: 1000, createdAt: "2026-12-21T10:00:00Z", finishedAt: "2026-12-21T10:01:00Z" });
const hookPanel = () => screen.getByTestId("hook-checks");
const hookItem = (id: string) => hookPanel().querySelector<HTMLElement>(`[data-check='${id}']`)!;
const statusOf = (id: string) => hookItem(id).dataset.status;
const summary = () => screen.getByTestId("hook-summary").textContent!;
/** Wait for the measuring (an 0.8 s pause after the editor settles) to finish. */
const measured = async () => { await waitFor(() => expect(screen.getByTestId("checks").dataset.measured).toBe("true"), { timeout: 6000 }); };

describe("hook checks in the editor", { timeout: 20_000 }, () => {
  it("lists the six checks of the plan, in order, as 'N of 6', and has no score anywhere", async () => {
    await ready();
    expect(Array.from(hookPanel().querySelectorAll("[data-check]")).map((e) => (e as HTMLElement).dataset.check)).toEqual(["motion", "caption", "face", "voice", "sound", "loop"]);
    await measured();
    expect(summary()).toMatch(/^\d of 6 pass/);
    expect(screen.queryByText(/\/\s?100/)).toBeNull();
    expect(screen.queryByText(/\bscore\b/i)).toBeNull();
    expect(screen.getByText(/not scores and they do not predict/)).toBeTruthy();
  });

  it("a moving video with sound and a face from the start: motion, caption, face, voice and sound pass; the loop jumps (the last picture is not the first)", async () => {
    await ready(); await measured();
    for (const id of ["motion", "caption", "face", "voice", "sound"]) expect(statusOf(id), id).toBe("pass");
    expect(statusOf("loop")).toBe("fail");
    expect(summary()).toMatch(/5 of 6 pass, 1 to fix/);
  });

  it("a frozen picture fails motion and loops cleanly", async () => {
    world.still = true;
    await ready(); await measured();
    expect(statusOf("motion")).toBe("fail");
    expect(hookItem("motion").textContent).toMatch(/almost still/);
    expect(statusOf("loop")).toBe("pass");
  });

  it("sound that only starts 1.6 s into the piece fails the sound check and says when it starts", async () => {
    world.quiet = 1.6;
    await ready(); await measured();
    expect(statusOf("sound")).toBe("fail");
    expect(hookItem("sound").textContent).toMatch(/1\.60 s/);
  });

  it("a face that only appears at 2 s fails; faces not found yet is 'not measured' and says what to do", async () => {
    world.face = 2000;
    await ready(); await measured();
    expect(statusOf("face")).toBe("fail");
    cleanup(); world.face = "none";
    await ready(); await measured();
    expect(statusOf("face")).toBe("unknown");
    expect(hookItem("face").textContent).toMatch(/Auto-reframe/);
    expect(summary()).toMatch(/not measured/);
  });

  it("when the browser may not read the pictures, motion and loop say so (CORS) and the others still run", async () => {
    world.cors = true;
    await ready(); await measured();
    expect(statusOf("motion")).toBe("unknown");
    expect(statusOf("loop")).toBe("unknown");
    expect(hookItem("motion").textContent).toMatch(/CORS/);
    expect(statusOf("sound")).toBe("pass");
    expect(statusOf("caption")).toBe("pass");
  });

  it("marks each result with words, not only a colour (Pass, Fix, Not measured)", async () => {
    world.face = "none";
    await ready(); await measured();
    expect(hookItem("caption").textContent).toMatch(/Pass/);
    expect(hookItem("loop").textContent).toMatch(/Fix/);
    expect(hookItem("face").textContent).toMatch(/Not measured/);
  });

  it("measures the first piece at its own start and the last picture just before the end", async () => {
    await ready(); await measured();
    expect(world.grabs[0]).toEqual([0, 0.2]);
    expect(world.grabs[1]![0]).toBeCloseTo(2.27, 2); // 80 ms before the end of the clip (its last word ends at 2.35 s)
  });

  it("opening the editor never starts a face job or an export", async () => {
    await ready(); await measured();
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });
});

describe("pacing, pre-flight and sound", { timeout: 20_000 }, () => {
  it("pacing says how many shots and the mean, and labels itself a rule", async () => {
    await ready();
    const p = screen.getByTestId("pacing");
    expect(p.textContent).toMatch(/1 shot, 2\.4 s on average/);
    expect(p.textContent).toMatch(/No shot keeps the same framing for more than 5 s/);
    expect(p.textContent).toMatch(/This is a rule/);
  });

  it("pre-flight lists fillers, pauses, each platform's safe zone and length, and counts them", async () => {
    await ready();
    const ids = Array.from(screen.getByTestId("preflight").querySelectorAll("[data-check]")).map((e) => (e as HTMLElement).dataset.check);
    expect(ids).toEqual(["fillers", "pauses", "late-cuts", "zone-reels", "zone-tiktok", "zone-shorts", "zone-grid", "length-reels", "length-tiktok", "length-shorts", "title"]);
    expect(screen.getByTestId("preflight-summary").textContent).toMatch(/^\d+ of 11 pass/);
    const len = screen.getByTestId("preflight").querySelector("[data-check='length-reels']") as HTMLElement;
    expect(len.dataset.status).toBe("pass");
    expect(len.textContent).toMatch(/within the 180 s limit/);
  });

  it("the Reels safe-zone item fails at the template's own place and passes after 'Keep captions clear of Reels'", async () => {
    putLow();
    await ready();
    const item = () => screen.getByTestId("preflight").querySelector("[data-check='zone-reels']") as HTMLElement;
    await waitFor(() => expect(item().dataset.status).toBe("fail"));
    fireEvent.click(zoneBtn("Reels"));
    fireEvent.click(screen.getByRole("button", { name: /Keep captions clear of Reels/ }));
    await waitFor(() => expect(item().dataset.status).toBe("pass"));
  });

  it("loudness is 'measured after your first export' until one exists, and never guessed", async () => {
    await ready();
    const c = screen.getByTestId("sound-check");
    expect(c.textContent).toMatch(/Not measured/);
    expect(c.textContent).toMatch(/not guessed/);
  });

  it("shows what the newest finished export measured: LUFS and true peak, from the exporter's report", async () => {
    world.exports = [doneExport()];
    world.loud = { v: 1, silent: false, integratedLufs: -14.2, truePeakDb: -1.7, lra: 5, targetLufs: -14, targetPeakDb: -1.5 };
    await ready();
    await waitFor(() => expect(screen.getByTestId("sound-check").textContent).toMatch(/-14\.2 LUFS/), { timeout: 6000 });
    expect(screen.getByTestId("sound-check").textContent).toMatch(/-1\.7 dBTP/);
    expect(screen.getByTestId("sound-check").textContent).toMatch(/Pass/);
    expect(screen.getByTestId("export-loudness").textContent).toMatch(/-14\.2 LUFS/); // and in the Export panel
  });

  it("a quiet export is a Fix that says how far off; a damaged report is treated as not measured", async () => {
    world.exports = [doneExport()];
    world.loud = { v: 1, silent: false, integratedLufs: -21, truePeakDb: -9, lra: 5, targetLufs: -14, targetPeakDb: -1.5 };
    await ready();
    await waitFor(() => expect(screen.getByTestId("sound-check").textContent).toMatch(/7\.0 LU quieter/), { timeout: 6000 });
    expect(screen.getByTestId("sound-check").textContent).toMatch(/Fix/);
    cleanup(); world.loud = { v: 1, silent: false, integratedLufs: "loud" };
    await ready();
    await waitFor(() => expect(screen.getByTestId("export-loudness")).toBeTruthy(), { timeout: 6000 });
    expect(screen.getByTestId("sound-check").textContent).toMatch(/Not measured/);
  });
});

describe("scopes", { timeout: 20_000 }, () => {
  it("are read only when asked, then show the histogram, the waveform and how much is clipped", async () => {
    await ready();
    expect(screen.getByTestId("scopes").dataset.state).toBe("idle");
    expect(world.grabs.filter((g) => g.length === 1 && g[0] !== 2.32).length).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: /Read the picture at the playhead/ }));
    await waitFor(() => expect(screen.getByTestId("scopes").dataset.state).toBe("ok"));
    expect(screen.getByTestId("scope-histogram")).toBeTruthy();
    expect(screen.getByTestId("scope-waveform")).toBeTruthy();
    expect(screen.getByTestId("scope-clip").textContent).toMatch(/% of the picture is crushed to black/);
  });

  it("say why when the picture cannot be read, instead of drawing nothing", async () => {
    world.cors = true;
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Read the picture at the playhead/ }));
    await waitFor(() => expect(screen.getByTestId("scopes").dataset.state).toBe("unavailable"));
    expect(screen.getByTestId("scopes").textContent).toMatch(/CORS/);
  });
});
