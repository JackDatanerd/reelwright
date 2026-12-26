// @vitest-environment jsdom
// Session 18b: paste a transcript or SRT in the real editor (fake backend and media), harness as in draft-ui.test.tsx.
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildTokens, type Project, type Token } from "@reelwright/core";

const spoken = ["so", "wanjiru", "opened", "a", "shop"].map((text, i) => ({ text, startMs: i * 400, endMs: i * 400 + 300 }));
const tokens: Token[] = buildTokens({ assetId: "A", words: spoken, durationMs: 2000 });
const SRT = "1\n00:00:00,500 --> 00:00:01,500\nHabari yako leo\n";

let puts = 0;
let lastPut: unknown = null;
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

const loadEditor = async (props: { transcribed: string[]; pasteTargets?: { id: string; filename: string; durationMs: number }[]; onScript?: (ids: string[]) => void }) => {
  const { Editor } = await import("../app/project/editor");
  render(<Editor projectId="p" durations={{ A: 2000, B: 3000 }} request={null} {...props} />);
};
const project = () => (lastPut as { document: { project: Project } } | null)?.document.project as Project;
const scriptText = () => [...document.querySelectorAll(".script .words")].map((el) => el.textContent).join("").replace(/\s+/g, " ").trim();
const paste = (text: string) => fireEvent.change(screen.getByLabelText("Transcript or SRT"), { target: { value: text } });
const undo = () => fireEvent.click(screen.getByRole("button", { name: "Undo" }));
const times = (p: Project) => p.tokens.map((t) => [t.start, t.end]);

describe("paste a transcript", () => {
  it("reviews spelling, applies the ticked words as one undo step and keeps every time", async () => {
    await loadEditor({ transcribed: ["A"] });
    await waitFor(() => expect(scriptText()).toContain("wanjiru"));
    paste("So Wanjiru opened a shop today");
    fireEvent.click(screen.getByRole("button", { name: "Review spelling changes" }));
    expect(screen.getByRole("group", { name: "Spelling changes" }).textContent).toContain("not added): today");
    fireEvent.click(screen.getByRole("checkbox", { name: /so → So/ }));
    fireEvent.click(screen.getByRole("button", { name: "Change 1 word" }));
    expect(scriptText()).toContain("so Wanjiru opened");
    await waitFor(() => expect(lastPut && project().tokens.some((t) => t.text === "Wanjiru")).toBe(true), { timeout: 8000 });
    expect(times(project())).toEqual(times({ tokens } as Project));
    undo();
    expect(scriptText()).toContain("so wanjiru opened");
  });

  it("builds the script of an untranscribed clip from an SRT, and Undo takes it all back", async () => {
    const seen: string[][] = [];
    await loadEditor({ transcribed: [], pasteTargets: [{ id: "B", filename: "b.mp4", durationMs: 3000 }], onScript: (ids) => seen.push(ids) });
    await screen.findByLabelText("Transcript or SRT");
    expect(screen.queryByRole("button", { name: "Review spelling changes" })).toBeNull();
    paste("Habari yako leo");
    const use = () => screen.getByRole("button", { name: "Use SRT as the script of b.mp4" }) as HTMLButtonElement;
    expect(use().disabled).toBe(true);
    expect(screen.getByText(/times must come from an SRT/)).toBeTruthy();
    paste(SRT);
    fireEvent.click(use());
    expect(scriptText()).toBe("0.5s Habari yako leo 1.5s");
    expect(seen.at(-1)).toEqual(["B"]);
    await waitFor(() => expect(project()?.tokens.filter((t) => t.estimated)).toHaveLength(3), { timeout: 8000 });
    undo();
    expect(scriptText()).toBe("");
    expect(seen.at(-1)).toEqual([]);
    await waitFor(() => expect(project()).toMatchObject({ tokens: [], sequence: [] }), { timeout: 8000 });
  });
});

describe("misheard words", () => {
  it("are offered unticked, and change only when ticked", async () => {
    await loadEditor({ transcribed: ["A"] });
    await waitFor(() => expect(scriptText()).toContain("wanjiru"));
    paste("so Njeri opened a shop");
    fireEvent.click(screen.getByRole("button", { name: "Review spelling changes" }));
    const box = screen.getByRole("checkbox", { name: /wanjiru → Njeri/ }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect((screen.getByRole("button", { name: "Change 0 words" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Change 1 word" }));
    expect(scriptText()).toContain("so Njeri opened");
  });
});

describe("clean-up on pasted times", () => {
  it("lists a filler at a guessed time but does not tick it", async () => {
    await loadEditor({ transcribed: [], pasteTargets: [{ id: "B", filename: "b.mp4", durationMs: 3000 }] });
    await screen.findByLabelText("Transcript or SRT");
    paste("1\n00:00:00,000 --> 00:00:02,000\num habari yako\n");
    fireEvent.click(screen.getByRole("button", { name: "Use SRT as the script of b.mp4" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clean up fillers and pauses" }));
    const box = screen.getByRole("checkbox", { name: /Cut “um”/ }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect((screen.getByRole("button", { name: "Remove 1 ticked" }) as HTMLButtonElement).disabled).toBe(false);
    // While a removal is being listened to, the script cannot be edited underneath it.
    fireEvent.click(screen.getByRole("button", { name: /^Listen: Cut “um”/ }));
    for (const name of ["Cut this word", "Start a caption on this word", "Join with the caption before", "Add a word after", "Hide from captions"]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled, name).toBe(true);
    }
  });
});
