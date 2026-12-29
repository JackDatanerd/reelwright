// @vitest-environment jsdom
// Session 14: reframe in the real editor (fake backend, fake media clock, recording canvas), harness as in music-ui.test.tsx.
// It proves the wiring: the Framing panel, one undo step per edit, saving, the key markers on the timeline, how the preview's
// picture is positioned, and the Auto-reframe flow. It does not prove how a browser draws the picture (e2e/reframe.spec.ts does,
// in real Chromium) or that the detector finds a real face (see PROGRESS.md).
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, emptyProject, objectPositionPercent, pathAt, serializeDocument, setReframeKeys, trimClip, type FaceTrack, type Project, type Token } from "@reelwright/core";

const WORDS = ["one", "two", "three", "four", "five", "six"];
const tokens: Token[] = buildTokens({ assetId: "A", words: WORDS.map((text, i) => ({ text, startMs: i * 400, endMs: i * 400 + 350 })), durationMs: 2400 });

let puts = 0;
let lastPut: { document: { project: { sequence: Array<{ reframe?: { keys: Array<{ t: number; x: number }> } }> } } } | null = null;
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
const keysInSaved = () => lastPut?.document.project.sequence[0]?.reframe?.keys ?? null;
const slider = () => screen.getByLabelText("Crop position at the playhead") as HTMLInputElement;
/** The object-position as a number (jsdom writes 50.000% as 50%). */
const pos = () => parseFloat(video().style.objectPosition);
const fitOf = () => video().style.objectFit;
const expectedPos = (x: number) => parseFloat(objectPositionPercent(1280, 720, x, 1080, 1920).x.toFixed(3));
const move = async (pct: number) => { fireEvent.change(slider(), { target: { value: String(pct) } }); fireEvent.pointerUp(slider()); };

const TRACK: FaceTrack = {
  v: 1, width: 640, height: 360, durationMs: 2400, sampleMs: 200, detector: "test",
  frames: Array.from({ length: 12 }, (_, i) => ({ t: i * 200, faces: [{ x: i < 6 ? 200 : 700, y: 200, w: 100, h: 160, s: 0.9 }] })),
};

describe("Fit and Fill", () => {
  it("a project with no reframe shows Fit, the whole picture, and the inspector says so", async () => {
    await load();
    await waitFor(() => expect(fitOf()).toBe("contain"));
    expect(btn("Whole picture").getAttribute("aria-pressed")).toBe("true");
    expect(btn("Fill the frame").getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByLabelText("Crop position at the playhead")).toBeNull();
    expect(screen.queryAllByTestId("tl-key")).toHaveLength(0);
  });

  it("Fill the frame: the picture covers the stage, centred, a key appears on the timeline, it is saved, and Undo is one step", async () => {
    await load();
    fireEvent.click(btn("Fill the frame"));
    await waitFor(() => expect(fitOf()).toBe("cover"));
    await waitFor(() => expect(pos()).toBe(expectedPos(5000)));
    expect(btn("Fill the frame").getAttribute("aria-pressed")).toBe("true");
    expect(slider().value).toBe("50");
    expect(screen.getAllByTestId("tl-key")).toHaveLength(1);
    // Wait for the save that holds this edit, not just for any save.
    await waitFor(() => {
      expect(keysInSaved()).toEqual([{ t: 0, x: 5000 }]);
    }, { timeout: 8000 });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(fitOf()).toBe("contain"));
    expect(screen.queryAllByTestId("tl-key")).toHaveLength(0);
  });

  it("Fit takes the keys away (and says how to get them back), and Undo brings them back", async () => {
    await load(setReframeKeys(base(), base().sequence[0]!.id, [{ t: 0, x: 2000 }, { t: 1200, x: 8000 }]).project);
    await waitFor(() => expect(fitOf()).toBe("cover"));
    expect(screen.getAllByTestId("tl-key")).toHaveLength(2);
    fireEvent.click(btn("Whole picture"));
    await waitFor(() => expect(fitOf()).toBe("contain"));
    expect(screen.getByText(/^Back to the whole picture/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(fitOf()).toBe("cover"));
    expect(screen.getAllByTestId("tl-key")).toHaveLength(2);
  });
});

