// @vitest-environment jsdom
// Section 6, round 4: the sound track picker on the project screen.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ assets: [] as unknown[], jobs: [] as unknown[], transcripts: [] as unknown[], posted: [] as unknown[] }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("id=P") }));
vi.mock("../app/project/editor", async () => {
  const React = await import("react");
  return { Editor: ({ media }: { media: React.ReactNode }) => React.createElement("div", null, media) };
});
vi.mock("../app/storage-used", () => ({ StorageUsed: () => null }));
vi.mock("../lib/api", async () => ({
  ...(await vi.importActual<object>("../lib/api")),
  api: async (path: string, o?: { body?: unknown }) => { if (path.endsWith("/sound-track")) db.posted.push(o?.body); return { percent: null }; },
  signInState: async () => ({ state: "in" }),
}));
vi.mock("../lib/supabase", () => {
  const rows = (table: string) => table === "projects" ? { name: "Mine" } : table === "assets" ? db.assets : table === "jobs" ? db.jobs : db.transcripts;
  const query = (table: string) => {
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(table), error: null }).then(ok) };
    for (const k of ["select", "eq", "in", "order", "limit", "maybeSingle"]) q[k] = () => q;
    return q;
  };
  return { supabase: () => ({ from: query }) };
});
const { default: ProjectPage } = await import("../app/project/page");

const reload = vi.fn();
const tracks = [{ index: 0, channels: 2, name: null }, { index: 1, channels: 1, name: "Mic" }];
const clip = (o: object = {}) => ({ id: "A", filename: "obs.mkv", status: "ready", error: null, kind: "video", has_audio: true, sound_tracks: tracks, sound_used: 0, ...o });
const soundJob = (status: string) => ({ asset_id: "A", kind: "process_media", status, error: null, params: { soundTrack: 1 } });
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const show = async () => { render(<ProjectPage />); await tick(10); };

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(db, { assets: [clip()], jobs: [], transcripts: [], posted: [] });
  vi.stubGlobal("location", { ...window.location, reload });
  vi.stubGlobal("confirm", () => true);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); reload.mockReset(); });

describe("sound tracks", () => {
  it("are offered by name, and choosing one asks the server for it", async () => {
    await show();
    const pick = screen.getByRole("combobox", { name: "Sound track of obs.mkv" });
    expect([...pick.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Track 1 · stereo", "Track 2 · Mic · mono"]);
    fireEvent.change(pick, { target: { value: "1" } });
    await tick(10);
    expect(db.posted).toEqual([{ track: 1 }]);
  });

  it("are not offered for a clip with one", async () => {
    db.assets = [clip({ sound_tracks: null })];
    await show();
    expect(screen.queryByRole("combobox", { name: /Sound track/ })).toBeNull();
  });

  it("reloads the page once a change is through", async () => {
    db.jobs = [soundJob("running")];
    await show();
    expect(screen.getByText(/Changing the sound/)).toBeTruthy();
    db.jobs = [soundJob("done")];
    await tick(3100);
    expect(reload).toHaveBeenCalled();
  });

  it("does not reload after the first processing, whose job closes just after the clip turns ready", async () => {
    db.jobs = [{ asset_id: "A", kind: "process_media", status: "running", error: null, params: {} }];
    await show();
    db.jobs = [{ asset_id: "A", kind: "process_media", status: "done", error: null, params: {} }];
    await tick(3100);
    expect(reload).not.toHaveBeenCalled();
  });

  it("says when the transcript is from another track, and when a change failed", async () => {
    db.assets = [clip({ sound_used: 1 })];
    db.transcripts = [{ asset_id: "A", warnings: [], sound_track: 0 }];
    db.jobs = [soundJob("failed")];
    await show();
    expect(screen.getByText(/transcript is from another sound track/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Prepare the current track again" })).toBeTruthy();
  });
});
