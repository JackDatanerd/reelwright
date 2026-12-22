// @vitest-environment jsdom
// Session 17: the 9:16 / 4:5 / 1:1 switch in the real editor (harness as in reframe-ui.test.tsx). How it looks is e2e/ratios.spec.ts.
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, setReframeKeys, type Project, type Token } from "@reelwright/core";

const WORDS = ["one", "two", "three", "four", "five", "six"];
const tokens: Token[] = buildTokens({ assetId: "A", words: WORDS.map((text, i) => ({ text, startMs: i * 400, endMs: i * 400 + 350 })), durationMs: 2400 });

let puts = 0;
let lastPut: { document: { project: { captionStyle: Record<string, unknown>; sequence: Array<{ reframe?: unknown; reframeAt?: Record<string, unknown> }> } } } | null = null;
let saved: { version: number | null; document: unknown } = { version: null, document: null };
const faces = vi.hoisted(() => ({ track: null as unknown, starts: 0, job: { status: "done", error: null as string | null } as { status: string; error: string | null } | null, fetchFails: null as string | null }));
vi.mock("../lib/fonts", () => ({ FONT_URL: (f: string) => `/fonts/${f}`, resetFontCache: () => {}, ensureTemplateFont: async () => true }));
vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: async (path: string, init?: { method?: string; body?: unknown }) => {
      if (path.endsWith("/document")) { if (init?.method === "PUT") { puts++; lastPut = JSON.parse(JSON.stringify(init.body)); return {}; } return saved; }
      if (path === "/api/assets/A/transcript") return { tokens };
      if (/^\/api\/assets\/\w+\/playback$/.test(path)) return { videoUrl: "https://r2.example/A.mp4" };
      throw new Error(`unexpected ${path}`);
    },
  };
});
// The face job: what the real `liveDeps` would ask the network, answered here.
vi.mock("../lib/faces", async () => {
  const actual = await vi.importActual<typeof import("../lib/faces")>("../lib/faces");
  return {
    ...actual,
    liveDeps: {
      fetchTrack: async () => faces.track,
      start: async () => { faces.starts++; },
      jobState: async () => faces.job,
      sleep: async () => {},
      now: () => Date.now(),
    },
  };
});

const media = new WeakMap<object, { t: number; paused: boolean }>();
const m = (el: object) => { let s = media.get(el); if (!s) media.set(el, (s = { t: 0, paused: true })); return s; };
const ctx = new Proxy({ measureText: (t: string) => ({ width: t.length * 30 }) } as Record<string, unknown>, { get: (o, k: string) => (k in o ? o[k] : () => {}), set: (o, k: string, v) => { o[k] = v; return true; } });

beforeAll(() => {
  configure({ asyncUtilTimeout: 4000 });
  const P = HTMLMediaElement.prototype;
  Object.defineProperty(P, "currentTime", { configurable: true, get() { return m(this).t; }, set(v: number) { m(this).t = v; } });
  Object.defineProperty(P, "paused", { configurable: true, get() { return m(this).paused; } });
  Object.defineProperty(P, "ended", { configurable: true, get() { return false; } });
  // A landscape 1280x720 picture (jsdom has none).
  Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", { configurable: true, get() { return 1280; } });
  Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", { configurable: true, get() { return 720; } });
  P.play = function () { m(this).paused = false; return Promise.resolve(); };
  P.pause = function () { m(this).paused = true; };
  P.load = function (this: HTMLMediaElement) { m(this).t = 0; queueMicrotask(() => this.dispatchEvent(new Event("loadedmetadata"))); };
  HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as HTMLCanvasElement["getContext"];
});
afterEach(() => { cleanup(); puts = 0; lastPut = null; saved = { version: null, document: null }; faces.track = null; faces.starts = 0; faces.job = { status: "done", error: null }; faces.fetchFails = null; });

const base = () => addTranscript(emptyProject(), "A", tokens).project;
const load = async (project: Project = base(), version = 3) => {
  saved = { version, document: serializeDocument({ ...project, version }) };
  const { Editor } = await import("../app/project/editor");
  render(<Editor projectId="p" transcribed={["A"]} durations={{ A: 2400 }} request={null} />);
  await screen.findByRole("button", { name: "four" });
};
const video = () => document.querySelector("video") as HTMLVideoElement;
const clock = (ms: number) => { video().currentTime = ms / 1000; };
const panel = () => screen.getByTestId("reframe-panel");
const btn = (name: string | RegExp) => within(panel()).getByRole("button", { name });

const fitOf = () => video().style.objectFit;
const shape = (r: string) => fireEvent.click(within(screen.getByRole("group", { name: "Shape" })).getByRole("button", { name: r }));
const canvas = () => document.querySelector("canvas") as HTMLCanvasElement;
const stage = () => screen.getByTestId("stage");
const savedClip = () => lastPut?.document.project.sequence[0];
const nudge = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const box = () => screen.getByTestId("caption-box").dataset.box!;
const undo = () => fireEvent.click(screen.getByRole("button", { name: "Undo" }));
const filled = () => setReframeKeys(base(), base().sequence[0]!.id, [{ t: 0, x: 3000 }]).project;

