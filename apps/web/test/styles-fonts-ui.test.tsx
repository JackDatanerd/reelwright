// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveTemplate } from "@reelwright/templates";

const calls: Array<[string, string]> = [];
const ID = "11111111-1111-4111-8111-111111111111";
vi.mock("../lib/api", async (original) => ({
  ...(await original<typeof import("../lib/api")>()),
  api: vi.fn(async (path: string, init: { method?: string; body?: unknown } = {}) => {
    calls.push([init.method ?? "GET", path]);
    if (path === "/api/presets" && init.method === "PUT") return { preset: { id: "p1", ...(init.body as object) } };
    if (path === "/api/presets") return { presets: [] };
    if (path === "/api/fonts") return { fonts: [{ id: ID, name: "Brand Sans", bytes: 2000 }] };
    return { deleted: true };
  }),
}));

import { MyFontsPanel, SavedStylesPanel } from "../app/project/my-styles-panel";
import { StylePanel } from "../app/project/style-panel";
import { fontStore, presetStore } from "../lib/user-fonts";

beforeEach(() => { calls.length = 0; fontStore.reset(); presetStore.reset(); });
afterEach(cleanup);

describe("saved styles", () => {
  it("saves the current look under a name, uses it and deletes it", async () => {
    const choose = vi.fn();
    render(<SavedStylesPanel style={{ templateId: "subtitle", custom: { size: 90 } }} disabled={false} choose={choose} />);
    fireEvent.change(screen.getByLabelText("Name for this style"), { target: { value: " Reels " } });
    fireEvent.click(screen.getByRole("button", { name: "Save style" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use Reels" }));
    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ templateId: "subtitle", custom: { size: 90 } }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Reels" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Use Reels" })).toBeNull());
    expect(calls).toContainEqual(["DELETE", "/api/presets/p1"]);
  });
});

describe("the person's own fonts", () => {
  it("are listed, chosen for the captions, and shown by name in the style panel", async () => {
    const choose = vi.fn();
    render(<MyFontsPanel style={{ templateId: "subtitle" }} disabled={false} choose={choose} />);
    fireEvent.click(await screen.findByRole("button", { name: "Use Brand Sans" }));
    const style = choose.mock.calls[0]![0] as Record<string, unknown>;
    expect(style).toMatchObject({ custom: { font: `u:${ID}` } });
    cleanup();
    render(<StylePanel style={style} shown={resolveTemplate(style)} disabled={false} choose={choose} />);
    expect((screen.getByLabelText("Font") as HTMLSelectElement).selectedOptions[0]!.textContent).toBe("Brand Sans");
    expect(screen.queryByLabelText("Thickness")).toBeNull();
  });
});
