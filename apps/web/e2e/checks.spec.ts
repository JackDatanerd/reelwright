// Session 16 in a real browser, on REAL video made to fail each check: the pictures are read through a real video
// element and canvas, the sound shape comes from the real audio of the file, the scopes from the real frame.
// Against the fake backend; no real service is reached.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { fakeBackend, makeVideo, type FakeOptions } from "./fake-backend";

const videos: Record<string, string> = {};
test.beforeAll(() => {
  videos.moving = makeVideo();
  videos.still = makeVideo({ still: true });
  videos.lateSound = makeVideo({ silentSec: 1.8 });
});
test.use({ viewport: { width: 1440, height: 900 } });

const track = (faceAtMs: number) => ({ v: 1, width: 360, height: 640, durationMs: 2400, sampleMs: 200, detector: "test", frames: Array.from({ length: 12 }, (_, i) => ({ t: i * 200, faces: i * 200 >= faceAtMs ? [{ x: 100, y: 150, w: 120, h: 160, s: 0.9 }] : [] })) });

const open = async (page: Page, video: string, o: FakeOptions = {}) => {
  await fakeBackend(page, video, { waveform: true, faces: track(0), ...o });
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await expect(page.getByTestId("checks")).toHaveAttribute("data-measured", "true", { timeout: 20_000 });
};
const status = (page: Page, id: string) => page.locator(`[data-testid='hook-checks'] [data-check='${id}']`).getAttribute("data-status");
const all = async (page: Page) => Object.fromEntries(await Promise.all(["motion", "caption", "face", "voice", "sound", "loop"].map(async (id) => [id, await status(page, id)])));

test("a moving video with sound and a face from the start: five pass, and the loop jumps", async ({ page }) => {
  await open(page, videos.moving!);
  expect(await all(page)).toEqual({ motion: "pass", caption: "pass", face: "pass", voice: "pass", sound: "pass", loop: "fail" });
  await expect(page.getByTestId("hook-summary")).toContainText("5 of 6 pass, 1 to fix");
  await page.getByTestId("checks").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/zones/checks.png" });
});

test("a frozen picture fails MOTION and loops cleanly (read from real frames)", async ({ page }) => {
  await open(page, videos.still!);
  const s = await all(page);
  expect(s.motion).toBe("fail");
  expect(s.loop).toBe("pass");
  await expect(page.locator("[data-check='motion']")).toContainText("almost still");
});

test("sound that starts at 1.8 s fails the SOUND check, read from the real audio's peaks", async ({ page }) => {
  await open(page, videos.lateSound!);
  expect(await status(page, "sound")).toBe("fail");
  const text = (await page.locator("[data-check='sound']").innerText()).replace(/\s+/g, " ");
  expect(text).toMatch(/At 1\.[6-9]\d s/); // the tone starts at 1.8 s; peaks are 20 ms apart
});

test("a face that only appears at 2 s fails FACE; faces not found yet says so and what to do", async ({ page }) => {
  await open(page, videos.moving!, { faces: track(2000) });
  expect(await status(page, "face")).toBe("fail");
  const p2 = await page.context().newPage();
  await open(p2, videos.moving!, { faces: undefined });
  expect(await status(p2, "face")).toBe("unknown");
  await expect(p2.locator("[data-check='face']")).toContainText("Auto-reframe");
  await p2.close();
});

