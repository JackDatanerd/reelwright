// @vitest-environment jsdom
// Session 15: the one-click draft in the real editor (fake backend, fake media clock, recording canvas), harness as in reframe-ui.test.tsx.
// It proves the wiring: the draft is built once the transcript is merged, as ONE undo step, saved, reported on the card, and the
// opening-line suggestion is accepted (one undo step) or rejected. It does not prove how the draft sounds or looks on real footage.
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildTokens, type DraftFaces, type Token } from "@reelwright/core";

type Spec = string | number;
function words(spec: Spec[]) {
  let t = 0; let pause = 0;
  const out: Array<{ text: string; startMs: number; endMs: number }> = [];
  for (const s of spec) {
    if (typeof s === "number") { pause += s; continue; }
    t += pause; pause = 0;
    out.push({ text: s, startMs: t, endMs: t + 300 });
    t += 350;
  }
  return { out, end: t + pause };
}
const SPOKEN: Spec[] = [
  "Hi", "everyone,", "welcome", "back.", 700, "um", 700,
  "Today", "we", "talk", "about", "editing.", 1500,
  "Why", "do", "videos", "lose", "people", "early?", 1500,
  "Never", "start", "with", "a", "long", "intro.",
];
const spoken = words(SPOKEN);
const tokens: Token[] = buildTokens({ assetId: "A", words: spoken.out, durationMs: spoken.end });

let puts = 0;
type Saved = { document: { project: { sequence: Array<{ id: string; removed: string[]; tightened?: string[]; reframe?: { keys: unknown[] }; firstTokenId: string }> } } };
let lastPut: Saved | null = null;
let saved: { version: number | null; document: unknown } = { version: null, document: null };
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
afterEach(() => { cleanup(); puts = 0; lastPut = null; saved = { version: null, document: null }; });

const PATH: DraftFaces = { kind: "path", path: [{ t: 0, x: 3000 }, { t: 100_000, x: 6000 }] };
let n = 0;
const load = async (faces: DraftFaces = PATH, note = "") => {
  saved = { version: null, document: null };
  const { Editor } = await import("../app/project/editor");
  render(<Editor projectId="p" transcribed={["A"]} durations={{ A: spoken.end }} request={null} draft={{ assetId: "A", n: ++n, faces, note }} />);
  return screen.findByTestId("draft-card");
};
const scriptText = () => [...document.querySelectorAll(".script .words")].map((el) => el.textContent).join("").replace(/\s+/g, " ").trim(); // words only: line headers have their own text
const finalSave = () => lastPut?.document.project.sequence ?? [];
const undoBtn = () => screen.getByRole("button", { name: "Undo" });

describe("the draft", () => {
  it("is built once the transcript is in, reports what it did, and is saved", async () => {
    const card = await load();
    expect(within(card).getByTestId("draft-cleanup").textContent).toMatch(/cut 1 filler, shortened 3 pauses, took out \d+\.\d s/);
    expect(within(card).getByTestId("draft-framing").textContent).toContain("follows the main face");
    await waitFor(() => expect(finalSave()[0]?.removed).toHaveLength(1), { timeout: 8000 });
    expect(finalSave()[0]!.tightened!.length).toBeGreaterThan(0);
    expect(finalSave()[0]!.reframe!.keys.length).toBeGreaterThan(0);
  });

  it("one Undo draft takes ALL of it back, to the plain transcript", async () => {
    const card = await load();
    await waitFor(() => expect(finalSave()[0]?.removed).toHaveLength(1), { timeout: 8000 });
    fireEvent.click(within(card).getByRole("button", { name: "Undo draft" }));
    await waitFor(() => { const c = finalSave()[0]; expect(c?.removed).toEqual([]); expect(c?.tightened).toBeUndefined(); expect(c?.reframe).toBeUndefined(); }, { timeout: 8000 });
    // and Redo brings the draft back
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    await waitFor(() => expect(finalSave()[0]?.removed).toHaveLength(1), { timeout: 8000 });
  });

  it("explains why framing was skipped, and still cleans up", async () => {
    const card = await load({ kind: "unavailable" }, "Framing was skipped: finding faces failed.");
    expect(within(card).getByTestId("draft-framing").textContent).toContain("skipped");
    expect(card.textContent).toContain("finding faces failed");
    await waitFor(() => expect(finalSave()[0]?.removed).toHaveLength(1), { timeout: 8000 });
    expect(finalSave()[0]!.reframe).toBeUndefined();
  });

  it("offers the question as the opening; accepting moves it to the start in one undo step", async () => {
    const card = await load();
    const hook = within(card).getByTestId("draft-hook");
    expect(hook.textContent).toContain("Why do videos lose people early?");
    expect(hook.textContent).toContain("not a prediction");
    fireEvent.click(within(hook).getByRole("button", { name: "Use as the opening" }));
    await waitFor(() => expect(scriptText()).toMatch(/^Why do videos lose people early\?/));
    await waitFor(() => expect(finalSave()).toHaveLength(3), { timeout: 8000 });
    expect(finalSave()[0]!.firstTokenId).toBe(tokens.find((t) => t.text === "Why")!.id);
    // the draft is no longer the newest edit, so the button says to use Undo
    expect((within(card).getByRole("button", { name: "Undo draft" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(undoBtn());
    await waitFor(() => expect(scriptText()).toMatch(/^Hi everyone, welcome back\./));
    await waitFor(() => expect(finalSave()).toHaveLength(1), { timeout: 8000 });
    expect(finalSave()[0]!.removed).toHaveLength(1); // the draft's clean-up is still there: only the hook step was undone
  });

  it("Not this one shows the next line, then says there are no more, and changes nothing", async () => {
    const card = await load();
    const hook = () => within(card).getByTestId("draft-hook");
    fireEvent.click(within(hook()).getByRole("button", { name: "Not this one" }));
    await waitFor(() => expect(hook().textContent).toContain("Never start with a long intro."));
    expect(hook().textContent).toContain("strong word");
    fireEvent.click(within(hook()).getByRole("button", { name: "Not this one" }));
    await waitFor(() => expect(hook().textContent).toContain("No more opening lines"));
    expect(scriptText()).toMatch(/^Hi everyone, welcome back\./);
    fireEvent.click(within(card).getByRole("button", { name: "Hide this" }));
    expect(screen.queryByTestId("draft-card")).toBeNull();
  });

  it("a video that is already tall says so and crops nothing", async () => {
    const card = await load({ kind: "tall" });
    expect(within(card).getByTestId("draft-framing").textContent).toContain("already tall");
    await waitFor(() => expect(finalSave()[0]?.removed).toHaveLength(1), { timeout: 8000 });
    expect(finalSave()[0]!.reframe).toBeUndefined();
  });
});
