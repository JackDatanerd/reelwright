// Session 6 "Done when" in a real browser, against a fake backend (no Supabase, no R2, no ElevenLabs).
// First run in a real browser: Session 12b (headless Chromium 1243 in the chat sandbox; see PROGRESS.md).
import { expect, test, type Page } from "@playwright/test";
import { fakeBackend as fakeBackendFor, makeVideo } from "./fake-backend";

let videoFile = "";
test.beforeAll(() => { videoFile = makeVideo(); });
const fakeBackend = (page: Page) => fakeBackendFor(page, videoFile);

const shown = (page: Page) => page.locator("canvas[data-caption]").getAttribute("data-caption");
const at = (page: Page, ms: number) => page.evaluate((t) => { (document.querySelector("video") as HTMLVideoElement).currentTime = t / 1000; }, ms);

test("a caption split starts on the word you chose, in a real browser", async ({ page }) => {
  await fakeBackend(page);
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await expect(page.locator("canvas")).toHaveAttribute("data-caption", "one two three four five six");

  await page.getByRole("button", { name: "four", exact: true }).click();
  await expect(page.getByRole("button", { name: "four", exact: true })).toHaveClass(/active/);
  const t = await page.evaluate(() => (document.querySelector("video") as HTMLVideoElement).currentTime * 1000);
  expect(Math.abs(t - 1200)).toBeLessThan(45); // "four" is word 3 of 400 ms each

  await page.keyboard.press("Enter");
  await expect(page.locator("[data-caption-start='user_break']")).toHaveCount(1);
  await expect.poll(() => shown(page)).toBe("four five six");

  await at(page, 1160); // a frame before the word
  await expect.poll(() => shown(page)).toBe("one two three");
  await at(page, 1200);
  await expect.poll(() => shown(page)).toBe("four five six");

  await page.getByRole("button", { name: "four", exact: true }).click();
  await page.keyboard.press("Backspace");
  await expect.poll(() => shown(page)).toBe("one two three four five six");
});

// Session 7 "Done when" in a real browser: switching templates keeps the break and the words, the font file is served
// and loaded, and real pixels are painted. NOT RUN in the chat sandbox; treat the first run as a test of this test too.
test("switching templates keeps the break you set, loads the font and paints captions, in a real browser", async ({ page }) => {
  await fakeBackend(page);
  await page.goto("/project?id=p1");
  const four = page.getByRole("button", { name: "four", exact: true });
  await four.waitFor();
  await four.click();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-caption-start='user_break']")).toHaveCount(1);

  await page.getByLabel("Template").selectOption("first-pop");
  await expect(page.locator("canvas")).toHaveAttribute("data-template", "first-pop");
  await expect(page.locator("[data-caption-start='user_break']")).toHaveCount(1);
  // The browser really fetched and loaded the Montserrat file (document.fonts.check is true for fonts it has never heard of).
  await expect.poll(() => page.evaluate(() => [...document.fonts].some((f) => f.family.includes("Montserrat") && f.status === "loaded"))).toBe(true);

  // 200 ms into the caption the pop-in (140 ms) is over: the canvas has real pixels, and the words are the same.
  await at(page, 1400);
  await expect.poll(() => shown(page)).toBe("four five six");
  await expect.poll(() => page.evaluate(() => {
    const c = document.querySelector("canvas")!;
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++;
    return n;
  })).toBeGreaterThan(1000);

  await page.getByLabel("Template").selectOption("boxed-word");
  await page.getByLabel("Template").selectOption("subtitle");
  await expect(page.locator("canvas")).toHaveAttribute("data-template", "subtitle");
  await expect(page.locator("[data-caption-start='user_break']")).toHaveCount(1);
  await at(page, 1400);
  await expect.poll(() => shown(page)).toBe("four five six");
  await at(page, 1160);
  await expect.poll(() => shown(page)).toBe("one two three");
});
