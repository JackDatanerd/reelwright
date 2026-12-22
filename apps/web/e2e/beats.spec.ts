// Session 19 in a real browser: the music is really decoded and the detector really runs in its worker, on an invented
// 120 BPM click track, against the fake backend. It says nothing about real music (scripts/beats.ts measures that).
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeBackend, makeVideo, serveMusic } from "./fake-backend";

// Pauses between words, so there is silence a cut can move in.
const spoken: Array<[string, number, number]> = [["one", 0, 300], ["two", 400, 700], ["three", 1200, 1500], ["four", 1600, 1900], ["five", 1950, 2150], ["six", 2180, 2380]];
const tokens = spoken.map(([text, start, end], i) => ({ id: `A-w${i}`, assetId: "A", kind: "word", start, end, text }));
let videoFile = "";
let musicFile = "";
test.beforeAll(() => {
  videoFile = makeVideo();
  musicFile = join(mkdtempSync(join(tmpdir(), "rw-")), "click.wav");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.8*sin(2*PI*900*t)*exp(-90*mod(t\\,0.5)):s=44100:d=12", "-y", musicFile]);
});

const open = async (page: Page) => {
  await fakeBackend(page, videoFile, { musicFile, tokens });
  await serveMusic(page, musicFile);
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await page.getByLabel("Track").selectOption("M");
  await expect(page.getByTestId("bpm")).toContainText("120 BPM", { timeout: 20_000 });
};
const videoMs = (page: Page) => page.evaluate(() => [...document.querySelectorAll("video")].find((v) => v.style.visibility !== "hidden")!.currentTime * 1000);
const cutThree = async (page: Page) => {
  await page.getByRole("button", { name: "three", exact: true }).click();
  await page.getByRole("button", { name: "Cut this word" }).click();
  await expect(page.getByTestId("beat-sync")).toContainText("0 of 1 cut");
};

test("cut a word, nudge the cut onto the beat, undo", async ({ page }) => {
  await open(page);
  await cutThree(page);
  await page.getByRole("button", { name: /^Nudge to beat/ }).click();
  await expect(page.getByTestId("beat-sync")).toContainText("100% (1 of 1 cut");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByTestId("beat-sync")).toContainText("0 of 1 cut");
});

test("Auto-cut to beat is reviewed first and applies as one step", async ({ page }) => {
  await open(page);
  await cutThree(page);
  await page.getByRole("button", { name: "Auto-cut to beat" }).click();
  await expect(page.getByTestId("beat-preview")).toContainText("On a beat now: 0 of 1. With the ticked moves: 1 of 1.");
  await page.getByTestId("beat-review").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/beats/review.png" });
  await page.getByRole("button", { name: "Move 1 cut" }).click();
  await expect(page.getByTestId("beat-sync")).toContainText("100%");
});

test("Loop beat keeps the video inside one beat", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Loop 4 beats" }).waitFor();
  await page.getByRole("button", { name: "Loop beat" }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  const seen: number[] = [];
  for (let i = 0; i < 20; i++) { await page.waitForTimeout(90); seen.push(await videoMs(page)); }
  expect(Math.max(...seen), seen.join(" ")).toBeLessThan(620);
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible(); // 1.8 s later it is still going
  await page.getByRole("button", { name: "Loop beat" }).click();
  await expect.poll(() => videoMs(page)).toBeGreaterThan(900);
});

for (const size of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
  test.describe(`${size.width} x ${size.height}`, () => {
    test.use({ viewport: size });
    test("the Beats section is reachable, the marks are drawn, nothing spills off the page", async ({ page }) => {
      await open(page);
      await cutThree(page);
      await expect(page.getByTestId("tl-beat").first()).toBeVisible();
      await expect(page.getByLabel("Snap to beats")).toBeVisible();
      await page.getByRole("button", { name: "Loop 4 beats" }).scrollIntoViewIfNeeded();
      await expect(page.getByRole("button", { name: "Loop 4 beats" })).toBeInViewport();
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(over).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `test-results/beats/panel-${size.width}.png` });
    });
  });
}
