// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SetAside } from "../app/project/set-aside";

let at: string | null = null;
let previous: unknown = null;
let older: { id: number; at: string }[] | undefined;
const calls: string[] = [];
vi.mock("../lib/api", () => ({
  api: async (path: string) => {
    calls.push(path);
    if (path.includes("?older=")) return { at, document: "the older file", previous: null, previousSavedAt: null };
    return path.endsWith("/files") ? { at, document: "the file", previous, previousSavedAt: null } : { at, older };
  },
}));
afterEach(() => { cleanup(); calls.length = 0; at = null; previous = null; older = undefined; });

const show = (putBack = vi.fn(async () => "The earlier copy is back."), download = vi.fn()) => {
  render(<SetAside path="/p/document" disabled={false} download={download} putBack={putBack} />);
  return { putBack, download };
};

describe("files set aside", () => {
  it("shows nothing when there are none, and does not fetch any files", async () => {
    show();
    await vi.waitFor(() => expect(calls).toEqual(["/p/document/set-aside"]));
    expect(screen.queryByRole("button", { name: "Download that file" })).toBeNull();
  });

  it("downloads both and puts the earlier copy back", async () => {
    at = "2026-12-30T10:00:00Z"; previous = "the copy";
    const { download, putBack } = show();
    fireEvent.click(await screen.findByRole("button", { name: "Download that file" }));
    await vi.waitFor(() => expect(download).toHaveBeenCalledWith("the file", "reelwright-set-aside-project.json"));
    fireEvent.click(screen.getByRole("button", { name: "Download the earlier copy" }));
    await vi.waitFor(() => expect(download).toHaveBeenCalledWith("the copy", "reelwright-earlier-copy.json"));
    const back = screen.getByRole("button", { name: "Put the earlier copy back" });
    await vi.waitFor(() => expect(back.hasAttribute("disabled")).toBe(false));
    fireEvent.click(back);
    await screen.findByText("The earlier copy is back.");
    expect(putBack).toHaveBeenCalledWith("the copy");
  });

  it("says so when there was no earlier copy", async () => {
    at = "2026-12-30T10:00:00Z";
    const { putBack } = show();
    fireEvent.click(await screen.findByRole("button", { name: "Put the earlier copy back" }));
    await screen.findByText("There was no earlier copy to set aside.");
    expect(putBack).not.toHaveBeenCalled();
  });

  it("offers a file set aside before the latest one too", async () => {
    at = "2026-12-30T10:00:00Z"; older = [{ id: 7, at: "2026-12-01T10:00:00Z" }];
    const { download } = show();
    await screen.findByText(/Set aside earlier/);
    fireEvent.click(screen.getAllByRole("button", { name: "Download that file" })[1]!);
    await vi.waitFor(() => expect(download).toHaveBeenCalledWith("the older file", "reelwright-set-aside-project-2.json"));
    expect(calls).toContain("/p/document/set-aside/files?older=7");
  });
});
