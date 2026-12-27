// Section 12 audit, in a real browser: the music preview after a short track has ended, and sound marks under the clips.
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { serializeDocument, type Project } from "@reelwright/core";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeVideo, serveMusic, tokens } from "./fake-backend";

test.use({ viewport: { width: 900, height: 1100 } });

test("music comes back after seeking back past the end of a short track", async ({ page }) => {
  const music = join(tmpdir(), "reelwright-short.wav");
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=1", "-ac", "1", music], { stdio: "pipe" });
  await fakeBackend(page, makeVideo(), { musicFile: music });
  await serveMusic(page, music);
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await page.getByLabel("Track").selectOption("M");
  const audio = () => page.locator("audio").first().evaluate((a: HTMLAudioElement) => ({ ready: a.readyState, paused: a.paused }));
  await expect.poll(async () => (await audio()).ready, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  // Past the end of the one-second track, where it is quiet.
  const videoAt = () => page.locator("video").first().evaluate((v: HTMLVideoElement) => v.currentTime);
  await expect.poll(videoAt, { timeout: 10_000, intervals: [50] }).toBeGreaterThan(1.2);
  await expect.poll(async () => (await audio()).paused, { timeout: 2000, intervals: [50] }).toBe(true);
  await page.getByRole("button", { name: "one", exact: true }).click();
  await expect.poll(async () => (await audio()).paused, { timeout: 2000, intervals: [50] }).toBe(false);
});

test("sound marks sit on their clip boundaries when short clips are widened", async ({ page }) => {
  const line = (id: string, from: number, to: number) => ({ id, assetId: "A", firstTokenId: `A-w${from}`, lastTokenId: `A-w${to}`, removed: [] });
  // Six one-word clips in reverse order (every boundary is a cut), then one long one.
  const sequence = [...[5, 4, 3, 2, 1, 0].map((i) => line(`s${i}`, i, i)), line("long", 0, 5)];
  const sfx = [5, 0].map((i, n) => ({ id: `fx-${n + 1}`, builtin: "hit" as const, hitMs: 0, gainDb: -6, anchor: { on: "cut" as const, clipId: `s${i}`, wordId: `A-w${i}` } }));
  const p: Project = { tokens: tokens as Project["tokens"], sequence, music: null, captionStyle: {}, version: 1, sfx };
  await fakeBackend(page, makeVideo());
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };
    if (route.request().method() !== "GET") return route.fulfill({ status: route.request().method() === "PUT" ? 200 : 204, headers: h, body: "{}" });
    return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ version: 1, document: serializeDocument(p) }) });
  });
  await page.goto("/project?id=p1");
  await page.getByTestId("sfx-lane").waitFor();
  const left = (selector: string) => page.locator(selector).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left));
  await expect.poll(async () => {
    const marks = await left(".tl-sfx-mark"), clips = await left(".tl-clip");
    return Math.max(Math.abs(marks[0]! - clips[1]!), Math.abs(marks[1]! - clips[6]!));
  }).toBeLessThanOrEqual(3);
});
