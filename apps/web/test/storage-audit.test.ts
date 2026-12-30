// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadFile } from "../lib/upload";
import { LINK_MAX_AGE_MS, useFreshLinks } from "../lib/use-fresh-links";

/** Storage audit (Section 3). */
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the same file in two tabs", () => {
  it("is not taken up by the second, which removes nothing", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    vi.stubGlobal("navigator", { locks: { request: async (_n: string, _o: unknown, cb: (lock: null) => unknown) => cb(null) } });
    const file = new File([new Uint8Array(4)], "a.mp4", { type: "video/mp4", lastModified: 1 });
    await expect(uploadFile("p", file, "video/mp4", { onProgress: () => {} })).rejects.toMatchObject({ code: "upload_elsewhere" });
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("download links", () => {
  it("are fetched again before they stop working, and not before", async () => {
    vi.useFakeTimers();
    const again = vi.fn();
    renderHook(() => useFreshLinks(Date.now(), again));
    await act(() => vi.advanceTimersByTimeAsync(LINK_MAX_AGE_MS - 60_000));
    expect(again).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(again).toHaveBeenCalled();
  });
});
