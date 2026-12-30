// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ exports: [] as unknown[] }));
vi.mock("../lib/api", async () => ({
  ...(await vi.importActual<object>("../lib/api")),
  api: async (p: string) => p.endsWith("/exports") ? { exports: world.exports }
    : p.endsWith("/downloads") ? { videoUrl: "https://v", srtUrl: "https://s", vttUrl: "https://t" }
    : { usedBytes: 3_000_000, maxBytes: 5_000_000, projects: [{ projectId: "a", bytes: 1_000_000 }, { projectId: "b", bytes: 2_000_000 }] },
}));
import { ExportPanel } from "../app/project/export-panel";
import { StorageUsed } from "../app/storage-used";
import { fingerprintOf } from "../lib/upload";

afterEach(cleanup);
const ex = (o: object) => ({ status: "done", attempts: 1, error: null, docVersion: 3, ratio: "9:16", opening: null, durationMs: 1000, videoBytes: 5e6, createdAt: "2026-12-14T08:00:00Z", finishedAt: null, expired: false, ...o });

describe("a finished video behind a newer attempt", () => {
  it.each([
    ["cancelled", { status: "failed", error: "cancelled" }],
    ["failed and cleared", { status: "failed", error: "ffmpeg_failed", expired: true }],
    ["queued", { status: "queued" }],
    ["running", { status: "running" }],
  ])("can still be downloaded and deleted when the newest is %s", async (_n, newest) => {
    world.exports = [ex({ id: "new", ...newest }), ex({ id: "old" })];
    render(<ExportPanel projectId="p" ready whyNot="" savedVersion={() => 3} />);
    expect((await screen.findByText("Download video (MP4)")).getAttribute("href")).toBe("https://v");
    expect(screen.getByRole("button", { name: "Delete video" })).toBeTruthy();
    expect(screen.getByTestId("export-kept")).toBeTruthy();
  });
  it("does not tell the person to try again when it is too old to", async () => {
    world.exports = [ex({ id: "new", status: "failed", error: "ffmpeg_failed", expired: true })];
    render(<ExportPanel projectId="p" ready whyNot="" savedVersion={() => 3} />);
    expect((await screen.findByTestId("export-status")).textContent).toContain("Start a new one");
  });
});

describe("what is using the storage", () => {
  it("lists the projects, largest first", async () => {
    render(<StorageUsed projects={[{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }]} />);
    await screen.findByTestId("storage-by-project");
    expect(screen.getAllByRole("link", { hidden: true }).map((a) => a.textContent)).toEqual(["Beta", "Alpha"]);
  });
});

describe("a file's fingerprint", () => {
  it("is the same for the same bytes and differs at either end", async () => {
    const of = (bytes: string) => fingerprintOf(new Blob([bytes]));
    expect(await of("abc")).toMatch(/^[0-9a-f]{64}$/);
    expect(await of("abc")).toBe(await of("abc"));
    expect(await of("abc")).not.toBe(await of("abd"));
    expect(await of("abc")).not.toBe(await of("xbc"));
  });
});
