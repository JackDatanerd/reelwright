// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { addTranscript, buildTokens, emptyProject, serializeDocument } from "@reelwright/core";

const calls: string[] = [];
let lost: string[] | null = [];
/** Readable but for one caption setting of the brand, which is not allowed. */
const broken = () => {
  const d = serializeDocument(addTranscript(emptyProject(), "A", buildTokens({ assetId: "A", words: [{ text: "one", startMs: 0, endMs: 300 }] })).project);
  return { ...d, project: { ...d.project, brand: { colors: { text: "red" } } } };
};
vi.mock("../lib/api", async () => {
  const real = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...real,
    api: async (path: string, init?: { method?: string }) => {
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (path.endsWith("/document/backup")) return { savedAt: null, lost };
      if (path.endsWith("/document")) return { version: 3, document: broken() };
      throw new real.ApiError(409, "conflict");
    },
  };
});

afterEach(() => { cleanup(); calls.length = 0; lost = []; });

const editor = async () => {
  const { Editor } = await import("../app/project/editor");
  return render(<Editor projectId="p" transcribed={[]} durations={{}} request={null} />);
};

describe("a saved project that cannot be read", () => {
  it("says what a repair would leave out, and asks the server only when told to", async () => {
    lost = ["part of the brand"];
    await editor();
    await screen.findByText(/This would be left out: part of the brand/);
    expect(screen.getByRole("button", { name: "Download the file as it is" })).toBeTruthy();
    expect(calls.some((c) => c.includes("/repair"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Repair it" }));
    await vi.waitFor(() => expect(calls).toContain("POST /api/projects/p/document/repair"));
  });

  it("offers only the download when it cannot be repaired", async () => {
    lost = null;
    await editor();
    await screen.findByRole("button", { name: "Download the file as it is" });
    expect(screen.queryByRole("button", { name: "Repair it" })).toBeNull();
  });
});

describe("choosing a way out", () => {
  it("keeps the choice when the request fails for a reason that says nothing about the file", async () => {
    lost = ["part of the brand"];
    await editor();
    fireEvent.click(await screen.findByRole("button", { name: "Repair it" }));
    await vi.waitFor(() => expect(calls).toContain("POST /api/projects/p/document/repair"));
    // The mock answers "conflict": asking again is the way through.
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Repair it" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Repair it" }));
    await vi.waitFor(() => expect(calls.filter((c) => c.includes("/repair"))).toHaveLength(2));
  });
});
