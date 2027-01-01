// @vitest-environment jsdom
// The saved clips panel, its export queue, and the Export menu while a clip is open.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addTranscript, buildTokens, createClip, emptyProject, openMoment, openSaved, saveStretch, transcriptLines, type Project } from "@reelwright/core";
import { SavedPanel } from "../app/project/saved-panel";
import { ExportPanel } from "../app/project/export-panel";
import { useSavedExports } from "../lib/use-saved-exports";
import { OLD_SERVER } from "../lib/openings";

const words = Array.from({ length: 100 }, (_, i) => ({ text: i % 5 === 4 ? `w${i}.` : `w${i}`, startMs: i * 1000, endMs: i * 1000 + 800 }));
const withScript = addTranscript(emptyProject(), "A", buildTokens({ assetId: "A", words, durationMs: 100_000 })).project;
const tokens = withScript.tokens.filter((t) => t.kind === "word");
const whole: Project = createClip({ ...withScript, sequence: [] }, { id: "all", firstTokenId: tokens[0]!.id, lastTokenId: tokens.at(-1)!.id });
const lines = transcriptLines(whole, "A");
const project = ["one", "two"].reduce((p, id, n) => {
  const a = lines[n * 4]!, b = lines[n * 4 + 2]!;
  return saveStretch(p, { id, name: `Clip ${id}`, assetId: "A", firstTokenId: a.firstTokenId, lastTokenId: b.lastTokenId }, (base) => openMoment(base, "A", a.firstTokenId, b.lastTokenId)).project;
}, whole);

interface Made { id: string; opening: string; status: string }
const server = vi.hoisted(() => ({ made: [] as Made[], posts: [] as Array<Record<string, unknown>>, old: false }));
vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: async (path: string, init?: { method?: string; body?: Record<string, unknown> }) => {
      if (path.endsWith("/downloads")) return { videoUrl: "https://v", srtUrl: "https://s", vttUrl: "https://t" };
      if (init?.method === "POST") {
        const body = init.body!;
        server.posts.push(body);
        const id = `e${server.posts.length}`;
        server.made.unshift({ id, opening: `clip:${String(body.clip)}`, status: "done" });
        return { exportId: id, status: "queued", ...(server.old ? {} : { clip: body.clip }) };
      }
      return { exports: server.made.map((m) => ({ ...m, attempts: 1, error: null, docVersion: 1, ratio: "9:16", durationMs: 9000, videoBytes: 1000, createdAt: "", finishedAt: "" })) };
    },
  };
});
afterEach(() => { cleanup(); server.made = []; server.posts = []; server.old = false; vi.restoreAllMocks(); });

function Panel({ p, apply }: { p: Project; apply: (next: Project, note: string, moved: boolean) => void }) {
  const exports = useSavedExports("p", true, 5);
  return <SavedPanel project={p} disabled={false} ready ratio="9:16" savedVersion={() => 3} apply={apply} exports={exports} />;
}
const show = (p = project) => { const apply = vi.fn(); render(<Panel p={p} apply={apply} />); return apply; };
const next = (fn: ReturnType<typeof vi.fn>): Project => fn.mock.calls.at(-1)![0] as Project;
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("saved clips", () => {
  it("lists them, opens one and goes back", () => {
    const apply = show();
    expect(screen.getByText("Saved clips (2)")).toBeTruthy();
    click("Edit Clip two");
    expect(next(apply).saved!.open).toBe("two");
    expect(apply.mock.calls.at(-1)![2]).toBe(true);
    cleanup();
    const back = show(openSaved(project, "two").project);
    expect(screen.queryByRole("button", { name: "Save timeline as a clip" })).toBeNull();
    click("Back to the whole video");
    expect(next(back).sequence).toEqual(whole.sequence);
  });
  it("saves the timeline, renames and removes (after asking)", () => {
    const apply = show(whole);
    click("Save timeline as a clip");
    expect(next(apply).saved!.clips).toMatchObject([{ name: "Clip 1" }]);
    expect(next(apply).saved!.clips[0]!.id).toMatch(/^[a-f0-9]{20}$/);
    cleanup();
    const other = show();
    click("Rename Clip one");
    fireEvent.change(screen.getByLabelText("Clip name"), { target: { value: "  Opening  story " } });
    click("Save name");
    expect(next(other).saved!.clips[0]!.name).toBe("Opening story");
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    click("Remove Clip one");
    expect(other).toHaveBeenCalledTimes(1);
    click("Remove Clip one");
    expect(ask).toHaveBeenCalledTimes(2);
    expect(next(other).saved!.clips.map((c) => c.id)).toEqual(["two"]);
  });
  it("exports every clip one after another, and each can be downloaded", async () => {
    show();
    click("Export all (9:16)");
    await waitFor(() => expect(server.posts).toEqual([{ expectedVersion: 3, clip: "one" }, { expectedVersion: 3, clip: "two" }]));
    await waitFor(() => expect(screen.getByRole("button", { name: "Download Clip two" })).toBeTruthy());
    click("Download Clip one");
    await waitFor(() => expect(screen.getByRole("link", { name: "Video (MP4)" }).getAttribute("href")).toBe("https://v"));
  });
  it("stops, and says so, when the server does not know saved clips", async () => {
    server.old = true;
    show();
    click("Export all (9:16)");
    await waitFor(() => expect(screen.getAllByText(OLD_SERVER).length).toBe(2));
    expect(server.posts).toHaveLength(1);
  });
});

describe("the export menu with a clip open", () => {
  const menu = (clip?: string) => render(<ExportPanel projectId="p" ready whyNot="" savedVersion={() => 3} clip={clip} />);
  it("shows and makes that clip's video only", async () => {
    server.made = [{ id: "x", opening: "clip:two", status: "done" }];
    menu("one");
    await waitFor(() => expect(screen.getByRole("button", { name: "Export video" })).toBeTruthy());
    expect(screen.queryByRole("link", { name: "Download video (MP4)" })).toBeNull();
    click("Export video");
    await waitFor(() => expect(server.posts).toEqual([{ expectedVersion: 3, clip: "one" }]));
    await waitFor(() => expect(screen.getByRole("link", { name: "Download video (MP4)" })).toBeTruthy());
  });
  it("and the whole video's menu does not show a clip's", async () => {
    server.made = [{ id: "x", opening: "clip:two", status: "done" }];
    menu();
    await waitFor(() => expect(screen.getByRole("button", { name: "Export video" })).toBeTruthy());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("link", { name: "Download video (MP4)" })).toBeNull();
  });
});
