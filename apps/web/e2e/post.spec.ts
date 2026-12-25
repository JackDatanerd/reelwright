// Session 26: "Export for posting" in a real browser. The "finished export" is an invented picture served as the video;
// the cover must be a real 1080x1920 JPG of the chosen moment, and nothing may be sent anywhere but the fake backend.
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { addTranscript, emptyProject, renderKey, serializeDocument, type Project } from "@reelwright/core";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeVideo } from "./fake-backend";

let video = "";
test.beforeAll(() => { video = makeVideo(); });

const words = ["one", "two", "three", "four", "five", "six"].map((text, i) => ({ id: `A-w${i}`, assetId: "A", kind: "word" as const, start: i * 400, end: i * 400 + 350, text }));
const project = (): Project => ({ ...addTranscript(emptyProject(), "A", words).project, version: 1 });
const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };

async function open(page: Page, o: { videoUrl?: string } = {}) {
  let stored = serializeDocument(project());
  const puts: Project[] = [];
  const done = { id: "e1", status: "done", attempts: 1, error: null, docVersion: 1, durationMs: 2350, videoBytes: 90_000, createdAt: "", finishedAt: "" };
  await fakeBackend(page, video, { tokens: words, exports: [done] });
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    if (route.request().method() === "PUT") { stored = route.request().postDataJSON().document; puts.push(stored.project); return route.fulfill({ status: 200, headers: h, body: "{}" }); }
    return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ version: stored.project.version, document: stored }) });
  });
  await page.route(`${FAKE.api}/api/exports/e1/downloads`, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ videoUrl: o.videoUrl ?? "https://r2.test/x.mp4", srtUrl: "https://r2.test/x.srt", vttUrl: "https://r2.test/x.vtt", loudness: null, renderKey: renderKey(project()) }) });
  });
  await page.route("https://r2.test/x.mp4", async (route) => {
    const buf = readFileSync(video);
    const m = /bytes=(\d+)-(\d*)/.exec(route.request().headers()["range"] ?? "");
    const base = { "content-type": "video/webm", "accept-ranges": "bytes", "access-control-allow-origin": "*" };
    if (!m) return route.fulfill({ status: 200, headers: { ...base, "content-length": String(buf.length) }, body: buf });
    const a = Number(m[1]); const b = m[2] ? Number(m[2]) : buf.length - 1;
    return route.fulfill({ status: 206, headers: { ...base, "content-range": `bytes ${a}-${b}/${buf.length}`, "content-length": String(b - a + 1) }, body: buf.subarray(a, b + 1) });
  });
  await page.goto("/project?id=p1");
  await openScreen(page);
  return puts;
}
async function openScreen(page: Page) {
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Export for posting…" }).click();
}

/** Pause the finished video at `sec` and take that frame as the cover. */
async function choose(page: Page, sec: number) {
  const player = page.getByRole("dialog").getByLabel("Finished video");
  await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(1);
  await player.evaluate((v: HTMLVideoElement, t) => new Promise<void>((r) => { v.addEventListener("seeked", () => r(), { once: true }); v.currentTime = t; }), sec);
  await page.getByRole("button", { name: "Use the frame the video is paused on" }).click();
}
const pixels = (page: Page) => page.getByTestId("cover-canvas").evaluate((c: HTMLCanvasElement) => {
  // A small copy of the picture, and the number of near-white pixels in the band where the title goes.
  const s = document.createElement("canvas"); s.width = 90; s.height = 160;
  const x = s.getContext("2d")!; x.drawImage(c, 0, 0, 90, 160);
  const band = c.getContext("2d")!.getImageData(80, 300, 920, 240).data;
  let white = 0;
  for (let i = 0; i < band.length; i += 4) if (band[i]! > 240 && band[i + 1]! > 240 && band[i + 2]! > 240) white++;
  return { small: s.toDataURL(), white };
});

