// Caption timing on the timeline, a saved style, and an uploaded font, in a real browser.
import { readFileSync, existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { addTranscript, emptyProject, serializeDocument, type Project } from "@reelwright/core";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeVideo } from "./fake-backend";

let video = "";
test.beforeAll(() => { video = makeVideo(); });

const words = ["one", "two.", "three", "four.", "five", "six."].map((text, i) => ({ id: `A-w${i}`, assetId: "A", kind: "word" as const, start: i * 900, end: i * 900 + 600, text }));
const project = (): Project => ({ ...addTranscript(emptyProject(), "A", words).project, version: 1 });
const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };
const ID = "11111111-1111-4111-8111-111111111111";
const TTF = "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf";

async function open(page: Page) {
  const puts: Array<{ document: { project: Project } }> = [];
  const presets: Array<{ id: string; name: string; style: unknown }> = [];
  const fonts: Array<{ id: string; name: string; bytes: number }> = [];
  await fakeBackend(page, video, { tokens: words });
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (req.method() === "PUT") { puts.push(req.postDataJSON()); return route.fulfill({ status: 200, headers, body: "{}" }); }
    return route.fulfill({ status: 200, headers, body: JSON.stringify({ version: 1, document: serializeDocument(project()) }) });
  });
  await page.route(`${FAKE.api}/api/presets`, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (req.method() === "PUT") { const b = req.postDataJSON(); presets.push({ id: "p1", ...b }); return route.fulfill({ status: 200, headers, body: JSON.stringify({ preset: presets[0] }) }); }
    return route.fulfill({ status: 200, headers, body: JSON.stringify({ presets }) });
  });
  await page.route(`${FAKE.api}/api/fonts**`, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (req.method() === "POST") { fonts.push({ id: ID, name: "Brand Serif", bytes: 1 }); return route.fulfill({ status: 201, headers, body: JSON.stringify({ font: fonts[0] }) }); }
    if (req.url().endsWith("/file")) return route.fulfill({ status: 200, headers: { ...headers, "content-type": "font/ttf" }, body: readFileSync(TTF) });
    return route.fulfill({ status: 200, headers, body: JSON.stringify({ fonts }) });
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/project?id=p1");
  await expect(page.getByRole("button", { name: "three", exact: true })).toBeVisible();
  return { puts, errors };
}

test("drag a caption's end on the timeline", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { puts, errors } = await open(page);
  const bar = page.getByTestId("caption-lane").getByRole("button").first();
  const handle = page.getByTestId("caption-lane").locator('.tl-edge[data-edge="end"]').first();
  await handle.scrollIntoViewIfNeeded();
  const before = (await bar.boundingBox())!;
  const h = (await handle.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x - 60, h.y + h.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await bar.boundingBox())!.width).toBeLessThan(before.width - 20);
  await expect.poll(() => puts.at(-1)?.document.project.tokens.some((t) => (t.outShift ?? 0) < 0)).toBe(true);
  expect(errors).toEqual([]);
});

for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`save a style and add a font at ${size.width} wide`, async ({ page }) => {
    test.skip(!existsSync(TTF), "no system font to upload");
    await page.setViewportSize(size);
    const { puts, errors } = await open(page);
    if (size.width < 500) await page.getByRole("navigation").getByRole("button", { name: "Captions" }).click();
    const styles = page.getByTestId("saved-styles");
    await styles.getByLabel("Name for this style").fill("Reels");
    await styles.getByRole("button", { name: "Save style" }).click();
    await expect(styles.getByRole("button", { name: "Use Reels" })).toBeVisible();
    const mine = page.getByTestId("my-fonts");
    await mine.locator('input[type="file"]').setInputFiles(TTF);
    await expect.poll(() => puts.at(-1)?.document.project.captionStyle).toMatchObject({ custom: { font: `u:${ID}` } });
    await expect.poll(() => page.evaluate((f) => [...document.fonts].some((x) => x.family.includes(f) && x.status === "loaded"), ID)).toBe(true);
    await mine.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/fonts-${size.width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });
}
