// Session 25: the command bar in a real browser: Ctrl+K, a (fake) microphone, review, apply, undo. The plan and the
// transcription are served by the fake backend; no model and no transcriber is called.
import { expect, test } from "@playwright/test";
import { serializeDocument, addTranscript, emptyProject, type Project } from "@reelwright/core";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeVideo } from "./fake-backend";

let video = "";
test.beforeAll(() => { video = makeVideo(); });
test.use({
  permissions: ["microphone"],
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"], ...(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {}) },
});

const words = ["Um,", "welcome", "back", "now.", "Put", "it"].map((text, i) => ({ id: `A-w${i}`, assetId: "A", kind: "word" as const, start: i * 400, end: i * 400 + 350, text }));
const project = (): Project => ({ ...addTranscript(emptyProject(), "A", words).project, version: 1 });
const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };

test("speak, review, apply and undo", async ({ page }) => {
  const puts: Array<{ document: { project: Project } }> = [];
  const heard: Array<{ type: string; bytes: number }> = [];
  await fakeBackend(page, video, { waveform: true, tokens: words });
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (req.method() === "PUT") { puts.push(req.postDataJSON()); return route.fulfill({ status: 200, headers, body: "{}" }); }
    return route.fulfill({ status: 200, headers, body: JSON.stringify({ version: 1, document: serializeDocument(project()) }) });
  });
  await page.route(`${FAKE.api}/api/projects/p1/command**`, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (req.url().endsWith("/voice")) {
      heard.push({ type: req.headers()["content-type"] ?? "", bytes: req.postDataBuffer()?.length ?? 0 });
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ text: "cut the fillers" }) });
    }
    return route.fulfill({ status: 200, headers, body: JSON.stringify({ operations: [{ op: "remove_fillers" }], version: 1 }) });
  });
  await page.goto("/project?id=p1");
  await expect(page.getByRole("button", { name: "welcome", exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Command bar" });
  await expect(dialog.getByLabel("What should change?")).toBeFocused();
  await dialog.getByRole("button", { name: "Speak" }).click();
  await page.waitForTimeout(1200);
  await dialog.getByRole("button", { name: "Stop" }).click();
  await expect(dialog.getByLabel("What should change?")).toHaveValue("cut the fillers");
  expect(heard[0]!.type).toMatch(/^audio\/(webm|mp4|ogg)/);
  expect(heard[0]!.bytes).toBeGreaterThan(500);
  expect(heard[0]!.bytes).toBeLessThan(400_000);
  await dialog.getByRole("button", { name: "Send" }).click();
  await expect(dialog.getByText("Cut fillers (um, uh, er) in every line")).toBeVisible();
  await page.screenshot({ path: "test-results/command-bar.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(puts).toHaveLength(0);
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect.poll(() => puts.at(-1)?.document.project.sequence[0]!.removed.length).toBe(1);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => puts.at(-1)?.document.project.sequence[0]!.removed.length).toBe(0);
});

test("a microphone granted after the bar was closed records nothing", async ({ page }) => {
  let voice = 0;
  await page.addInitScript(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const w = window as unknown as { grant: () => void; tracks: MediaStreamTrack[] };
    w.tracks = [];
    navigator.mediaDevices.getUserMedia = (c) => new Promise((resolve) => { w.grant = () => void real(c).then((s) => { w.tracks.push(...s.getTracks()); resolve(s); }); });
  });
  await fakeBackend(page, video, { waveform: true, tokens: words });
  await page.route(`${FAKE.api}/api/projects/p1/command/voice`, (route) => { voice++; return route.fulfill({ status: 200, headers, body: JSON.stringify({ text: "x" }) }); });
  await page.goto("/project?id=p1");
  await expect(page.getByRole("button", { name: "welcome", exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog", { name: "Command bar" }).getByRole("button", { name: "Speak" }).click();
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window as unknown as { grant: () => void }).grant());
  await expect.poll(() => page.evaluate(() => (window as unknown as { tracks: MediaStreamTrack[] }).tracks.map((t) => t.readyState))).toEqual(["ended"]);
  await page.waitForTimeout(16_000); // past the longest recording
  expect(voice).toBe(0);
});
