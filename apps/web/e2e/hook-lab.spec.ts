// Session 24: the Hook lab in a real browser, on an invented picture. The stills must be real pictures from the right
// moment, Preview must play the moved line with its sound at 0:00 and save nothing, and Undo must give the original back.
import { expect, test, type Page } from "@playwright/test";
import { addTranscript, emptyProject, serializeDocument, type Project } from "@reelwright/core";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeVideo } from "./fake-backend";

let video = "";
test.beforeAll(() => { video = makeVideo(); });

// Two sentences: "Welcome back now." from 0, "Put it down." from 1200 ms.
const words = ["Welcome", "back", "now.", "Put", "it", "down."].map((text, i) => ({ id: `A-w${i}`, assetId: "A", kind: "word" as const, start: i * 400, end: i * 400 + 350, text }));
const project = (): Project => ({ ...addTranscript(emptyProject(), "A", words).project, version: 1 });

async function open(page: Page): Promise<Array<{ document: { project: Project } }>> {
  const puts: Array<{ document: { project: Project } }> = [];
  await page.addInitScript(() => {
    const starts: Array<{ when: number; offset: number; now: number; video: number }> = [];
    (window as unknown as { starts: typeof starts }).starts = starts;
    const real = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when?: number, offset?: number) {
      starts.push({ when: when ?? 0, offset: offset ?? 0, now: this.context.currentTime, video: document.querySelector("video")!.currentTime });
      real.call(this, when, offset);
    };
  });
  await fakeBackend(page, video, { waveform: true, tokens: words });
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    if (route.request().method() === "PUT") { puts.push(route.request().postDataJSON()); return route.fulfill({ status: 200, headers: h, body: "{}" }); }
    return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ version: 1, document: serializeDocument(project()) }) });
  });
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "Hook lab" }).click();
  return puts;
}

test("each card has a still of its own opening, measured checks, and safe zones", async ({ page }) => {
  await open(page);
  const lab = page.getByRole("dialog", { name: "Hook lab" });
  const command = lab.getByTestId("hook-card-command");
  await expect(command.getByTestId("hook-still")).toHaveAttribute("data-picture", "true", { timeout: 20_000 });
  const current = lab.getByRole("region", { name: "Current opening" });
  await expect(current.getByTestId("hook-still")).toHaveAttribute("data-picture", "true", { timeout: 20_000 });
  // The current opening's still is from the first half second, the command one from the line that starts at 1200 ms.
  expect(Number(await current.getByTestId("hook-still").getAttribute("data-src-ms"))).toBeLessThan(800);
  expect(Number(await command.getByTestId("hook-still").getAttribute("data-src-ms"))).toBeGreaterThanOrEqual(1200);
  expect(await current.getByTestId("hook-still").locator("img").getAttribute("src")).not.toBe(await command.getByTestId("hook-still").locator("img").getAttribute("src"));
  await expect(command.getByTestId("zone-overlay")).toHaveAttribute("data-zone", "reels");
  // Something is painted on the caption canvas.
  expect(await command.locator("canvas").evaluate((c: HTMLCanvasElement) => c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0))).toBe(true);
  // The motion check was really measured from the picture.
  await expect(command.locator('[data-check="motion"]')).not.toHaveAttribute("data-status", "unknown", { timeout: 20_000 });
  await expect(command.locator('[data-check="sound"]')).toHaveAttribute("data-status", "pass");
  await page.screenshot({ path: "test-results/hook-lab-desktop.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await lab.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("Preview plays the moved line with its hit at 0:00 and saves nothing; Use then Undo gives the original back", async ({ page }) => {
  const puts = await open(page);
  await page.getByRole("button", { name: "Preview Command" }).click();
  await expect(page.getByTestId("opening-preview")).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { starts: unknown[] }).starts.length), { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  const s = await page.evaluate(() => (window as unknown as { starts: Array<{ when: number; offset: number; now: number; video: number }> }).starts[0]!);
  // The video is at the moved line (source 1200 ms on) while the sound starts from (near) its own beginning.
  console.log(`video at ${(s.video * 1000).toFixed(0)} ms of the source; sound from ${(s.offset * 1000).toFixed(0)} ms`);
  // A moved line keeps the usual 40 ms of silence before it, so it opens just ahead of the word.
  expect(s.video).toBeGreaterThanOrEqual(1.15);
  expect(s.video).toBeLessThan(1.6);
  expect(s.offset).toBeLessThan(0.3);
  await page.screenshot({ path: "test-results/hook-lab-preview.png" });
  expect(puts).toHaveLength(0);
  await page.getByTestId("opening-preview").getByRole("button", { name: "Use this opening" }).click();
  await expect.poll(() => puts.length, { timeout: 10_000 }).toBe(1);
  expect(puts[0]!.document.project.sequence.length).toBeGreaterThan(1);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => puts.length, { timeout: 10_000 }).toBe(2);
  expect({ ...puts[1]!.document.project, version: 1 }).toEqual(project());
});
