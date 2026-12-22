// Session 15 in a real browser: the "Make a draft" button on the real project page, against the fake backend. The fake clip is
// already transcribed, so no transcription is started (that is the "never pay twice" rule, checked here as a request count);
// the face job is answered with a track whose face moves left to right. It checks the wiring page -> editor -> card -> Undo.
// It cannot say how the draft looks or sounds on real footage, or that the transcription and face services work (see PROGRESS.md).
import { expect, test } from "@playwright/test";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeVideo } from "./fake-backend";

let videoFile = "";
test.beforeAll(() => { videoFile = makeVideo(); });

const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };

test("Make a draft: transcript exists so nothing is transcribed, faces are found, the card appears, one Undo draft goes back", async ({ page }) => {
  await fakeBackend(page, videoFile);
  let transcribes = 0, faceStarts = 0;
  const puts: Array<{ document: { project: { sequence: Array<{ reframe?: { keys: unknown[] } }> } } }> = [];
  const track = { v: 1, width: 640, height: 360, durationMs: 2400, sampleMs: 200, detector: "test", frames: Array.from({ length: 12 }, (_, i) => ({ t: i * 200, faces: [{ x: i < 6 ? 150 : 750, y: 200, w: 90, h: 160, s: 0.9 }] })) };
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    if (req.method() === "PUT") { puts.push(JSON.parse(req.postData() ?? "{}")); return route.fulfill({ status: 200, headers: h, body: "{}" }); }
    return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ version: null, document: null }) });
  });
  await page.route(`${FAKE.api}/api/assets/A/transcribe`, async (route) => { if (route.request().method() === "POST") transcribes++; return route.fulfill({ status: 409, headers: h, body: JSON.stringify({ error: "already_transcribed" }) }); });
  await page.route(`${FAKE.api}/api/assets/A/faces`, async (route) => {
    const m = route.request().method();
    if (m === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    if (m === "POST") { faceStarts++; return route.fulfill({ status: 202, headers: h, body: JSON.stringify({ status: "queued", jobId: "j1" }) }); }
    return faceStarts ? route.fulfill({ status: 200, headers: h, body: JSON.stringify(track) }) : route.fulfill({ status: 404, headers: h, body: JSON.stringify({ error: "not_found" }) });
  });
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await page.getByRole("tab", { name: "Media" }).click();
  await page.getByRole("button", { name: "Make a draft" }).click();

  const card = page.getByTestId("draft-card");
  await expect(card).toBeVisible({ timeout: 30_000 });
  expect(transcribes).toBe(0);
  expect(faceStarts).toBe(1);
  await expect(page.getByTestId("draft-framing")).toContainText("follows the main face");
  await expect(page.getByTestId("draft-cleanup")).toContainText("no fillers or long pauses");
  // the framing really is in the saved document
  await expect.poll(() => puts.at(-1)?.document.project.sequence[0]?.reframe?.keys.length ?? 0, { timeout: 15_000 }).toBeGreaterThan(1);
  // the opening-line card has an honest answer (these six words are no hook), and nothing says "score" or a percentage
  await expect(page.getByTestId("draft-hook")).toContainText("No more opening lines");
  expect(await card.innerText()).not.toMatch(/\d+\s*%|\/\s*100|score/i);

  await page.screenshot({ path: "test-results/draft/card.png" });
  await card.getByRole("button", { name: "Undo draft" }).click();
  await expect.poll(() => puts.at(-1)?.document.project.sequence[0]?.reframe ?? null, { timeout: 15_000 }).toBeNull();
  await page.screenshot({ path: "test-results/draft/after-undo.png" });
});
