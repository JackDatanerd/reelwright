// Session 28 in a real browser at phone sizes with touch: open, cut, caption, trim and export, all by tapping.
// Chromium's phone emulation against the fake backend. It is NOT a real phone, and not Safari.
// Screenshots go to test-results/phone/.
import { expect, test, type Page } from "@playwright/test";
import { fakeBackend, makeVideo, type FakeOptions } from "./fake-backend";

let videoFile = "";
test.beforeAll(() => { videoFile = makeVideo(); });

const SIZES = [{ width: 390, height: 844 }, { width: 360, height: 640 }];
const ALL = "one two three four five six";

const open = async (page: Page, opts: FakeOptions = {}) => {
  await fakeBackend(page, videoFile, opts);
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await expect(page.locator("canvas")).toHaveAttribute("data-caption", ALL);
};
const rect = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;
const word = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const bar = (page: Page) => page.getByRole("toolbar", { name: "Actions for the picked words" });
const tab = (page: Page, name: string) => page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name, exact: true }).tap();
const caption = (page: Page) => page.getByTestId("captions");

/** Visible controls that a finger would miss. Words of the script are text, checked at their own, lower, height. */
const smallTargets = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".topbar button, .rail button, .rail select, .transport button, .phone-tabs button, .wordbar button, .line-actions button, .phone-command")]
  .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && e.checkVisibility() && (r.height < 36 || r.width < 30); }).map((e) => e.textContent));

