// @vitest-environment jsdom
// Session 25: the command bar in the real editor (fake backend, mocked plan), harness as in hook-lab.test.tsx.
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, type Project, type Token } from "@reelwright/core";

const words = "Um, welcome to the show. I saved 3 hours.".split(" ").map((text, i) => ({ text, startMs: 600 + i * 300, endMs: 900 + i * 300 }));
const tokens: Token[] = buildTokens({ assetId: "A", words, durationMs: 4000 });

const posts: Array<{ command: string; expectedVersion: number }> = [];
let reply: () => unknown = () => ({ operations: [] });
let lastPut: { document: { project: Project } } | null = null;
let saved: { version: number | null; document: unknown } = { version: null, document: null };
vi.mock("../lib/fonts", () => ({ FONT_URL: (f: string) => `/fonts/${f}`, resetFontCache: () => {}, ensureTemplateFont: async () => true }));
vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: async (path: string, init?: { method?: string; body?: unknown }) => {
      if (path.endsWith("/document")) { if (init?.method === "PUT") { lastPut = JSON.parse(JSON.stringify(init.body)); return {}; } return saved; }
      if (path === "/api/assets/A/transcript") return { tokens };
      if (/\/playback$/.test(path)) return { videoUrl: "https://r2.example/A.mp4" };
      if (/\/faces$/.test(path)) throw new actual.ApiError(404, "not_found");
      if (path === "/api/projects/p/command") { posts.push(init!.body as (typeof posts)[number]); const r = reply(); if (r instanceof Error) throw new actual.ApiError(429, r.message); return r; }
      if (path === "/api/projects/p/exports") return { exports: [] };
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
afterEach(() => { cleanup(); posts.length = 0; current = []; lastPut = null; saved = { version: null, document: null }; });

const editor = async () => {
  const { Editor } = await import("../app/project/editor");
  return render(<Editor projectId="p" transcribed={["A"]} durations={{ A: 4000 }} request={null} />);
};
const base = (): Project => ({ ...addTranscript(emptyProject(), "A", tokens).project, version: 3 });
const open = async () => {
  saved = { version: 3, document: serializeDocument(base()) };
  await editor();
  await screen.findByRole("button", { name: "show." });
  fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
  return screen.getByRole("dialog", { name: "Command bar" });
};
const ask = async (dialog: HTMLElement, text: string) => {
  fireEvent.change(within(dialog).getByLabelText("What should change?"), { target: { value: text } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
};
const undo = () => screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
const two = { operations: [{ op: "remove_fillers" }, { op: "set_style", case: "upper" }] };

describe("the command bar", () => {
  it("shows the changes for review and applies them as one undo step", async () => {
    reply = () => two;
    const dialog = await open();
    await ask(dialog, "cut fillers, all caps");
    await within(dialog).findByText("Cut fillers (um, uh, er) in every line");
    expect(posts).toEqual([{ command: "cut fillers, all caps", expectedVersion: 3 }]);
    expect(lastPut).toBeNull(); // reviewing changes nothing
    expect(undo().disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(lastPut).not.toBeNull());
    expect(lastPut!.document.project.sequence[0]!.removed).toHaveLength(1);
    expect(lastPut!.document.project.captionStyle).toEqual({ case: "upper" });
    lastPut = null;
    fireEvent.click(undo());
    await waitFor(() => expect(lastPut).not.toBeNull());
    expect({ ...lastPut!.document.project, version: 3 }).toEqual(base());
    expect(undo().disabled).toBe(true);
  });

  it("leaves out what is unticked", async () => {
    reply = () => two;
    const dialog = await open();
    await ask(dialog, "x");
    fireEvent.click((await within(dialog).findAllByRole("checkbox"))[0]!);
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(lastPut).not.toBeNull());
    expect(lastPut!.document.project.sequence[0]!.removed).toEqual([]);
  });

  it("previews without saving and goes back to the same list", async () => {
    reply = () => two;
    const dialog = await open();
    await ask(dialog, "x");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Preview" }));
    const bar = screen.getByTestId("command-preview");
    await new Promise((r) => setTimeout(r, 1200));
    expect(lastPut).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "Back to the list" }));
    expect(within(screen.getByRole("dialog")).getAllByRole("checkbox")).toHaveLength(2);
  });

  it("refuses a list it cannot check, and says when the limit is reached", async () => {
    reply = () => ({ operations: [{ op: "publish" }] });
    const dialog = await open();
    await ask(dialog, "post it");
    await within(dialog).findByText(/not a list of allowed changes/);
    expect(within(dialog).queryByRole("button", { name: "Apply" })).toBeNull();
    reply = () => ({ operations: [] });
    await ask(dialog, "post it now");
    await within(dialog).findByText("That isn't something the command bar can do.");
    reply = () => new Error("command_limit");
    await ask(dialog, "again");
    await within(dialog).findByText(/today's commands/);
    expect(lastPut).toBeNull();
  });

  it("keeps the editor's keys quiet while open; Escape closes it", async () => {
    const dialog = await open();
    fireEvent.keyDown(document.body, { key: "Delete" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(undo().disabled).toBe(true);
  });
});
