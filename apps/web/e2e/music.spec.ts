// Session 13 in a real browser: the Music panel, the music lane and the preview's music element, against the fake
// backend (no real service). A real Chromium decodes a real WAV; it proves the element plays and is turned down under
// speech and that the panel is reachable at the widths you use. It cannot say how the music SOUNDS.
import { expect, test, type Page } from "@playwright/test";
import { fakeBackend, makeMusic, makeVideo, serveMusic } from "./fake-backend";

let videoFile = "";
let musicFile = "";
test.beforeAll(() => { videoFile = makeVideo(); musicFile = makeMusic(); });

const open = async (page: Page) => {
  await fakeBackend(page, videoFile, { musicFile });
  await serveMusic(page, musicFile);
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await expect(page.locator("canvas")).toHaveAttribute("data-caption", "one two three four five six");
};
const audioState = (page: Page) => page.evaluate(() => {
  const a = document.querySelector("audio")!;
  return { paused: a.paused, t: a.currentTime, volume: a.volume, ready: a.readyState, error: a.error ? a.error.code : null, src: a.currentSrc };
});

for (const size of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
  test.describe(`${size.width} x ${size.height}`, () => {
    test.use({ viewport: size });

    test("choose a track: the panel is reachable, the lane appears, nothing spills off the page", async ({ page }) => {
      await open(page);
      const select = page.getByLabel("Track");
      await select.scrollIntoViewIfNeeded();
      await expect(select).toBeVisible();
      await select.selectOption("M");
      await expect(page.getByTestId("music-lane")).toBeVisible();
      await expect(page.getByTestId("music-lane")).toHaveAttribute("aria-label", /^Music: song\.wav, -18 dB, lowered under speech$/); // 6 s of music under 2.4 s of video: it does not end early
      for (const label of ["Music level", "Lower by"]) { const el = page.getByLabel(label, { exact: false }).first(); await el.scrollIntoViewIfNeeded(); await expect(el).toBeVisible(); }
      const ins = (await page.getByLabel("Inspector", { exact: true }).boundingBox())!;
      const lane = (await page.getByTestId("music-lane").boundingBox())!;
      expect(lane.x).toBeGreaterThanOrEqual(0);
      expect(lane.x + lane.width).toBeLessThanOrEqual(size.width + 1);
      expect(lane.y + lane.height).toBeLessThanOrEqual(size.height + 1);
      expect(ins.x + ins.width).toBeLessThanOrEqual(size.width + 1);
      const over = await page.evaluate(() => ({ x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight }));
      expect(over.x).toBeLessThanOrEqual(0);
      expect(over.y).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `test-results/music/panel-${size.width}.png` });
    });
  });
}

test("the preview plays the music, lowered under speech, and stops with the video", async ({ page }) => {
  await open(page);
  await page.getByLabel("Track").selectOption("M");
  await expect.poll(async () => (await audioState(page)).src).toContain("https://r2.test/M.wav");
  await expect.poll(async () => (await audioState(page)).ready, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  expect((await audioState(page)).error).toBeNull();
  expect((await audioState(page)).paused).toBe(true);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(async () => (await audioState(page)).paused).toBe(false);
  // The words run on (no pause longer than 200 ms), so the video is one stretch of speech: -18 dB -12 dB = -30 dB.
  await expect.poll(async () => (await audioState(page)).t, { timeout: 10_000 }).toBeGreaterThan(0.4);
  const mid = await audioState(page);
  expect(mid.volume).toBeGreaterThan(10 ** (-30 / 20) * 0.9);
  expect(mid.volume).toBeLessThan(10 ** (-30 / 20) * 1.1 + 0.0001);
  // the music is where the video is (the page publishes the player's time too)
  const video = await page.evaluate(() => document.querySelector("video")!.currentTime);
  expect(Math.abs(video - mid.t)).toBeLessThan(0.6);
  // and it stops when the video ends or is paused
  await page.getByRole("button", { name: "Pause", exact: true }).click().catch(() => {});
  await expect.poll(async () => (await audioState(page)).paused, { timeout: 10_000 }).toBe(true);
});

test("with ducking switched off the same preview stays at the music's own level", async ({ page }) => {
  await open(page);
  await page.getByLabel("Track").selectOption("M");
  await page.getByLabel("Lower the music while someone speaks").uncheck();
  await expect.poll(async () => (await audioState(page)).ready, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(async () => (await audioState(page)).t, { timeout: 10_000 }).toBeGreaterThan(0.4);
  const s = await audioState(page);
  expect(s.volume).toBeGreaterThan(10 ** (-18 / 20) * 0.9);
  expect(s.volume).toBeLessThan(10 ** (-18 / 20) * 1.1);
});
