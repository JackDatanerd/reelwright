// @vitest-environment jsdom
// The Moments panel: search, adjust by a line, preview, open, and picking your own.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, emptyProject, transcriptLines, type Project } from "@reelwright/core";
import { MOMENTS_TEXT, MomentsPanel } from "../app/project/moments-panel";
import { MOMENT_TEXT } from "../lib/moments";

const words = Array.from({ length: 100 }, (_, i) => ({ text: i % 5 === 4 ? `w${i}.` : `w${i}`, startMs: i * 1000, endMs: i * 1000 + 800 }));
const project = addTranscript(emptyProject(), "A", buildTokens({ assetId: "A", words, durationMs: 100_000 })).project;
const lines = transcriptLines(project, "A");
const moment = { firstTokenId: lines[4]!.firstTokenId, lastTokenId: lines[9]!.lastTokenId, title: "Big idea", hook: "Watch this", why: "It surprises." };

const server = vi.hoisted(() => ({ saved: [] as unknown[], reply: null as unknown, asked: [] as unknown[] }));
vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: async (_path: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method !== "POST") return { searches: server.saved };
      server.asked.push(init.body);
      if (server.reply instanceof Error) throw server.reply;
      return server.reply;
    },
  };
});

afterEach(() => { cleanup(); server.saved = []; server.asked = []; server.reply = null; });

function show(over: Partial<Parameters<typeof MomentsPanel>[0]> = {}) {
  const props = { projectId: "p", project, videos: [{ id: "A", filename: "call.mp4" }], saved: true, disabled: false, previewing: false, preview: vi.fn(), open: vi.fn(), ...over };
  render(<MomentsPanel {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Find moments" }));
  return props;
}
const opened = (fn: unknown): Project => (fn as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as Project;

describe("the moments panel", () => {
  it("searches and shows what came back", async () => {
    server.reply = { assetId: "A", length: "medium", items: [moment], saved: true };
    const p = show();
    fireEvent.change(screen.getByLabelText(/looking for/), { target: { value: " tips " } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText("Big idea");
    expect(server.asked).toEqual([{ assetId: "A", length: "medium", focus: "tips" }]);
    expect(screen.getByText(MOMENTS_TEXT.opinion)).toBeTruthy();
    expect(screen.getByText(/0:20 to 0:50, 0:30 long/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save Big idea as a clip" }));
    const next = opened(p.open);
    expect(next.sequence).toEqual(project.sequence); // the timeline is left alone
    expect(next.saved!.clips).toMatchObject([{ name: "Big idea", publish: { title: "Watch this" } }]);
    expect((p.open as ReturnType<typeof vi.fn>).mock.calls.at(-1)![2]).toBe(false);
  });

  it("moves the end by a line, previews, saves and opens it", async () => {
    server.saved = [{ assetId: "A", length: "medium", items: [moment] }];
    const p = show();
    await screen.findByText("Big idea");
    fireEvent.click(screen.getByRole("button", { name: "End Big idea one line later" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview Big idea" }));
    expect(opened(p.preview).sequence[0]!.lastTokenId).toBe(lines[10]!.lastTokenId);
    fireEvent.click(screen.getByRole("button", { name: "Edit Big idea as a clip" }));
    expect(opened(p.open).sequence[0]).toMatchObject({ firstTokenId: lines[4]!.firstTokenId, lastTokenId: lines[10]!.lastTokenId });
    expect(opened(p.open).saved).toMatchObject({ open: expect.any(String), clips: [{ name: "Big idea" }] });
    expect(server.asked).toEqual([]);
  });

  it("saves every suggestion at once, and knows which are saved", async () => {
    const second = { firstTokenId: lines[12]!.firstTokenId, lastTokenId: lines[14]!.lastTokenId, title: "Second", hook: "", why: "" };
    server.saved = [{ assetId: "A", length: "medium", items: [moment, second] }];
    const p = show();
    await screen.findByText("Second");
    fireEvent.click(screen.getByRole("button", { name: "Save all as clips" }));
    expect(opened(p.open).saved!.clips.map((c) => c.name)).toEqual(["Big idea", "Second"]);
    expect(p.open).toHaveBeenCalledTimes(1);
    cleanup();
    show({ project: opened(p.open) });
    await screen.findByText("Second");
    expect((screen.getByRole("button", { name: "Save Big idea as a clip" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Edit Big idea as a clip" }).textContent).toBe("Edit");
  });

  it("offers the whole video back, and says when a moment's words are gone", async () => {
    server.saved = [{ assetId: "A", length: "medium", items: [{ ...moment, firstTokenId: "gone" }] }];
    const cut = { ...project, sequence: [{ id: "moment-1", assetId: "A", firstTokenId: lines[4]!.firstTokenId, lastTokenId: lines[9]!.lastTokenId, removed: [] }] };
    const p = show({ project: cut });
    await screen.findByText(MOMENTS_TEXT.gone);
    fireEvent.click(screen.getByRole("button", { name: "Back to the whole video" }));
    expect(opened(p.open).sequence[0]).toMatchObject({ firstTokenId: lines[0]!.firstTokenId });
  });

  it("lets the person pick their own start and end from the transcript", async () => {
    const p = show();
    fireEvent.click(screen.getByText("Pick your own"));
    const find = (text: string) => fireEvent.change(screen.getByLabelText("Search the transcript"), { target: { value: text } });
    find("w15 ");
    fireEvent.click(screen.getByRole("button", { name: "Start at 0:15" }));
    find("w30 ");
    fireEvent.click(screen.getByRole("button", { name: "End at 0:30" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit Your moment 1 as a clip" }));
    await waitFor(() => expect(opened(p.open).sequence[0]).toMatchObject({ firstTokenId: lines[3]!.firstTokenId, lastTokenId: lines[6]!.lastTokenId }));
  });

  it("waits for the save, and says what went wrong", async () => {
    show({ saved: false });
    expect((screen.getByRole("button", { name: "Search" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    const { ApiError } = await import("../lib/api");
    server.reply = new ApiError(429, "moments_limit");
    show();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect((await screen.findByRole("alert")).textContent).toBe(MOMENT_TEXT.moments_limit);
  });
});
