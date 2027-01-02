// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { buildTokens, createClip, emptyProject, keepDeclined } from "@reelwright/core";
import { CleanupPanel } from "../app/project/cleanup-panel";

afterEach(cleanup);
const tokens = buildTokens({ assetId: "a1", words: [{ text: "One", startMs: 0, endMs: 280 }, { text: "um", startMs: 300, endMs: 580 }, { text: "two.", startMs: 600, endMs: 880 }] });
const project = createClip({ ...emptyProject(), tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });

describe("keeping what was unticked", () => {
  it("offers to keep when nothing is ticked, and to offer kept fillers again", () => {
    const apply = vi.fn(), offerAgain = vi.fn();
    const panel = (p: typeof project) => <CleanupPanel project={p} disabled={false} listening={null} listen={vi.fn()} apply={apply} offerAgain={offerAgain} />;
    const view = render(panel(project));
    fireEvent.click(screen.getByRole("button", { name: "Clean up fillers and pauses" }));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Keep 1 unticked" }));
    const [chosen, declined] = apply.mock.calls[0]!;
    expect(chosen).toEqual([]);
    view.rerender(panel(keepDeclined(project, declined)));
    fireEvent.click(screen.getByRole("button", { name: "Clean up fillers and pauses" }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Offer it again" }));
    expect(offerAgain).toHaveBeenCalled();
  });
});
