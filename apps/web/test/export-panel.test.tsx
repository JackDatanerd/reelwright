// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";
import { EXPORT_ERROR_TEXT, explainExport, formatBytes, statusText, type ExportView } from "../lib/exports";

type Call = { method: string; path: string; body?: unknown };
const world = vi.hoisted(() => ({
  calls: [] as { method: string; path: string; body?: unknown }[],
  list: [] as unknown[],
  handler: null as null | ((c: { method: string; path: string; body?: unknown }) => unknown),
}));
vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: async (path: string, init?: { method?: string; body?: unknown }) => {
      const c = { method: init?.method ?? "GET", path, ...(init?.body !== undefined ? { body: init.body } : {}) };
      world.calls.push(c);
      const r = world.handler?.(c);
      if (r instanceof Error) throw r;
      return r;
    },
  };
});

const ex = (over: Partial<ExportView> = {}): ExportView => ({ id: "e1", status: "queued", attempts: 0, error: null, docVersion: 3, durationMs: null, videoBytes: null, createdAt: "2026-12-14T08:00:00Z", finishedAt: null, ...over });
const panel = async (props: Partial<Parameters<typeof import("../app/project/export-panel").ExportPanel>[0]> = {}) => {
  const { ExportPanel } = await import("../app/project/export-panel");
  return render(<ExportPanel projectId="p" ready whyNot="Waiting for your changes to be saved." savedVersion={() => 3} pollMs={15} {...props} />);
};
afterEach(() => { cleanup(); world.calls.length = 0; world.list = []; world.handler = null; });
const posts = () => world.calls.filter((c) => c.method === "POST");