describe("the shape switch (Session 17)", () => {
  it("starts at 9:16 and reshapes the preview; nothing is saved by looking", async () => {
    await load();
    expect([canvas().width, canvas().height, stage().dataset.ratio]).toEqual([1080, 1920, "9:16"]);
    for (const [r, h] of [["4:5", 1350], ["1:1", 1080], ["9:16", 1920]] as const) {
      shape(r);
      expect([canvas().width, canvas().height, stage().dataset.ratio]).toEqual([1080, h, r]);
      expect(Number(stage().style.getPropertyValue("--ar"))).toBeCloseTo(1080 / h);
    }
    expect(puts).toBe(0);
  });

  it("offers safe zones and their pre-flight rows for 9:16 only; lengths stay", async () => {
    await load();
    fireEvent.click(screen.getByRole("button", { name: "Reels" }));
    expect(screen.queryByTestId("zone-overlay")).not.toBeNull();
    expect(screen.getByTestId("preflight").textContent).toContain("Captions clear of Reels");
    shape("1:1");
    expect(screen.queryByTestId("zone-overlay")).toBeNull();
    expect(screen.queryByRole("group", { name: "Safe zones" })).toBeNull();
    expect(screen.getByTestId("preflight").textContent).not.toContain("Captions clear of");
    expect(screen.getByTestId("preflight").textContent).toContain("Length for Reels");
    shape("9:16");
    expect(screen.queryByTestId("zone-overlay")).not.toBeNull();
  });

  it("moves the caption box for one shape only, as one undo step", async () => {
    await load();
    nudge("Up");
    const nine = box();
    shape("1:1");
    expect(box()).toBe(nine); // follows until given its own
    nudge("Up");
    expect(box()).not.toBe(nine);
    await waitFor(() => expect(lastPut?.document.project.captionStyle).toHaveProperty("boxes.1:1"));
    shape("9:16");
    expect(box()).toBe(nine);
    shape("4:5");
    expect(box()).toBe(nine);
    undo();
    shape("1:1");
    expect(box()).toBe(nine);
    expect((screen.getByRole("button", { name: "Same place as 9:16" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("frames a ratio on its own, leaving 9:16 as it was, and can go back to following it", async () => {
    await load(filled());
    shape("4:5");
    expect(screen.getByTestId("framing-source").textContent).toContain("is using the 9:16 framing");
    await waitFor(() => expect(fitOf()).toBe("cover"));
    fireEvent.click(btn("Whole picture"));
    await waitFor(() => expect(fitOf()).toBe("contain"));
    await waitFor(() => expect(savedClip()?.reframeAt).toEqual({ "4:5": "fit" }));
    expect(savedClip()?.reframe).toBeTruthy();
    shape("9:16");
    await waitFor(() => expect(fitOf()).toBe("cover"));
    shape("4:5");
    await waitFor(() => expect(fitOf()).toBe("contain"));
    fireEvent.click(btn("Same as 9:16"));
    await waitFor(() => expect(fitOf()).toBe("cover"));
    await waitFor(() => expect(savedClip()?.reframeAt).toBeUndefined());
  });

  it("a wide video has no height control; 9:16 never does", async () => {
    await load(filled());
    for (const r of ["9:16", "4:5", "1:1"]) {
      shape(r);
      await waitFor(() => expect(fitOf()).toBe("cover"));
      expect(screen.queryByLabelText("Height of the crop at the playhead")).toBeNull();
    }
  });

  it("a tall video gets a height control at 4:5 and 1:1, which moves the picture and saves the height for that shape", async () => {
    const P = HTMLVideoElement.prototype;
    Object.defineProperty(P, "videoWidth", { configurable: true, get() { return 720; } });
    Object.defineProperty(P, "videoHeight", { configurable: true, get() { return 1280; } });
    try {
      await load();
      shape("1:1");
      clock(500);
      fireEvent.click(btn("Fill the frame"));
      const height = await screen.findByLabelText("Height of the crop at the playhead");
      await waitFor(() => expect(video().style.objectPosition).toBe("50% 50%"));
      fireEvent.change(height, { target: { value: "0" } });
      fireEvent.pointerUp(height);
      await waitFor(() => expect(video().style.objectPosition).toMatch(/ 0%$/));
      await waitFor(() => expect(JSON.stringify(savedClip()?.reframeAt?.["1:1"])).toContain('"y":0'));
      expect(savedClip()?.reframe).toBeUndefined();
    } finally {
      Object.defineProperty(P, "videoWidth", { configurable: true, get() { return 1280; } });
      Object.defineProperty(P, "videoHeight", { configurable: true, get() { return 720; } });
    }
  });
});