describe("keys and the position control", () => {
  it("the picture follows the path as the playhead moves: held, then a straight line, then held", async () => {
    await load(setReframeKeys(base(), base().sequence[0]!.id, [{ t: 400, x: 2000 }, { t: 1600, x: 8000 }]).project);
    for (const [ms, x] of [[0, 2000], [400, 2000], [1000, 5000], [1600, 8000], [2100, 8000]] as const) {
      clock(ms);
      await waitFor(() => expect(pos()).toBe(expectedPos(pathAt([{ t: 400, x: 2000 }, { t: 1600, x: 8000 }], ms))));
      expect(expectedPos(pathAt([{ t: 400, x: 2000 }, { t: 1600, x: 8000 }], ms))).toBeCloseTo(expectedPos(x), 6);
    }
  });

  it("releasing the slider adds a key at the playhead (one undo step), and dragging alone changes nothing", async () => {
    await load(setReframeKeys(base(), base().sequence[0]!.id, [{ t: 0, x: 5000 }]).project);
    await waitFor(() => expect(fitOf()).toBe("cover")); // the first frame is up: loading a video resets its clock
    clock(1200);
    await waitFor(() => expect(screen.getByTestId("time").textContent).toContain("0:01.2"));
    // A drag is many input events: none of them is an edit until the pointer is released.
    for (const v of ["70", "75", "80"]) { fireEvent.change(slider(), { target: { value: v } }); fireEvent.input(slider(), { target: { value: v } }); }
    expect(screen.getAllByTestId("tl-key")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(true);
    fireEvent.pointerUp(slider());
    await waitFor(() => expect(screen.getAllByTestId("tl-key")).toHaveLength(2));
    // Wait for the save that holds this edit, not just for any save.
    await waitFor(() => {
      const k = keysInSaved()!;
      expect(k).toHaveLength(2);
      expect(k[1]!.x).toBe(8000);
      expect(Math.abs(k[1]!.t - 1200)).toBeLessThanOrEqual(40);
    }, { timeout: 8000 });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getAllByTestId("tl-key")).toHaveLength(1));
  });

  it("the nudge buttons move the crop 2% at the playhead; a position can be removed, the last one goes back to Fit", async () => {
    await load(setReframeKeys(base(), base().sequence[0]!.id, [{ t: 0, x: 5000 }]).project);
    fireEvent.click(screen.getByRole("button", { name: "Move the crop 2% right at the playhead" }));
    await waitFor(() => expect(pos()).toBe(expectedPos(5200)));
    fireEvent.click(screen.getByRole("button", { name: "Move the crop 2% left at the playhead" }));
    await waitFor(() => expect(pos()).toBe(expectedPos(5000)));
    clock(1000);
    await waitFor(() => expect(screen.getByTestId("time").textContent).toContain("0:01.0"));
    await move(10);
    await waitFor(() => expect(screen.getByRole("list", { name: "Crop positions" }).children.length).toBe(2));
    const remove = within(screen.getByRole("list", { name: "Crop positions" })).getAllByRole("button", { name: /^Remove/ });
    fireEvent.click(remove[1]!);
    await waitFor(() => expect(screen.getByRole("list", { name: "Crop positions" }).children.length).toBe(1));
    fireEvent.click(within(screen.getByRole("list", { name: "Crop positions" })).getByRole("button", { name: /^Remove/ }));
    await waitFor(() => expect(fitOf()).toBe("contain"));
  });

  it("a key in video that was trimmed away draws no marker (and is kept, so trimming back restores it)", async () => {
    const p0 = base();
    const id = p0.sequence[0]!.id;
    const keyed = setReframeKeys(p0, id, [{ t: 0, x: 2000 }, { t: 1600, x: 6000 }]).project;
    const trimmed = trimClip(keyed, id, "start", tokens.find((t) => t.text === "three")!.id).project; // "three" starts at 800 ms
    expect(trimmed.sequence[0]!.reframe!.keys).toHaveLength(2);
    await load(trimmed);
    await waitFor(() => expect(screen.getAllByTestId("tl-key")).toHaveLength(1));
  });

  it("Go moves the playhead to a key", async () => {
    await load(setReframeKeys(base(), base().sequence[0]!.id, [{ t: 0, x: 3000 }, { t: 1600, x: 7000 }]).project);
    fireEvent.click(within(screen.getByRole("list", { name: "Crop positions" })).getAllByRole("button", { name: /^Go to/ })[1]!);
    await waitFor(() => expect(screen.getByTestId("time").textContent).toContain("0:01.6"));
  });
});