test("cover, post text, checks: kept with the project and ready to take to the app", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const puts = await open(page);
  const dialog = page.getByRole("dialog", { name: "Export for posting" });
  const canvas = page.getByTestId("cover-canvas");
  await expect(dialog.locator('[data-check="video"]')).toHaveAttribute("data-status", "pass");

  await choose(page, 0.5);
  await expect(canvas).toHaveAttribute("data-frame", /^0\.5/);
  const first = await pixels(page);
  await choose(page, 1.9);
  await expect(canvas).toHaveAttribute("data-frame", /^1\.9/);
  const second = await pixels(page);
  expect(second.small).not.toBe(first.small); // a different moment is a different picture

  await dialog.getByRole("textbox", { name: "Title" }).fill("Five quick dinners");
  await dialog.getByLabel("Write the title on the cover").check();
  await expect.poll(async () => (await pixels(page)).white).toBeGreaterThan(second.white + 2000);

  const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Download cover (JPG)" }).click()]);
  expect(download.suggestedFilename()).toBe("reelwright-cover.jpg");
  const jpg = readFileSync(await download.path());
  expect([jpg[0], jpg[1]]).toEqual([0xff, 0xd8]);
  const size = await page.evaluate(async (b64) => { const i = new Image(); i.src = `data:image/jpeg;base64,${b64}`; await i.decode(); return [i.width, i.height]; }, jpg.toString("base64"));
  expect(size).toEqual([1080, 1920]);

  await dialog.getByLabel("Caption").fill("Dinner in ten minutes");
  await dialog.getByLabel("Hashtags").fill("#food, quick");
  await dialog.getByRole("button", { name: "Copy caption and hashtags" }).click();
  await expect(dialog.getByText("Copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Dinner in ten minutes\n\n#food #quick");
  await page.screenshot({ path: "test-results/post-desktop.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });
  // Editing the post never made the video out of date.
  await expect(dialog.locator('[data-check="video"]')).toHaveAttribute("data-status", "pass");

  // Reels and Shorts: the same video and words, their own checks.
  await dialog.getByRole("button", { name: "Reels", exact: true }).click();
  await expect(dialog.locator('[data-check="zone-reels"]')).toBeVisible();
  await expect(dialog.locator(".post-crop")).toHaveCount(2);
  await dialog.getByRole("button", { name: "Shorts", exact: true }).click();
  await expect(dialog.locator('[data-check="length-shorts"]')).toHaveAttribute("data-status", "pass");
  await expect(dialog.locator(".post-crop")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Copy title" }).click();
  await expect(dialog.getByText("Title copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Five quick dinners");
  await page.screenshot({ path: "test-results/post-shorts.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: "test-results/post-phone.png" });
  await page.setViewportSize({ width: 1280, height: 720 });

  await dialog.getByRole("button", { name: "Back to the editor" }).click();
  await expect.poll(() => puts.at(-1)?.publish).toMatchObject({ title: "Five quick dinners", caption: "Dinner in ten minutes", hashtags: ["food", "quick"], coverTitle: true, cover: { assetId: "A" } });
  await expect(page.getByRole("status").filter({ hasText: "All changes saved" })).toBeVisible();

  await page.reload();
  await openScreen(page);
  await expect(dialog.getByLabel("Caption")).toHaveValue("Dinner in ten minutes");
  await expect(canvas).toHaveAttribute("data-frame", /^1\.9/);
});

test("where the storage does not let the picture be read (a REAL local server), the video still plays and the screen says why there is no cover", async ({ page }) => {
  const buf = readFileSync(video);
  const server = createServer((req, res) => {
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
    const base = { "content-type": "video/webm", "accept-ranges": "bytes" }; // no Access-Control-Allow-Origin
    if (!m) { res.writeHead(200, { ...base, "content-length": buf.length }); res.end(buf); return; }
    const a = Number(m[1]); const b = m[2] ? Number(m[2]) : buf.length - 1;
    res.writeHead(206, { ...base, "content-range": `bytes ${a}-${b}/${buf.length}`, "content-length": b - a + 1 });
    res.end(buf.subarray(a, b + 1));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await open(page, { videoUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.webm` });
    const dialog = page.getByRole("dialog", { name: "Export for posting" });
    await expect(dialog.getByText(/storage CORS setting/)).toBeVisible();
    await expect.poll(() => dialog.getByLabel("Finished video").evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(1);
  } finally { server.closeAllConnections(); server.close(); }
});

test("Send to another app fetches the video and hands the file to the share sheet", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { shared: unknown[] };
    w.shared = [];
    Object.defineProperty(navigator, "canShare", { value: () => true });
    Object.defineProperty(navigator, "share", { value: async (d: { files: File[] }) => { w.shared.push(...d.files.map((f) => [f.name, f.type, f.size])); } });
  });
  await open(page);
  await page.getByRole("button", { name: "Get the video ready to send" }).click();
  await page.getByRole("button", { name: "Send to another app" }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { shared: unknown[] }).shared)).toEqual([["reelwright.mp4", "video/mp4", readFileSync(video).length]]);
});
