// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { addTranscript, buildTokens, emptyProject, serializeDocument } from "@reelwright/core";

const doc = (texts: string[]) =>
  serializeDocument({ ...addTranscript(emptyProject(), "A", buildTokens({ assetId: "A", words: texts.map((text, i) => ({ text, startMs: i * 400, endMs: i * 400 + 300 })) })).project, version: 3 });
const puts: unknown[] = [];
vi.mock("../lib/api", async () => {
  const real = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...real,
    api: async (path: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method === "PUT") { puts.push(init.body); return {}; }
      if (path.endsWith("/set-aside/files")) return { at: "2026-12-30T10:00:00Z", document: {}, previous: doc(["earlier"]), previousSavedAt: null };
      if (path.endsWith("/set-aside")) return { at: "2026-12-30T10:00:00Z" };
      if (path.endsWith("/assets")) return { ids: ["A"] };
      if (path.endsWith("/document")) return { version: 3, document: doc(["current"]) };
      throw new real.ApiError(404, "not_found");
    },
  };
});
afterEach(() => { cleanup(); puts.length = 0; });

describe("putting the earlier copy back from the editor", () => {
  it("is one edit that Undo takes back", async () => {
    const { Editor } = await import("../app/project/editor");
    render(<Editor projectId="p" transcribed={[]} durations={{}} request={null} />);
    await screen.findAllByText("current");
    fireEvent.click(await screen.findByRole("button", { name: "Put the earlier copy back" }));
    await screen.findByText("The earlier copy is back.");
    expect(screen.queryAllByText("earlier").length).toBeGreaterThan(0);
    expect(screen.queryAllByText("current")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
    await screen.findAllByText("current");
  });
});
