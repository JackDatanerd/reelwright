// @vitest-environment jsdom
// Session 26: the "Export for posting" screen with a fake API. What needs a real video is in e2e/post.spec.ts.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addTranscript, emptyProject, renderKey, setPublish, type Project, type Token } from "@reelwright/core";
import { exportIsStale, postChecks, postProjectChecks, postTextChecks, wrapTitle } from "../lib/publish";
import { PostScreen, type PostScreenProps } from "../app/project/post-screen";

const world = vi.hoisted(() => ({ exports: [] as unknown[], key: "" as string | null, posts: [] as unknown[] }));
vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: async (path: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method === "POST") { world.posts.push(init.body); return { exportId: "e1", status: "queued" }; }
      if (path.endsWith("/exports")) return { exports: world.exports };
      return { videoUrl: "https://r2.example/x.mp4", srtUrl: "s", vttUrl: "v", renderKey: world.key };
    },
  };
});

const words: Token[] = ["Cook", "this", "tonight."].map((text, i) => ({ id: `A-w${i}`, assetId: "A", kind: "word", start: i * 500, end: i * 500 + 400, text }));
const base = (): Project => ({ ...addTranscript(emptyProject(), "A", words).project, version: 3 });
const done = { id: "e1", status: "done", attempts: 1, error: null, docVersion: 3, durationMs: 1400, videoBytes: 2_000_000, createdAt: "", finishedAt: "" };

