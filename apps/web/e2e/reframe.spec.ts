// Session 14 in a real browser: Fill, the position control, keys and Auto-reframe against the fake backend. A real Chromium
// paints a landscape video with white bars at known places into the 9:16 stage; each test takes a screenshot of the stage
// and measures where the bars really are. The expected places are worked out here from the definition of "cover, then a
// window centred on the crop position", NOT with the app's own function, so a mistake shared by the app and its unit tests
// would show up. It cannot say whether the detector finds a real face (see docs/PROGRESS.md).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FAKE } from "../playwright.config";
import { fakeBackend } from "./fake-backend";

const SRC_W = 640, SRC_H = 360, OUT_W = 1080, OUT_H = 1920;
const BAR_X = Array.from({ length: 7 }, (_, i) => 50 + 80 * i); // 20 px wide, in source pixels
let videoFile = "";
test.beforeAll(() => {
  videoFile = join(mkdtempSync(join(tmpdir(), "rw-")), "bars.webm");
  const boxes = BAR_X.map((x) => `drawbox=x=${x}:y=0:w=20:h=${SRC_H}:color=white:t=fill`).join(",");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=c=black:s=${SRC_W}x${SRC_H}:r=25:d=2.4,${boxes}`, "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2.4", "-c:v", "libvpx", "-b:v", "300k", "-c:a", "libopus", "-y", videoFile]);
});

interface Key { t: number; x: number }
/** Where the white bars should be in the stage, in stage pixels, for a crop centre `c` (1/10 000 of the width). */
function expectedBars(c: number, stageW: number): number[] {
  const s = Math.max(OUT_W / SRC_W, OUT_H / SRC_H);
  const sw = SRC_W * s;
  const left = Math.min(Math.max(0, sw - OUT_W), Math.max(0, (c / 10000) * sw - OUT_W / 2));
  return BAR_X.map((x) => ((x + 10) * s - left) * (stageW / OUT_W)).filter((v) => v > 20 && v < stageW - 20);
}
const lerp = (keys: Key[], t: number): number => {
  if (t <= keys[0]!.t) return keys[0]!.x;
  for (let i = 1; i < keys.length; i++) if (t <= keys[i]!.t) { const a = keys[i - 1]!, b = keys[i]!; return a.x + ((b.x - a.x) * (t - a.t)) / (b.t - a.t); }
  return keys[keys.length - 1]!.x;
};

/** The bars as painted: screenshot the stage, decode it with ffmpeg, find the bright runs on one row. */
async function paintedBars(page: Page): Promise<{ bars: number[]; width: number }> {
  const png = await page.getByTestId("stage").screenshot();
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { input: png, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  const row = Math.round(height * 0.18); // above the captions
  const line = new Uint8Array(r.stdout).subarray(row * width, (row + 1) * width);
  const bars: number[] = [];
  for (let i = 0; i < width; ) {
    if (line[i]! > 128) { let j = i, sum = 0, w = 0; while (j < width && line[j]! > 64) { sum += (line[j]! - 16) * (j + 0.5); w += line[j]! - 16; j++; } const c = sum / w; if (c > 20 && c < width - 20) bars.push(c); i = j + 1; } else i++;
  }
  return { bars, width };
}
const seekTo = async (page: Page, ms: number) => {
  await page.getByLabel("Position", { exact: true }).fill(String(ms));
  await expect(page.getByTestId("time")).toContainText(`0:0${Math.floor(ms / 1000)}.${Math.floor((ms % 1000) / 100)}`);
  await page.waitForTimeout(250); // the picture is positioned on the next animation frame
};
const expectBarsAt = async (page: Page, centre: number, tol = 3.5) => {
  const { bars, width } = await paintedBars(page);
  const want = expectedBars(centre, width);
  expect(bars.length, `bars painted ${JSON.stringify(bars)} vs expected ${JSON.stringify(want)}`).toBe(want.length);
  want.forEach((w, i) => expect(Math.abs(bars[i]! - w), `bar ${i}: ${bars[i]} vs ${w}`).toBeLessThan(tol));
};

/** Open the editor; capture the saved document so a test can read the keys the page really stored. */
async function open(page: Page) {
  await fakeBackend(page, videoFile);
  const puts: Array<{ document: { project: { sequence: Array<{ reframe?: { keys: Key[] } }> } } }> = [];
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    const req = route.request();
    const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    if (req.method() === "PUT") { puts.push(JSON.parse(req.postData() ?? "{}")); return route.fulfill({ status: 200, headers: h, body: "{}" }); }
    return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ version: null, document: null }) });
  });
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await expect(page.locator("canvas")).toHaveAttribute("data-caption", "one two three four five six");
  const savedKeys = async (): Promise<Key[]> => {
    await expect.poll(() => puts.length, { timeout: 10_000 }).toBeGreaterThan(0);
    return puts[puts.length - 1]!.document.project.sequence[0]!.reframe?.keys ?? [];
  };
  return { savedKeys, puts };
}

test("Fit is the whole picture; Fill covers the stage centred on the middle of the video", async ({ page }) => {
  await open(page);
  const { bars: fit } = await paintedBars(page);
  expect(fit.length).toBe(0); // Fit shows the whole 16:9 picture as a thin band across the middle: nothing on the sampled row (that row is black bar)
  await page.getByRole("button", { name: "Fill the frame" }).click();
  await page.waitForTimeout(300);
  await expectBarsAt(page, 5000);
});

test("a crop position set with the slider at 1.2 s: the picture glides there, painted where the saved keys say", async ({ page }) => {
  const { savedKeys } = await open(page);
  await page.getByRole("button", { name: "Fill the frame" }).click();
  await seekTo(page, 1200);
  const slider = page.getByLabel("Crop position at the playhead");
  await slider.fill("80");
  await slider.blur(); // releasing the control commits it
  await expect.poll(async () => (await savedKeys()).length).toBe(2);
  const keys = await savedKeys();
  expect(keys[1]!.x).toBe(8000);
  expect(Math.abs(keys[1]!.t - 1200)).toBeLessThanOrEqual(80);
  for (const ms of [0, 600, 1200, 2000]) {
    await seekTo(page, ms);
    await expectBarsAt(page, lerp(keys, ms));
  }
  // one marker per saved key on the timeline
  await expect(page.getByTestId("tl-key")).toHaveCount(2);
});

test("Auto-reframe follows a face that moves from the left to the right, then Undo puts everything back in one step", async ({ page }) => {
  let started = 0;
  const track = { v: 1, width: 640, height: 360, durationMs: 2400, sampleMs: 200, detector: "test", frames: Array.from({ length: 12 }, (_, i) => ({ t: i * 200, faces: [{ x: i < 6 ? 150 : 750, y: 200, w: 90, h: 160, s: 0.9 }] })) };
  const { savedKeys } = await open(page);
  const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };
  await page.route(`${FAKE.api}/api/assets/A/faces`, async (route) => {
    const m = route.request().method();
    if (m === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    if (m === "POST") { started++; return route.fulfill({ status: 202, headers: h, body: JSON.stringify({ status: "queued", jobId: "j1" }) }); }
    return started ? route.fulfill({ status: 200, headers: h, body: JSON.stringify(track) }) : route.fulfill({ status: 404, headers: h, body: JSON.stringify({ error: "not_found" }) });
  });
  await page.getByRole("button", { name: /^Auto-reframe/ }).click();
  await expect(page.getByTestId("reframe-status")).toContainText("main face", { timeout: 20_000 });
  expect(started).toBe(1);
  await expect.poll(async () => (await savedKeys()).length, { timeout: 15_000 }).toBeGreaterThan(1); // the first save may predate the result
  const keys = await savedKeys();
  expect(keys[keys.length - 1]!.x).toBeGreaterThan(keys[0]!.x + 2000);
  for (const ms of [0, 1200, 2200]) { await seekTo(page, ms); await expectBarsAt(page, lerp(keys, ms)); }
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("tl-key")).toHaveCount(0);
  await seekTo(page, 0);
  expect((await paintedBars(page)).bars.length).toBe(0); // back to the whole picture
});

for (const size of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
  test.describe(`${size.width} x ${size.height}`, () => {
    test.use({ viewport: size });
    test("the Framing section is reachable and nothing spills off the page", async ({ page }) => {
      await open(page);
      await page.getByRole("button", { name: "Fill the frame" }).click();
      for (const name of [/^Auto-reframe/, /Whole picture/]) { const el = page.getByRole("button", { name }); await el.scrollIntoViewIfNeeded(); await expect(el).toBeVisible(); }
      const slider = page.getByLabel("Crop position at the playhead");
      await slider.scrollIntoViewIfNeeded();
      await expect(slider).toBeVisible();
      const box = (await slider.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
      const over = await page.evaluate(() => ({ x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight }));
      expect(over.x).toBeLessThanOrEqual(0);
      expect(over.y).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `test-results/reframe/framing-${size.width}.png` });
    });
  });
}
