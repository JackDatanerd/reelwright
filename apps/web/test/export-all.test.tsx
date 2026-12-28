// @vitest-environment jsdom
// "Export all" while the person goes on editing.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOpeningExports } from "../lib/use-opening-exports";

const posts = vi.hoisted(() => [] as { expectedVersion?: number }[]);
vi.mock("../lib/api", async () => ({
  ...(await vi.importActual<typeof import("../lib/api")>("../lib/api")),
  api: async (_path: string, init?: { method?: string; body?: unknown }) => {
    if (init?.method === "POST") { const body = init.body as { expectedVersion?: number; opening: { kind: string } }; posts.push(body); return { exportId: `x${posts.length}`, opening: body.opening.kind }; }
    return { exports: posts.map((_, i) => ({ id: `x${i + 1}`, status: "done" })) };
  },
}));
afterEach(() => { cleanup(); posts.length = 0; });

describe("useOpeningExports", () => {
  it("makes each video from the version saved at the moment it starts", async () => {
    let version = 3;
    const line = { clipId: "c", firstTokenId: "a", lastTokenId: "b" };
    const { result } = renderHook(() => useOpeningExports("p", 1));
    await act(() => result.current.run([{ kind: "command", line }, { kind: "result", line }, { kind: "object", line }], () => version++, "9:16"));
    expect(posts.map((p) => p.expectedVersion)).toEqual([3, 4, 5]);
  });
});
