// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.fn();
vi.mock("../lib/api", () => ({ api: (...a: unknown[]) => api(...a) }));
import { StorageUsed, storageChanged } from "../app/storage-used";

afterEach(() => { cleanup(); api.mockReset(); });

describe("storage used", () => {
  it("is shown, and read again when something is made or removed", async () => {
    api.mockResolvedValueOnce({ usedBytes: 0, maxBytes: 1024 ** 3 }).mockResolvedValue({ usedBytes: 512 * 1024 ** 2, maxBytes: 1024 ** 3 });
    render(<StorageUsed />);
    await waitFor(() => expect(screen.getByTestId("storage-used").textContent).toContain("0 MB of 1.00 GB"));
    act(() => storageChanged());
    await waitFor(() => expect(screen.getByTestId("storage-used").textContent).toContain("512.0 MB of 1.00 GB"));
  });

  it("shows nothing when an older server cannot say", async () => {
    api.mockRejectedValue(new Error("404"));
    render(<StorageUsed />);
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(screen.queryByTestId("storage-used")).toBeNull();
  });
});