describe("export panel", () => {
  it("offers another read of the list when it did not get through", async () => {
    let lists = 0;
    world.handler = (c) => (c.path === "/api/projects/p/exports" ? (lists++ === 0 ? new ApiError(503, "network") : { exports: [] }) : {});
    await panel();
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Check again" })).toBeNull());
    expect(lists).toBe(2);
  });

  it("reads a list that did not get through again by itself", async () => {
    vi.useFakeTimers();
    try {
      let lists = 0;
      world.handler = (c) => (c.path === "/api/projects/p/exports" ? (lists++ === 0 ? new ApiError(503, "network") : { exports: [] }) : {});
      await act(async () => { await panel(); });
      await act(() => vi.advanceTimersByTimeAsync(11_000));
      expect([lists, screen.queryByRole("button", { name: "Check again" })]).toEqual([2, null]);
    } finally { vi.useRealTimers(); }
  });

  it("is off, with the reason shown, until everything is saved", async () => {
    world.handler = (c) => (c.path.endsWith("/exports") ? { exports: [] } : {});
    await panel({ ready: false });
    const b = screen.getByRole("button", { name: "Export video" }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(screen.getAllByText("Waiting for your changes to be saved.").length).toBeGreaterThan(0);
    fireEvent.click(b);
    expect(posts()).toHaveLength(0);
  });

  it("starts an export of the saved version, follows it to done, and offers the three downloads", async () => {
    let polls = 0;
    world.handler = (c) => {
      if (c.method === "POST" && c.path === "/api/projects/p/exports") { world.list = [ex()]; return { exportId: "e1", status: "queued" }; }
      if (c.method === "GET" && c.path === "/api/projects/p/exports") {
        if (world.list.length && ++polls === 2) world.list = [ex({ status: "running", attempts: 1 })];
        if (world.list.length && polls >= 4) world.list = [ex({ status: "done", attempts: 1, durationMs: 12_300, videoBytes: 4_500_000 })];
        return { exports: world.list };
      }
      if (c.path === "/api/exports/e1/downloads") return { videoUrl: "https://r2.test/v?sig", srtUrl: "https://r2.test/s?sig", vttUrl: "https://r2.test/t?sig", expiresInSec: 3600 };
      return new Error("unexpected " + c.path);
    };
    await panel();
    fireEvent.click(await screen.findByRole("button", { name: "Export video" }));
    await waitFor(() => expect(posts()[0]).toEqual({ method: "POST", path: "/api/projects/p/exports", body: { expectedVersion: 3 } }));
    await screen.findByText(/Waiting for a free renderer|Rendering your video/);
    await screen.findByText(/Rendering your video/);
    await screen.findByText("Your video is ready (12.3 s, 4.3 MB).");
    const mp4 = (await screen.findByRole("link", { name: "Download video (MP4)" })) as HTMLAnchorElement;
    expect(mp4.href).toBe("https://r2.test/v?sig");
    expect(mp4.getAttribute("download")).toBe(""); // the name is the server's: a browser ignores this one across origins
    expect((screen.getByRole("link", { name: "Captions (SRT)" }) as HTMLAnchorElement).href).toBe("https://r2.test/s?sig");
    expect((screen.getByRole("link", { name: "Captions (VTT)" }) as HTMLAnchorElement).href).toBe("https://r2.test/t?sig");
    // Polling stops once it is done.
    const n = world.calls.length;
    await new Promise((r) => setTimeout(r, 80));
    expect(world.calls.length).toBe(n);
  });

  it("while an export is running the button is off, so a second press cannot start another", async () => {
    world.handler = () => ({ exports: [ex({ status: "running", attempts: 1 })] });
    await panel();
    await screen.findByText(/Rendering your video/);
    expect((screen.getByRole("button", { name: "Export video" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a failed export says why in words and Try again re-queues it", async () => {
    let failed = true;
    world.handler = (c) => {
      if (c.method === "POST" && c.path === "/api/exports/e1/retry") { failed = false; return { exportId: "e1", status: "queued" }; }
      return { exports: [failed ? ex({ status: "failed", attempts: 3, error: "timeout" }) : ex({ status: "queued" })] };
    };
    await panel();
    await screen.findByText(EXPORT_ERROR_TEXT.timeout!);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Waiting for a free renderer…");
    expect(posts()).toEqual([{ method: "POST", path: "/api/exports/e1/retry" }]);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("a refused start shows the reason and nothing else changes", async () => {
    for (const [status, code] of [[409, "document_changed"], [409, "already_running"], [422, "empty"], [409, "asset_not_ready"], [422, "too_long"]] as const) {
      cleanup(); world.calls.length = 0;
      world.handler = (c) => (c.method === "POST" ? new ApiError(status, code) : { exports: [] });
      await panel();
      fireEvent.click(await screen.findByRole("button", { name: "Export video" }));
      await screen.findByRole("alert");
      expect(screen.getByRole("alert").textContent).toBe(EXPORT_ERROR_TEXT[code]);
    }
  });

  it("a lost connection shows a message and the page keeps working", async () => {
    world.handler = () => new ApiError(0, "network");
    await panel();
    await screen.findByText(EXPORT_ERROR_TEXT.network!);
    expect((screen.getByRole("button", { name: "Export video" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("tells you when the finished video is older than your latest saved changes", async () => {
    world.handler = (c) => (c.path.includes("downloads") ? { videoUrl: "a", srtUrl: "b", vttUrl: "c", expiresInSec: 1 } : { exports: [ex({ status: "done", durationMs: 1000, videoBytes: 10, docVersion: 2 })] });
    await panel({ savedVersion: () => 5 });
    await screen.findByText(/made from an earlier version/);
  });

  it("an expired link can be refreshed", async () => {
    let n = 0;
    world.handler = (c) => (c.path.includes("downloads") ? { videoUrl: `https://r2.test/v${++n}`, srtUrl: "b", vttUrl: "c", expiresInSec: 1 } : { exports: [ex({ status: "done", durationMs: 1000, videoBytes: 10 })] });
    await panel();
    expect(((await screen.findByRole("link", { name: "Download video (MP4)" })) as HTMLAnchorElement).href).toBe("https://r2.test/v1");
    fireEvent.click(screen.getByRole("button", { name: "Refresh links" }));
    await waitFor(() => expect((screen.getByRole("link", { name: "Download video (MP4)" }) as HTMLAnchorElement).href).toBe("https://r2.test/v2"));
  });
});

describe("export wording", () => {
  it("every code the Worker or the renderer can produce has its own sentence", () => {
    const codes = [
      "plan_missing", "plan_invalid", "input_failed", "font_failed", "ffmpeg_failed", "timeout", "output_failed", "empty", "too_long", "too_many_segments",
      "too_many_captions", "invalid_project", "asset_not_ready", "storage_failed", // ExportError
      "no_document", "document_changed", "already_running", "not_failed", "not_ready", "network", // API
    ];
    for (const c of codes) expect(EXPORT_ERROR_TEXT[c], c).toBeTruthy();
    expect(explainExport("something_new")).toMatch(/Something went wrong/);
    expect(explainExport(null)).toMatch(/Something went wrong/);
  });
  it("status lines and sizes", () => {
    expect(statusText(ex())).toBe("Waiting for a free renderer…");
    expect(statusText(ex({ attempts: 1 }))).toBe("That attempt did not work. Trying again…");
    expect(statusText(ex({ status: "running", attempts: 2 }))).toBe("Rendering again…");
    expect(formatBytes(500)).toBe("1 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(3 * 1024 ** 3)).toBe("3.00 GB");
  });
});

describe("export per shape (Session 17)", () => {
  const list = [ex({ id: "sq", status: "done", ratio: "1:1", durationMs: 2000 }), ex({ id: "nine", status: "done", ratio: "9:16", durationMs: 1000 })];
  const serve = (l: ExportView[]) => { world.handler = (c) => (c.path.endsWith("/exports") ? (c.method === "GET" ? { exports: l } : {}) : { videoUrl: `https://r2/${c.path.split("/")[3]}.mp4`, srtUrl: "s", vttUrl: "v" }); };

  it("shows the newest finished file of the chosen shape, named after it", async () => {
    serve(list);
    await panel({ ratio: "1:1" });
    const a = await screen.findByRole("link", { name: "Download video (MP4)" });
    expect([a.getAttribute("href"), a.getAttribute("download")]).toEqual(["https://r2/sq.mp4", ""]);
  });
  it("shows nothing for a shape never exported, and asks the Worker for that shape", async () => {
    serve(list);
    await panel({ ratio: "4:5" });
    fireEvent.click(screen.getByRole("button", { name: "Export video" }));
    await waitFor(() => expect(posts()[0]?.body).toEqual({ expectedVersion: 3, ratio: "4:5" }));
    expect(screen.queryByRole("link", { name: "Download video (MP4)" })).toBeNull();
    expect(screen.getByText(/1080 × 1350/)).toBeTruthy();
  });
  it("an export without a shape (from before) is 9:16", async () => {
    serve([ex({ id: "old", status: "done" })]);
    await panel();
    expect((await screen.findByRole("link", { name: "Download video (MP4)" })).getAttribute("href")).toBe("https://r2/old.mp4");
  });
  it("while another shape is rendering, says so and holds the button", async () => {
    serve([ex({ id: "r", status: "running", ratio: "4:5" }), ...list]);
    await panel({ ratio: "1:1" });
    expect((await screen.findByTestId("export-other")).textContent).toContain("A 4:5 export is running");
    expect((screen.getByRole("button", { name: "Export video" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("deleting a finished video", () => {
  const done = () => ex({ status: "done", attempts: 1, durationMs: 1000, videoBytes: 10 });
  it("asks first, then removes it from the panel", async () => {
    let gone = false;
    world.handler = (c) => {
      if (c.method === "DELETE") { gone = true; return { deleted: true }; }
      if (c.path.endsWith("/exports")) return { exports: [{ ...done(), expired: gone }] };
      return { videoUrl: "https://r2.test/v", srtUrl: "https://r2.test/s", vttUrl: "https://r2.test/t", expiresInSec: 60 };
    };
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    await panel();
    const button = await screen.findByRole("button", { name: "Delete video" });
    fireEvent.click(button);
    expect(world.calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByRole("link", { name: "Download video (MP4)" })).toBeNull());
    expect(world.calls.filter((c) => c.method === "DELETE")).toEqual([{ method: "DELETE", path: "/api/exports/e1" }]);
    expect(screen.queryByTestId("export-status")).toBeNull();
    confirm.mockRestore();
  });
});