for (const size of SIZES) {
  test.describe(`phone ${size.width} x ${size.height}`, () => {
    test.use({ viewport: size, hasTouch: true, isMobile: true });

    test("open: one screen, the preview whole, the script and the tabs on it", async ({ page }) => {
      await open(page);
      const over = await page.evaluate(() => ({ x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight }));
      expect(over.x).toBeLessThanOrEqual(0); expect(over.y).toBeLessThanOrEqual(1);
      const s = await rect(page, ".stage"), top = await rect(page, ".topbar"), tl = await rect(page, ".bottom"), script = await rect(page, ".panel.left"), tabs = await rect(page, ".phone-tabs");
      expect(s.height).toBeGreaterThanOrEqual(size.height >= 800 ? 280 : 130);
      expect(Math.abs(s.width / s.height - 9 / 16)).toBeLessThan(0.01);
      expect(s.x).toBeGreaterThanOrEqual(0); expect(s.x + s.width).toBeLessThanOrEqual(size.width);
      expect(s.y).toBeGreaterThanOrEqual(top.y + top.height - 1);
      expect(tl.y).toBeGreaterThanOrEqual(s.y + s.height - 1);
      expect(script.y).toBeGreaterThanOrEqual(tl.y + tl.height - 1);
      expect(script.height).toBeGreaterThanOrEqual(120);
      expect(tabs.y + tabs.height).toBeLessThanOrEqual(size.height + 1);
      for (const name of ["Undo", "Export", "More", "Play"]) await expect(page.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("button", { name: /^Checks \d\/\d$/ })).toBeInViewport({ ratio: 1 });
      expect(await smallTargets(page)).toEqual([]);
      await page.screenshot({ path: `test-results/phone/open-${size.width}x${size.height}.png` });
      // The first words of the script are on screen without scrolling.
      for (const name of ["one", "six"]) await expect(word(page, name)).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: `test-results/phone/open-${size.width}x${size.height}.png` });
    });

    test("play: the video runs from the button", async ({ page }) => {
      await open(page);
      await word(page, "one").waitFor();
      await page.getByRole("button", { name: "Play", exact: true }).tap();
      await expect.poll(() => page.evaluate(() => (document.querySelector("video") as HTMLVideoElement).currentTime)).toBeGreaterThan(0.5);
    });

    test("cut: tap a word, Cut; tap it again to bring it back; several words with Select more", async ({ page }) => {
      await open(page);
      await word(page, "three").tap();
      await expect(bar(page)).toBeInViewport();
      expect(await smallTargets(page)).toEqual([]);
      // The actions never cover the script.
      const panel = await rect(page, ".panel.left");
      expect((await rect(page, ".wordbar")).y).toBeGreaterThanOrEqual(panel.y + panel.height - 1);
      await page.screenshot({ path: `test-results/phone/word-${size.width}x${size.height}.png` });
      await bar(page).getByRole("button", { name: "Cut", exact: true }).tap();
      await expect(page.locator('[data-cut="true"]')).toHaveText(["three"]);
      await page.locator('[data-cut="true"]').tap();
      await expect(page.locator('[data-cut="true"]')).toHaveCount(0);

      await word(page, "two").tap();
      await bar(page).getByRole("button", { name: "Select more" }).tap();
      await word(page, "four").tap();
      await bar(page).getByRole("button", { name: "Cut words" }).tap();
      await expect(page.locator('[data-cut="true"]')).toHaveText(["two", "three", "four"]);
      await page.getByRole("button", { name: "Undo", exact: true }).tap();
      await expect(page.locator('[data-cut="true"]')).toHaveCount(0);
    });

    test("caption: start one on the tapped word, join it back, fix a spelling, change the template", async ({ page }) => {
      await open(page);
      await word(page, "four").tap();
      await bar(page).getByRole("button", { name: "Start caption" }).tap();
      await expect(page.locator('[data-caption-start="user_break"]')).toHaveCount(1);
      await expect(caption(page)).toHaveAttribute("data-caption", "four five six");
      await bar(page).getByRole("button", { name: "Join captions" }).tap();
      await expect(caption(page)).toHaveAttribute("data-caption", ALL);

      await bar(page).getByRole("button", { name: "Fix spelling" }).tap();
      const input = page.getByLabel("Edit word");
      await expect(input).toBeFocused();
      await input.fill("fore");
      await input.press("Enter");
      await expect(word(page, "fore")).toBeVisible();

      await tab(page, "Captions");
      await page.getByLabel("Template").selectOption({ label: "Boxed Word" });
      await expect(page.getByLabel("Template")).toBeInViewport();
      await expect(page.getByRole("button", { name: "Down", exact: true })).toBeAttached();
      await expect(page.getByText("Save as my brand")).toBeAttached();
      await page.screenshot({ path: `test-results/phone/captions-${size.width}x${size.height}.png` });
    });

    test("trim: the line's buttons move an edge by one word; a finger drag on the handle does too", async ({ page }) => {
      await open(page);
      await page.getByRole("button", { name: "Trim", exact: true }).tap();
      await page.getByRole("button", { name: "Make the end shorter" }).tap();
      await expect(word(page, "six")).toHaveCount(0);
      await page.getByRole("button", { name: "Make the start shorter" }).tap();
      await expect(word(page, "one")).toHaveCount(0);
      await page.screenshot({ path: `test-results/phone/trim-${size.width}x${size.height}.png` });
      await page.getByRole("button", { name: "Make the start longer" }).tap();
      await page.getByRole("button", { name: "Make the end longer" }).tap();
      await expect(word(page, "one")).toBeVisible();
      await expect(word(page, "six")).toBeVisible();

      // The handle of the selected clip, dragged left with a real touch.
      const handle = page.getByRole("button", { name: /^Trim the end of clip 1/ });
      await handle.scrollIntoViewIfNeeded();
      const h = (await handle.boundingBox())!, clip = await rect(page, ".tl-clip");
      expect(h.width).toBeGreaterThanOrEqual(20);
      const cdp = await page.context().newCDPSession(page);
      const at = (x: number) => [{ x, y: h.y + h.height / 2 }];
      const from = h.x + h.width / 2, to = from - clip.width * 0.34;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(from) });
      for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(from + ((to - from) * i) / 8) });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(word(page, "six")).toHaveCount(0);
      await expect(word(page, "one")).toBeVisible();
    });

    test("export: the panel fits, the video is asked for and the downloads show", async ({ page }) => {
      const done = { id: "e1", status: "done", error: null, docVersion: 0, durationMs: 2400, videoBytes: 1000, ratio: "9:16", opening: null, progress: 100, createdAt: "2026-12-26T00:00:00Z" };
      await open(page);
      // The list is empty until Export video is pressed.
      const posts: unknown[] = [];
      await page.route("**/api/projects/p1/exports", async (route) => {
        const req = route.request();
        if (req.method() === "OPTIONS") return route.fallback();
        if (req.method() === "POST") posts.push(req.postDataJSON());
        await route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(req.method() === "POST" ? {} : { exports: posts.length ? [done] : [] }) });
      });
      await page.getByRole("button", { name: "Export", exact: true }).tap();
      const go = page.getByRole("button", { name: "Export video" });
      await expect(go).toBeEnabled();
      await go.tap();
      await expect(page.getByRole("link", { name: "Download video (MP4)" })).toBeInViewport();
      expect(posts).toHaveLength(1);
      const pop = await rect(page, "#export-pop");
      expect(pop.x).toBeGreaterThanOrEqual(0); expect(pop.x + pop.width).toBeLessThanOrEqual(size.width); expect(pop.y + pop.height).toBeLessThanOrEqual(size.height);
      await page.screenshot({ path: `test-results/phone/export-${size.width}x${size.height}.png` });
      await page.getByRole("button", { name: "Export for posting…" }).tap();
      await expect(page.getByRole("button", { name: "TikTok", exact: true })).toBeVisible();
      await page.screenshot({ path: `test-results/phone/post-${size.width}x${size.height}.png` });
    });

    test("the other sections: media, sound, effects, checks, menu, command, full preview", async ({ page }) => {
      await open(page);
      await tab(page, "Media");
      await expect(page.getByLabel("Choose a clip")).toBeInViewport();
      await tab(page, "Sound");
      await expect(page.getByLabel("Sound", { exact: true })).toBeVisible();
      await expect(page.locator('section[aria-label="Framing"]')).toBeHidden();
      await tab(page, "Effects");
      await expect(page.locator('section[aria-label="Framing"]')).toBeVisible();
      await expect(page.locator('section[aria-label="Caption style"]')).toBeHidden();
      await page.screenshot({ path: `test-results/phone/effects-${size.width}x${size.height}.png` });
      await tab(page, "Script");
      await page.getByRole("button", { name: "Retime", exact: true }).tap();
      await expect(page.getByLabel("Clip speed")).toBeInViewport();
      await page.getByRole("button", { name: /^Checks/ }).tap();
      await expect(page.getByTestId("checks")).toBeVisible();
      await expect(page.locator('section[aria-label="Framing"]')).toBeHidden();
      await page.screenshot({ path: `test-results/phone/checks-${size.width}x${size.height}.png` });

      await page.getByRole("button", { name: "More" }).tap();
      await expect(page.getByRole("button", { name: "Hook lab" })).toBeInViewport();
      await expect(page.getByLabel("Theme")).toBeInViewport();
      await page.screenshot({ path: `test-results/phone/menu-${size.width}x${size.height}.png` });
      await page.getByRole("button", { name: "Hook lab" }).tap();
      await expect(page.getByRole("dialog", { name: "Hook lab" })).toBeVisible();
      await page.screenshot({ path: `test-results/phone/hooklab-${size.width}x${size.height}.png` });
      await page.reload();
      await word(page, "four").waitFor();
      await page.getByRole("button", { name: /^Ask the editor/ }).tap();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.screenshot({ path: `test-results/phone/command-${size.width}x${size.height}.png` });
      await page.reload();
      await word(page, "four").waitFor();
      await page.getByLabel("Safe zones").selectOption("tiktok");
      await expect(page.locator(".zone-overlay")).toBeVisible();
      await page.getByRole("button", { name: "Preview", exact: true }).tap();
      const full = await rect(page, ".stage");
      expect(full.height).toBeGreaterThan(size.height * 0.65);
      await page.screenshot({ path: `test-results/phone/preview-${size.width}x${size.height}.png` });
      await page.getByRole("button", { name: "Close", exact: true }).tap();
      expect((await rect(page, ".stage")).height).toBeLessThan(full.height);
    });
  });
}

