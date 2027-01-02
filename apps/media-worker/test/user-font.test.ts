import { copyFile, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExportPlan } from "@reelwright/core";
import { keys } from "@reelwright/media";
import { exportVideo } from "../src/export";
import { run } from "../src/exec";
import type { Storage } from "../src/storage";

const fontDir = fileURLToPath(new URL("../../../packages/templates/fonts", import.meta.url));
const TTF = "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf";
const ID = "11111111-1111-4111-8111-111111111111";
const exportId = "00000000-0000-4000-8000-000000000000";
const prefix = `u/${exportId}/p/exports/${exportId}/`;
let dir: string;
let source: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "rw-font-"));
  source = join(dir, "in.mp4");
  const r = await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=360x640:d=2", "-f", "lavfi", "-i", "sine=d=2", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source], { timeoutMs: 60_000 });
  expect(r.code).toBe(0);
}, 90_000);
afterAll(() => rm(dir, { recursive: true, force: true }));

async function render(font: string) {
  const plan: ExportPlan = {
    planVersion: 1, width: 1080, height: 1920, fps: 30, durationMs: 1000,
    segments: [{ assetId: "a", srcStart: 0, srcEnd: 1000, lead: 0, tail: 0 }],
    captions: [{ start: 0, end: 1000, words: [{ text: "Brand", start: 0, end: 1000 }] }],
    captionStyle: { templateId: "subtitle", custom: { font: `u:${ID}` } }, audio: { loudness: false, denoise: false },
  };
  let bytes = 0;
  const storage: Storage = {
    async download(key, dest) {
      if (key === keys.exportPlan(prefix)) await writeFile(dest, JSON.stringify(plan));
      else await copyFile(key.endsWith("/font") ? font : source, dest);
    },
    async upload(_k, src) { bytes = (await stat(src)).size; },
    async uploadBytes() {},
  };
  const out = await exportVideo({ exportId, prefix, planKey: keys.exportPlan(prefix), inputs: [{ assetId: "a", key: "u/x/a" }], fonts: [{ id: ID, key: keys.font("x", ID) }] }, storage, { fontDir });
  return { out, bytes };
}

describe("an export with an uploaded font", () => {
  it.skipIf(!existsSync(TTF))("renders with it", async () => {
    const { out, bytes } = await render(TTF);
    expect(out).toMatchObject({ ok: true });
    expect(bytes).toBeGreaterThan(1000);
  }, 120_000);
  it("fails, and never draws another font, when the file is not a font", async () => {
    expect((await render(source)).out).toEqual({ ok: false, error: "font_failed" });
  }, 120_000);
});
