// @vitest-environment jsdom
// Section 6 audit: a clip being processed says how far it is.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({ percent: 42 as number | null | "down", asked: [] as string[], status: "processing" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("id=P") }));
vi.mock("../app/project/editor", async () => {
  const React = await import("react");
  return { Editor: ({ media }: { media: React.ReactNode }) => React.createElement("div", null, media) };
});
vi.mock("../lib/api", async (original) => ({
  ...(await original<typeof import("../lib/api")>()),
  signInState: async () => ({ state: "in" }),
  api: async (path: string) => {
    if (!path.endsWith("/progress")) return {};
    server.asked.push(path);
    if (server.percent === "down") throw new Error("offline");
    return { percent: server.percent };
  },
}));
vi.mock("../lib/supabase", () => {
  const query = (table: string) => {
    const data = () => table === "projects" ? { name: "Mine" } : table === "assets" ? [{ id: "A", filename: "one.mp4", status: server.status, error: null, kind: "video" }] : [];
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: data(), error: null }).then(ok) };
    for (const k of ["select", "eq", "in", "order", "limit", "maybeSingle"]) q[k] = () => q;
    return q;
  };
  return { supabase: () => ({ from: query }) };
});
const { default: ProjectPage } = await import("../app/project/page");

afterEach(() => { cleanup(); vi.useRealTimers(); Object.assign(server, { percent: 42, asked: [], status: "processing" }); });
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("processing progress on the project screen", () => {
  it("follows the server, and falls back to plain words when there is no number", async () => {
    vi.useFakeTimers();
    render(<ProjectPage />);
    await tick(10);
    expect(screen.getByText("Preparing… 42%")).toBeTruthy();
    server.percent = 80;
    await tick(3100);
    expect(screen.getByText("Preparing… 80%")).toBeTruthy();
    server.percent = "down";
    await tick(3100);
    expect(screen.getByText("Preparing…")).toBeTruthy();
  });
  it("asks only about clips that are being processed", async () => {
    vi.useFakeTimers();
    server.status = "uploaded";
    render(<ProjectPage />);
    await tick(3200);
    expect(screen.getByText("Preparing…")).toBeTruthy();
    expect(server.asked).toEqual([]);
  });
});