test.describe("phone: the same-framing rule", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  // Words 1.4 s apart: one 7.4 s clip, so the rule (over 5 s on one framing) applies.
  const long = ["one", "two", "three", "four", "five", "six"].map((text, i) => ({ id: `A-w${i}`, assetId: "A", kind: "word", start: i * 1400, end: i * 1400 + 350, text }));

  test("the warning offers a punch-in, which splits the clip; Dismiss hides it", async ({ page }) => {
    await fakeBackend(page, videoFile, { tokens: long });
    await page.goto("/project?id=p1");
    const advice = page.getByRole("group", { name: "Pacing" });
    await expect(advice).toContainText("Same framing for 7.3 s");
    await expect(advice).toContainText("(a rule)");
    await page.screenshot({ path: "test-results/phone/advice.png" });
    await advice.getByRole("button", { name: "Add punch-in" }).tap();
    await expect(page.locator(".tl-clip")).toHaveCount(2);
    await page.getByRole("button", { name: "Undo", exact: true }).tap();
    await expect(page.locator(".tl-clip")).toHaveCount(1);
    await advice.getByRole("button", { name: "Dismiss" }).tap();
    await expect(advice).toHaveCount(0);
  });
});

test.describe("between phone and desktop", () => {
  test.use({ viewport: { width: 900, height: 800 } });
  test("the stacked layout shows the preview (it had no size before Session 28)", async ({ page }) => {
    await open(page);
    const s = await rect(page, ".stage");
    expect(s.height).toBeGreaterThan(300);
  });
});
