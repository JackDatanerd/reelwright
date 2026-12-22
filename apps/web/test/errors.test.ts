import { describe, expect, it } from "vitest";
import { ERROR_TEXT, explain } from "../lib/api";
import type { JobError } from "@reelwright/media";

// Every error the API or the media job can report must have a human sentence.
const apiErrors = ["unsupported_extension", "unsupported_content_type", "too_large", "storage_quota", "too_many_assets", "size_mismatch", "upload_missing"];
const jobErrors: JobError[] = ["probe_failed", "not_video", "no_video_stream", "too_long", "too_big_dimensions", "ffmpeg_failed", "timeout", "output_failed"];

describe("error text", () => {
  it("covers every API and job error", () => {
    for (const c of [...apiErrors, ...jobErrors, "network"]) expect(ERROR_TEXT[c], c).toBeTruthy();
  });
  it("never shows raw codes to the user", () => {
    expect(explain("some_new_code")).toBe("Something went wrong. Try again.");
    for (const t of Object.values(ERROR_TEXT)) expect(t).not.toMatch(/_/);
  });
});