test("with no export yet loudness says 'not measured'; after one it shows the exporter's numbers, and Fix when quiet", async ({ page }) => {
  await open(page, videos.moving!);
  await expect(page.getByTestId("sound-check")).toContainText("Not measured");
  const p2 = await page.context().newPage();
  const exp = [{ id: "e1", status: "done", attempts: 1, error: null, docVersion: 1000, durationMs: 2400, videoBytes: 1000, createdAt: "2026-12-21T10:00:00Z", finishedAt: "2026-12-21T10:01:00Z" }];
  await open(p2, videos.moving!, { exports: exp, loudness: { v: 1, silent: false, integratedLufs: -14.2, truePeakDb: -1.7, lra: 5, targetLufs: -14, targetPeakDb: -1.5 } });
  await expect(p2.getByTestId("sound-check")).toContainText("-14.2 LUFS");
  await expect(p2.getByTestId("sound-check")).toContainText("Pass");
  await p2.close();
  const p3 = await page.context().newPage();
  await open(p3, videos.moving!, { exports: exp, loudness: { v: 1, silent: false, integratedLufs: -22, truePeakDb: -9, lra: 5, targetLufs: -14, targetPeakDb: -1.5 } });
  await expect(p3.getByTestId("sound-check")).toContainText("8.0 LU quieter");
  await expect(p3.getByTestId("sound-check")).toContainText("Fix");
  await p3.close();
});

test("scopes read a real frame: a flat grey picture has nothing crushed or clipped, the colour bars have both", async ({ page }) => {
  await open(page, videos.still!);
  await page.getByRole("button", { name: /Read the picture at the playhead/ }).click();
  await expect(page.getByTestId("scopes")).toHaveAttribute("data-state", "ok");
  await expect(page.getByTestId("scope-clip")).toContainText("0.0% of the picture is crushed to black, 0.0% is clipped to white");
  const painted = (id: string) => page.evaluate((tid) => { const c = document.querySelector<HTMLCanvasElement>(`[data-testid='${tid}']`)!; const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++; return n; }, id);
  expect(await painted("scope-histogram")).toBeGreaterThan(50);
  expect(await painted("scope-waveform")).toBeGreaterThan(50);

  const p2 = await page.context().newPage();
  await open(p2, videos.moving!);
  await p2.getByRole("button", { name: /Read the picture at the playhead/ }).click();
  await expect(p2.getByTestId("scopes")).toHaveAttribute("data-state", "ok");
  const t = await p2.getByTestId("scope-clip").innerText();
  const [b, w] = [...t.matchAll(/(\d+(?:\.\d)?)%/g)].map((m) => Number(m[1]));
  expect(b! + w!).toBeGreaterThan(1); // the test pattern has pure black and white areas
  await p2.close();
});

test("when the storage server sends no CORS header (a REAL local server, so the browser's own rules apply) the page says so and playback still works", async ({ page }) => {
  const buf = readFileSync(videos.moving!);
  const server = createServer((req, res) => {
    // Plays fine in a <video>, but the browser refuses to let a page read its pixels: no Access-Control-Allow-Origin.
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
    const base = { "content-type": "video/webm", "accept-ranges": "bytes" };
    if (!m) { res.writeHead(200, { ...base, "content-length": buf.length }); res.end(buf); return; }
    const a = Number(m[1]); const b = m[2] ? Number(m[2]) : buf.length - 1;
    res.writeHead(206, { ...base, "content-range": `bytes ${a}-${b}/${buf.length}`, "content-length": b - a + 1 });
    res.end(buf.subarray(a, b + 1));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  try {
    await fakeBackend(page, videos.moving!, { waveform: true, faces: track(0), videoUrl: `http://127.0.0.1:${port}/a.webm` });
    await page.goto("/project?id=p1");
    await page.getByRole("button", { name: "four", exact: true }).waitFor();
    await expect(page.getByTestId("checks")).toHaveAttribute("data-measured", "true", { timeout: 25_000 });
    expect(await status(page, "motion")).toBe("unknown");
    expect(await status(page, "loop")).toBe("unknown");
    await expect(page.locator("[data-check='motion']")).toContainText("CORS");
    expect(await status(page, "sound")).toBe("pass"); // the sound shape does not need the picture
    await page.getByRole("button", { name: "Play", exact: true }).click(); // playback is untouched
    await expect.poll(async () => page.locator("video").first().evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 10_000 }).toBeGreaterThan(0.1);
    await page.getByRole("button", { name: /Read the picture at the playhead/ }).click();
    await expect(page.getByTestId("scopes")).toHaveAttribute("data-state", "unavailable");
  } finally { server.close(); }
});