describe("Auto-reframe", () => {
  it("finds the faces, follows the main one, and the whole result is ONE undo step", async () => {
    faces.track = TRACK;
    await load();
    fireEvent.click(btn(/^Auto-reframe/));
    await waitFor(() => expect(screen.getAllByTestId("tl-key").length).toBeGreaterThan(1), { timeout: 6000 });
    await waitFor(() => expect(fitOf()).toBe("cover")); // the picture is framed on the next animation frame
    expect(screen.getByTestId("reframe-status").textContent).toContain("main face");
    // the face moves from the left third to the right third: the crop ends to the right of where it started
    // Wait for the save that holds this edit, not just for any save.
    await waitFor(() => {
      const k = keysInSaved()!;
      expect(k[k.length - 1]!.x).toBeGreaterThan(k[0]!.x + 2000);
    }, { timeout: 8000 });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(fitOf()).toBe("contain"));
    expect(screen.queryAllByTestId("tl-key")).toHaveLength(0);
  });

  it("starts a job only when no track exists yet, and uses an existing one without starting another", async () => {
    faces.track = TRACK;
    await load();
    fireEvent.click(btn(/^Auto-reframe/));
    await waitFor(() => expect(screen.getAllByTestId("tl-key").length).toBeGreaterThan(1), { timeout: 6000 });
    expect(faces.starts).toBe(0); // the track was already there
  });

  it("says so, and changes nothing, when no face was found", async () => {
    faces.track = { ...TRACK, frames: TRACK.frames.map((f) => ({ ...f, faces: [] })) };
    await load();
    fireEvent.click(btn(/^Auto-reframe/));
    await waitFor(() => expect(screen.getByTestId("reframe-status").textContent).toContain("No face was found"));
    expect(screen.queryAllByTestId("tl-key")).toHaveLength(0);
    // the player writes object-fit on its next animation frame, so wait for it (it must stay "contain")
    await waitFor(() => expect(fitOf()).toBe("contain"));
    expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(true);
  });

  it("a failed job shows its reason and leaves the project alone", async () => {
    faces.track = null;
    faces.job = { status: "failed", error: "detector_failed" };
    await load();
    fireEvent.click(btn(/^Auto-reframe/));
    await waitFor(() => expect(screen.getByTestId("reframe-status").textContent).toContain("could not run"));
    expect(faces.starts).toBe(1);
    expect(screen.queryAllByTestId("tl-key")).toHaveLength(0);
  });
});

describe("Auto-reframe again, every clip, and a fresh search", () => {
  const status = () => screen.getByTestId("reframe-status").textContent ?? "";

  it("a second run says nothing changed, not that the clip is gone", async () => {
    faces.track = TRACK;
    await load();
    fireEvent.click(btn(/^Auto-reframe/));
    await waitFor(() => expect(status()).toContain("now follows"));
    fireEvent.click(btn(/^Auto-reframe/));
    await waitFor(() => expect(status()).toContain("already follows"));
  });

  it("Reframe every clip frames the clips that have no crop, then finds nothing left to do", async () => {
    faces.track = TRACK;
    await load();
    fireEvent.click(btn("Reframe every clip"));
    await waitFor(() => expect(status()).toMatch(/Framed 1 of 1 clip /));
    expect(screen.queryAllByTestId("tl-key").length).toBeGreaterThan(0);
    fireEvent.click(btn("Reframe every clip"));
    await waitFor(() => expect(status()).toContain("already has crop positions"));
  });

  it("Find faces again starts a new search although one was stored", async () => {
    faces.track = TRACK;
    await load();
    fireEvent.click(btn("Find faces again"));
    await waitFor(() => expect(faces.starts).toBe(1), { timeout: 8000 });
  });
});
