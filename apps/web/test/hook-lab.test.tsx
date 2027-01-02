// @vitest-environment jsdom
// Session 24: the Hook lab in the real editor (fake backend), harness as in sfx.test.tsx; and the export queue on its own.
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, createTimeMap, emptyProject, serializeDocument, type OpeningChoice, type Project, type Token } from "@reelwright/core";
import { OLD_SERVER, hookList, runQueue, type QueueDeps, type QueueUpdate } from "../lib/openings";
import type { ExportView } from "../lib/exports";

const LINES = ["Welcome to the show.", "I saved 3 hours.", "Put it down.", "This is the thing."];
let at = 0;
const tokens: Token[] = buildTokens({ assetId: "A", words: LINES.flatMap((line) => { at += 600; return line.split(" ").map((text) => { const w = { text, startMs: at, endMs: at + 300 }; at += 300; return w; }); }), durationMs: at + 200 });

const calls: string[] = [];
const posts: Array<{ opening?: OpeningChoice }> = [];
let lastPut: { document: { project: Project } } | null = null;
let saved: { version: number | null; document: unknown } = { version: null, document: null };
let exported: ExportView[] = [];
vi.mock("../lib/fonts", () => ({ FONT_URL: (f: string) => `/fonts/${f}`, resetFontCache: () => {}, ensureTemplateFont: async () => true }));
vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: async (path: string, init?: { method?: string; body?: unknown }) => {
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (path.endsWith("/document")) { if (init?.method === "PUT") { lastPut = JSON.parse(JSON.stringify(init.body)); return {}; } return saved; }
      if (path === "/api/assets/A/transcript") return { tokens };
      if (/\/playback$/.test(path)) return { videoUrl: "https://r2.example/A.mp4" };
      if (/\/faces$/.test(path)) throw new actual.ApiError(404, "not_found");
      if (/\/downloads$/.test(path)) return { videoUrl: "https://r2.example/x.mp4", srtUrl: "https://r2.example/x.srt", vttUrl: "https://r2.example/x.vtt" };
      if (path === "/api/projects/p/exports") {
        if (init?.method !== "POST") return { exports: exported };
        const body = init.body as { opening?: OpeningChoice };
        posts.push(body);
        const id = `e${posts.length}`;
        exported = [{ id, status: "done", attempts: 1, error: null, docVersion: 3, opening: body.opening!.kind, durationMs: 2000, videoBytes: 10, createdAt: "", finishedAt: "" }, ...exported];
        return { exportId: id, status: "queued", opening: body.opening!.kind };
      }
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
afterEach(() => { cleanup(); calls.length = 0; posts.length = 0; current = []; lastPut = null; exported = []; saved = { version: null, document: null }; });

const editor = async (props: Partial<Parameters<typeof import("../app/project/editor").Editor>[0]> = {}) => {
  const { Editor } = await import("../app/project/editor");
  return render(<Editor projectId="p" transcribed={["A"]} durations={{ A: 2400, B: 3000 }} request={null} {...props} />);
};
const word = (t: string) => screen.getByRole("button", { name: t });
const video = () => document.querySelector("video") as HTMLVideoElement;

const base = (): Project => ({ ...addTranscript(emptyProject(), "A", tokens).project, version: 3 });
const openLab = async () => {
  saved = { version: 3, document: serializeDocument(base()) };
  await editor();
  await screen.findByRole("button", { name: "show." });
  fireEvent.click(screen.getByRole("button", { name: "Hook lab" }));
  return screen.getByRole("dialog", { name: "Hook lab" });
};
const card = (kind: string) => screen.getByTestId(`hook-card-${kind}`);
const button = (kind: string, name: string | RegExp) => within(card(kind)).getByRole("button", { name }) as HTMLButtonElement;
const firstWord = (p: Project) => p.tokens.find((t) => t.kind === "word" && t.start >= createTimeMap(p).segments[0]!.srcStart)?.text; // it may start a breath early

describe("the Hook lab in the editor", () => {
  it("shows the current opening and three built from the person's own lines, with checks and no score", async () => {
    const lab = await openLab();
    expect((within(card("command")).getByLabelText("Line") as HTMLSelectElement).selectedOptions[0]!.textContent).toBe("Put it down.");
    expect((within(card("result")).getByLabelText("Line") as HTMLSelectElement).selectedOptions[0]!.textContent).toBe("I saved 3 hours.");
    expect((within(card("object")).getByLabelText("Line") as HTMLSelectElement).selectedOptions[0]!.textContent).toBe("This is the thing.");
    for (const k of ["current", "command", "result", "object"]) expect(screen.getByTestId(`hook-count-${k}`).textContent).toMatch(/\d of \d checks pass/);
    expect(lab.textContent).not.toMatch(/\/100|predicted/i);
    expect(lastPut).toBeNull(); // looking changes nothing
  });

  it("Use this opening is one undo step, and Undo brings the original back exactly", async () => {
    await openLab();
    fireEvent.click(button("command", "Use this opening"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(lastPut).not.toBeNull(), { timeout: 4000 });
    const used = lastPut!.document.project;
    expect(firstWord(used)).toBe("Put");
    expect(used.sfx).toEqual([expect.objectContaining({ builtin: "hit", anchor: { on: "start" } })]);
    lastPut = null;
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(lastPut).not.toBeNull(), { timeout: 4000 });
    expect({ ...lastPut!.document.project, version: 3 }).toEqual(base());
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Preview shows the opening without saving it, and can be stopped", async () => {
    await openLab();
    fireEvent.click(button("result", "Preview Result first"));
    expect(screen.queryByRole("dialog")).toBeNull();
    const bar = screen.getByTestId("opening-preview");
    expect(bar.textContent).toMatch(/Result first.*Not saved/);
    await new Promise((r) => setTimeout(r, 1200));
    expect(lastPut).toBeNull();
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(bar).getByRole("button", { name: "Stop previewing" }));
    expect(screen.queryByTestId("opening-preview")).toBeNull();
  });

  it("lets the person change the line and switch an extra off", async () => {
    await openLab();
    const list = within(card("command")).getByLabelText("Line") as HTMLSelectElement;
    fireEvent.change(list, { target: { value: [...list.options].find((o) => o.textContent === "This is the thing.")!.value } });
    expect(within(card("command")).getByTestId("hook-why-command").textContent).toBe("You chose this line.");
    fireEvent.click(within(card("command")).getByLabelText("Hit at 0:00"));
    fireEvent.click(button("command", "Use this opening"));
    await waitFor(() => expect(lastPut).not.toBeNull(), { timeout: 4000 });
    expect(firstWord(lastPut!.document.project)).toBe("This");
    expect(lastPut!.document.project.sfx).toBeUndefined();
  });

  it("the editor's keys do nothing while the lab covers it, and Escape closes it", async () => {
    const lab = await openLab();
    fireEvent.keyDown(document.body, { key: "Delete" });
    fireEvent.keyDown(lab, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Export all three asks the server for each opening in turn and offers the files", async () => {
    const lab = await openLab();
    fireEvent.click(within(lab).getByRole("button", { name: "Export all three" }));
    await waitFor(() => expect(posts).toHaveLength(3), { timeout: 15_000 });
    expect(posts.map((p) => p.opening!.kind)).toEqual(["command", "result", "object"]);
    expect(Object.keys(posts[0]!.opening!.line).sort()).toEqual(["clipId", "firstTokenId", "lastTokenId"]);
    await within(card("object")).findByRole("link", { name: "Download Object first (MP4)" }, { timeout: 10_000 });
    expect(lastPut).toBeNull();
  }, 30_000);
});

// ---- the export queue on its own ----
const choices = (["command", "result", "object"] as const).map((kind): OpeningChoice => ({ kind, line: { clipId: "c", firstTokenId: "a", lastTokenId: "b" } }));
const view = (id: string, status: ExportView["status"], error: string | null = null): ExportView => ({ id, status, attempts: 1, error, docVersion: 1, durationMs: null, videoBytes: null, createdAt: "", finishedAt: null });
const run = async (deps: Partial<QueueDeps>) => {
  const seen: QueueUpdate[] = [];
  let n = 0;
  await runQueue(choices, { start: async (c) => ({ exportId: `x${++n}`, opening: c.kind }), list: async () => [1, 2, 3, 4].map((i) => view(`x${i}`, "done")), sleep: async () => {}, cancelled: () => false, ...deps }, (u) => seen.push(u));
  const last = Object.fromEntries(seen.map((u) => [u.kind, u]));
  return { seen, states: choices.map((c) => last[c.kind]!.state), last };
};
const fail = (code: string) => Object.assign(new Error(code), { code });

describe("runQueue", () => {
  it("renders one at a time: the next starts only when the one before has finished", async () => {
    const log: string[] = [];
    let polls = 0;
    await run({
      start: async (c) => { log.push(`start ${c.kind}`); polls = 0; return { exportId: c.kind, opening: c.kind }; },
      list: async () => { polls++; if (polls === 2) log.push("done"); return choices.map((c) => view(c.kind, polls < 2 ? "running" : "done")); },
    });
    expect(log).toEqual(["start command", "done", "start result", "done", "start object", "done"]);
  });
  it("waits while another export is running", async () => {
    let busy = 2;
    const r = await run({ start: async (c) => { if (busy-- > 0) throw fail("already_running"); return { exportId: "x1", opening: c.kind }; }, list: async () => [view("x1", "done")] });
    expect(r.states).toEqual(["done", "done", "done"]);
  });
  it("goes on after one render fails, and asks again when the list cannot be read", async () => {
    let asked = 0;
    const r = await run({ list: async () => { if (asked++ === 0) throw fail("network"); return [view("x1", "failed", "ffmpeg_failed"), view("x2", "done"), view("x3", "done")]; } });
    expect(r.states).toEqual(["failed", "done", "done"]);
  });
  it("stops when the project changed, and says why on the rest", async () => {
    const r = await run({ start: async () => { throw fail("document_changed"); } });
    expect(r.states).toEqual(["failed", "not_started", "not_started"]);
    expect(r.last.object!.text).toMatch(/project changed/);
  });
  it("carries on when the change was only that the person saved again", async () => {
    let refused = 0;
    const r = await run({ start: async (c) => { if (refused++ === 0) throw fail("document_changed"); return { exportId: "x1", opening: c.kind }; }, list: async () => [view("x1", "done")] });
    expect(r.states).toEqual(["done", "done", "done"]);
  });
  it("notices an older server that ignored the opening", async () => {
    let started = 0;
    const r = await run({ start: async () => { started++; return { exportId: "x1" }; } });
    expect(started).toBe(1);
    expect(r.last.command!.text).toBe(OLD_SERVER);
    expect(r.states).toEqual(["failed", "not_started", "not_started"]);
  });
});

describe("hookList", () => {
  it("counts a sound effect in the first second as the sound hit", () => {
    const sound = (firstEffectMs: number | undefined) => hookList({ captions: [], voiceStartMs: null, measured: { soundHitMs: null }, firstEffectMs, lastCutOffMs: undefined }).find((c) => c.id === "sound")!.status;
    expect([sound(undefined), sound(0), sound(2000)]).toEqual(["fail", "pass", "fail"]);
  });
});
