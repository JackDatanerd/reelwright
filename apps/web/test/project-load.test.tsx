// @vitest-environment jsdom
// Section 15 audit: a status check that fails must not take down the editor or empty the clip list.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ session: true, failing: "" as "" | "projects" | "assets", mounts: 0 }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("id=P") }));
vi.mock("../app/project/editor", async () => {
  const React = await import("react");
  return { Editor: ({ media }: { media: React.ReactNode }) => { React.useEffect(() => { db.mounts++; }, []); return React.createElement("div", { "data-testid": "editor" }, media); } };
});
vi.mock("../lib/supabase", () => {
  const rows: Record<string, unknown> = {
    projects: { name: "Mine" },
    assets: [{ id: "A", filename: "one.mp4", status: "processing", error: null, kind: "video" }],
    jobs: [], transcripts: [],
  };
  const query = (table: string) => {
    const answer = () => (db.failing === table ? { data: null, error: { message: "offline" } } : { data: db.session ? rows[table] : null, error: null });
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(answer()).then(ok) };
    for (const k of ["select", "eq", "in", "order", "limit", "maybeSingle"]) q[k] = () => q;
    return q;
  };
  return { supabase: () => ({ from: query, auth: { getSession: async () => ({ data: { session: db.session ? {} : null } }) } }) };
});
const { default: ProjectPage } = await import("../app/project/page");

afterEach(() => { cleanup(); vi.useRealTimers(); Object.assign(db, { session: true, failing: "", mounts: 0 }); });
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("project screen", () => {
  it.each(["projects", "assets", "signed out"])("keeps the editor and the clips when the check fails (%s)", async (how) => {
    vi.useFakeTimers();
    render(<ProjectPage />);
    await tick(10);
    expect(screen.getByText("one.mp4")).toBeTruthy();
    if (how === "signed out") db.session = false; else db.failing = how as "projects";
    await tick(3100); // the status poll
    expect(screen.getByTestId("editor")).toBeTruthy();
    expect(screen.getByText("one.mp4")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(how === "signed out" ? /signed out/ : /could not be loaded/);
    db.session = true; db.failing = "";
    await tick(5100);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(db.mounts).toBe(1);
  });

  it("asks a signed-out visitor to sign in instead of saying the project is missing", async () => {
    vi.useFakeTimers();
    db.session = false;
    render(<ProjectPage />);
    await tick(10);
    expect(screen.getByRole("alert").textContent).toMatch(/signed out/);
    expect(screen.queryByText(/not found/)).toBeNull();
  });
});