const open = (over: Partial<PostScreenProps> = {}) => {
  const project = over.project ?? base();
  const props: PostScreenProps = {
    projectId: "p", project, ready: true, whyNot: "", savedVersion: () => project.version, keyNow: () => renderKey(project), fontEpoch: 0,
    onMeasured: () => {}, onChange: vi.fn(), onClose: vi.fn(), ...over,
  };
  return { props, ...render(<PostScreen {...props} />) };
};
const check = (id: string) => document.querySelector(`[data-check="${id}"]`)!.getAttribute("data-status");
beforeEach(() => { world.exports = []; world.posts = []; world.key = renderKey(base()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("post text", () => {
  it("is saved when a box is left, with the hashtags cleaned, and copied as one text", async () => {
    const written: string[] = [];
    vi.stubGlobal("navigator", { userAgent: "jsdom", clipboard: { writeText: async (t: string) => { written.push(t); } } });
    const { props } = open();
    expect((screen.getByRole("button", { name: "Copy caption and hashtags" }) as HTMLButtonElement).disabled).toBe(true);
    expect(check("text")).toBe("fail");
    fireEvent.change(screen.getByLabelText("Caption"), { target: { value: "Dinner in ten" } });
    fireEvent.change(screen.getByLabelText("Hashtags"), { target: { value: "#food, Food quick" } });
    expect(props.onChange).not.toHaveBeenCalled();
    fireEvent.blur(screen.getByLabelText("Hashtags"));
    expect(props.onChange).toHaveBeenLastCalledWith({ title: "", caption: "Dinner in ten", hashtags: ["food", "quick"] });
    expect(screen.getByTestId("post-count").textContent).toBe("27 of 2200 characters");
    expect(check("text")).toBe("pass");
    fireEvent.click(screen.getByRole("button", { name: "Copy caption and hashtags" }));
    await screen.findByText("Copied.");
    expect(written).toEqual(["Dinner in ten\n\n#food #quick"]);
  });
  it("starts from what the project holds, and Escape saves what was typed", () => {
    const { props } = open({ project: setPublish(base(), { caption: "Kept", hashtags: ["a"] }) });
    expect((screen.getByLabelText("Caption") as HTMLTextAreaElement).value).toBe("Kept");
    expect((screen.getByLabelText("Hashtags") as HTMLInputElement).value).toBe("#a");
    fireEvent.change(screen.getByLabelText("Caption"), { target: { value: "Changed" } });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(props.onChange).toHaveBeenCalledWith({ title: "", caption: "Changed", hashtags: ["a"] });
    expect(props.onClose).toHaveBeenCalled();
  });
});

describe("video", () => {
  it("asks for a 9:16 export of the saved version and has no cover before one exists", async () => {
    open();
    expect(screen.getByText(/Export the video first\. The cover/)).toBeTruthy();
    expect(check("video")).toBe("fail");
    fireEvent.click(screen.getByRole("button", { name: "Export video" }));
    await waitFor(() => expect(world.posts).toEqual([{ expectedVersion: 3 }]));
  });
  it("counts an export as current after only the post details changed", async () => {
    world.exports = [done];
    open({ project: { ...setPublish(base(), { caption: "New" }), version: 9 } });
    await waitFor(() => expect(check("video")).toBe("pass"));
    expect(screen.queryByText(/earlier version of the project/)).toBeNull();
    expect((screen.getByRole("button", { name: "Use the frame the video is paused on" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText(/1\.9 MB · 1080 × 1920 MP4/)).toBeTruthy();
  });
  it("says when the video is out of date, and will not take a cover from it", async () => {
    world.exports = [done];
    world.key = "something-else";
    open();
    await screen.findByText(/earlier version of the project/);
    // The export panel says so first; the screen around it hears about the export one render later.
    const use = await screen.findByRole("button", { name: "Use the frame the video is paused on" });
    expect(check("video")).toBe("fail");
    expect((use as HTMLButtonElement).disabled).toBe(true);
  });
  it("remembers the paused frame as a moment of the source", async () => {
    world.exports = [done];
    const { props } = open();
    const player = (await screen.findByLabelText("Finished video")) as HTMLVideoElement;
    Object.defineProperty(player, "currentTime", { configurable: true, value: 0.7 });
    await waitFor(() => expect((screen.getByRole("button", { name: "Use the frame the video is paused on" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Use the frame the video is paused on" }));
    expect(props.onChange).toHaveBeenCalledWith(expect.objectContaining({ cover: { clipId: base().sequence[0]!.id, assetId: "A", srcMs: 700 } }));
  });
  it("a picture that fails the moment the player appears still opens plainly", async () => {
    world.exports = [done];
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
    const before = g.IS_REACT_ACT_ENVIRONMENT;
    g.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      const failed = new Promise<void>((resolve) => {
        const seen = new MutationObserver(() => {
          const v = document.querySelector('video[aria-label="Finished video"]');
          if (v) { seen.disconnect(); v.dispatchEvent(new Event("error")); resolve(); }
        });
        seen.observe(document.body, { childList: true, subtree: true });
      });
      open();
      await failed;
      await new Promise((r) => setTimeout(r, 300));
      expect(screen.getByLabelText("Finished video").getAttribute("crossorigin")).toBeNull();
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = before;
    }
  });
  it("keeps the player's place when the links are replaced", async () => {
    world.exports = [done];
    open();
    const player = (await screen.findByLabelText("Finished video")) as HTMLVideoElement;
    let now = 7;
    Object.defineProperty(player, "currentTime", { configurable: true, get: () => now, set: (v: number) => { now = v; } });
    Object.defineProperty(player, "readyState", { configurable: true, value: 4 });
    fireEvent.timeUpdate(player);
    Object.defineProperty(player, "readyState", { configurable: true, value: 0 }); // a new address is loading
    now = 0;
    fireEvent.timeUpdate(player);
    fireEvent.loadedMetadata(player);
    expect(screen.getByLabelText("Finished video")).toBe(player);
    expect(now).toBe(7);
  });
  it("opens the player plainly, without a cover, when the storage will not let the picture be read", async () => {
    world.exports = [done];
    open();
    const player = await screen.findByLabelText("Finished video");
    expect(player.getAttribute("crossorigin")).toBe("anonymous");
    fireEvent.error(player);
    expect(screen.getByLabelText("Finished video").getAttribute("crossorigin")).toBeNull();
    fireEvent.loadedMetadata(screen.getByLabelText("Finished video")); // it plays plainly: reading was what was refused
    expect(screen.getByText(/storage CORS setting/)).toBeTruthy();
  });
  it("says the video could not be loaded, not the CORS setting, when it does not play plainly either", async () => {
    world.exports = [done];
    open();
    fireEvent.error(await screen.findByLabelText("Finished video"));
    fireEvent.error(screen.getByLabelText("Finished video"));
    expect(screen.getByText(/could not be loaded.*Refresh links/)).toBeTruthy();
    expect(screen.queryByText(/storage CORS setting/)).toBeNull();
  });
});

describe("sending to another app", () => {
  const withShare = (share: (d: { files: File[] }) => Promise<void>) => {
    vi.stubGlobal("navigator", { userAgent: "jsdom", canShare: () => true, share });
    vi.stubGlobal("fetch", async () => ({ ok: true, blob: async () => new Blob(["mp4"]) }));
    world.exports = [done];
  };
  it("is not offered where the browser cannot share a file", async () => {
    world.exports = [done];
    open();
    await screen.findByRole("link", { name: "Download video (MP4)" });
    expect(screen.queryByRole("button", { name: "Get the video ready to send" })).toBeNull();
  });
  it("fetches first, then shares the MP4 on a second press; closing the sheet is not an error", async () => {
    const shared: File[] = [];
    withShare(async (d) => { shared.push(...d.files); throw Object.assign(new Error("closed"), { name: "AbortError" }); });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Get the video ready to send" }));
    fireEvent.click(await screen.findByRole("button", { name: "Send to another app" }));
    await waitFor(() => expect(shared).toHaveLength(1));
    expect([shared[0]!.name, shared[0]!.type]).toEqual(["reelwright.mp4", "video/mp4"]);
    expect(within(screen.getByRole("region", { name: "Video" })).queryByRole("alert")).toBeNull();
  });
  it("can be cancelled while the video is being fetched", async () => {
    withShare(async () => {});
    vi.stubGlobal("fetch", (_u: string, i: RequestInit) => new Promise((_r, no) => i.signal!.addEventListener("abort", () => no(new Error("stopped")))));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Get the video ready to send" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("button", { name: "Get the video ready to send" })).toHaveProperty("disabled", false);
    expect(within(screen.getByRole("region", { name: "Video" })).queryByRole("alert")).toBeNull();
  });
  it("points to Download when sharing is refused", async () => {
    withShare(async () => { throw Object.assign(new Error("no"), { name: "NotAllowedError" }); });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Get the video ready to send" }));
    fireEvent.click(await screen.findByRole("button", { name: "Send to another app" }));
    expect((await screen.findByText(/would not send the video/)).textContent).toContain("Download");
  });
});

const six = ["a", "b", "c", "d", "e", "f"];
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const clipboard = () => {
  const written: string[] = [];
  vi.stubGlobal("navigator", { userAgent: "jsdom", clipboard: { writeText: async (t: string) => { written.push(t); } } });
  return written;
};

describe("Reels and Shorts", () => {
  it("copies five hashtags, says which are left out, and keeps all of them in the box", async () => {
    const written = clipboard();
    open({ project: setPublish(base(), { caption: "Hi", hashtags: six }) });
    press("Reels");
    expect(screen.getByTestId("left-out").textContent).toBe("Instagram takes 5 hashtags, so the copy leaves out #f.");
    press("Copy caption and hashtags");
    await screen.findByText("Copied.");
    expect(written).toEqual(["Hi\n\n#a #b #c #d #e"]);
    expect((screen.getByLabelText("Hashtags") as HTMLInputElement).value).toBe("#a #b #c #d #e #f");
    expect(check("length-reels")).toBe("pass");
    expect(document.querySelector('[data-check="zone-reels"]')).not.toBeNull();
    expect(document.querySelector('[data-check="zone-tiktok"]')).toBeNull();
  });
  it("gives Shorts a title and a description to copy separately, and needs the title before any export", async () => {
    const written = clipboard();
    open({ project: setPublish(base(), { caption: "About it", hashtags: six }) });
    press("Shorts");
    expect(check("title")).toBe("fail");
    expect((screen.getByRole("button", { name: "Copy title" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: " Ten minute dinner " } });
    expect([check("title"), check("text"), check("length-shorts")]).toEqual(["pass", "pass", "pass"]);
    expect(screen.queryByTestId("left-out")).toBeNull(); // YouTube takes all six
    press("Copy title");
    await screen.findByText("Title copied.");
    press("Copy description and hashtags");
    await screen.findByText("Description copied.");
    expect(written).toEqual(["Ten minute dinner", "About it\n\n#a #b #c #d #e #f"]);
  });
  it("does not shade the profile grid on a Short's cover", async () => {
    world.exports = [done];
    open();
    await screen.findByLabelText("Finished video");
    expect(document.querySelectorAll(".post-crop").length).toBe(2);
    press("Shorts");
    expect(document.querySelectorAll(".post-crop").length).toBe(0);
  });
});

describe("the text checks", () => {
  const of = (platform: "tiktok" | "reels" | "shorts", p: Partial<{ title: string; caption: string; hashtags: string[] }>) =>
    Object.fromEntries(postTextChecks(platform, { title: "T", caption: "", hashtags: [], ...p }).map((c) => [c.id, c.status]));
  it("fails a caption that has more than five hashtags of its own", () => {
    expect(of("reels", { caption: "#a #b #c #d #e #f" })).toEqual({ text: "fail" });
    expect(of("tiktok", { caption: "#a #b #c #d #e" })).toEqual({ text: "pass" });
  });
  it("applies YouTube's title and description rules", () => {
    expect(of("shorts", {})).toEqual({ title: "pass", text: "pass" });
    expect(of("shorts", { title: "x".repeat(101) })["title"]).toBe("fail");
    expect(of("shorts", { title: "a <b>" })["title"]).toBe("fail");
    expect(of("shorts", { caption: "1 > 0" })["text"]).toBe("fail");
    expect(of("shorts", { caption: "\u20ac".repeat(1667) })["text"]).toBe("fail"); // 3 bytes each: 5001
    expect(of("shorts", { caption: "\u20ac".repeat(1666) })["text"]).toBe("pass");
  });
});

describe("the helpers", () => {
  it("judges staleness by the fingerprint, and by the version only when there is none", () => {
    expect(exportIsStale({ renderKey: "a", docVersion: 1 }, () => "a", 9)).toBe(false);
    expect(exportIsStale({ renderKey: "a", docVersion: 9 }, () => "b", 9)).toBe(true);
    expect(exportIsStale({ renderKey: null, docVersion: 1 }, () => "a", 2)).toBe(true);
    expect(exportIsStale({ docVersion: 2 }, undefined, 2)).toBe(false);
  });
  it("checks the chosen app's zone and length, and loudness only of a current video", () => {
    const loud = { v: 1 as const, silent: false as const, integratedLufs: -14, truePeakDb: -2, lra: 4, targetLufs: -14, targetPeakDb: -1.5 };
    const p = base();
    const by = (video: "current" | "stale") => new Map(postChecks({ platform: "tiktok", fromProject: postProjectChecks(p, "tiktok"), publish: { title: "", caption: "x".repeat(2199), hashtags: ["ab"] }, video, loudness: loud }).map((c) => [c.id, c.status]));
    expect([...by("current").keys()]).toEqual(["video", "text", "fillers", "pauses", "late-cuts", "zone-tiktok", "length-tiktok", "loudness"]);
    expect(by("current").get("loudness")).toBe("pass");
    expect(by("stale").get("loudness")).toBe("unknown");
    expect(by("current").get("text")).toBe("fail"); // caption + hashtags are over together
  });
  it("wraps a title by whole words", () => {
    const measure = (s: string) => s.length * 10;
    expect(wrapTitle(measure, "  five quick   dinner ideas ", 110)).toEqual(["five quick", "dinner", "ideas"]);
    expect(wrapTitle(measure, "antidisestablishment", 50)).toEqual(["antidisestablishment"]);
    expect(wrapTitle(measure, " ", 50)).toEqual([]);
  });
});
