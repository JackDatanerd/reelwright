// Session 29: the Results card in a real browser, against a fake API. All posts and numbers are invented.
import { expect, test, type Page } from "@playwright/test";
import { addTranscript, emptyProject, renderKey, serializeDocument, videoFeatures } from "@reelwright/core";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeVideo } from "./fake-backend";

let video = "";
test.beforeAll(() => { video = makeVideo(); });

const words = ["one", "two", "three", "four", "five", "six"].map((text, i) => ({ id: `A-w${i}`, assetId: "A", kind: "word" as const, start: i * 400, end: i * 400 + 350, text }));
const project = { ...addTranscript(emptyProject(), "A", words).project, version: 1 };
const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };

interface Saved { id: string; projectId: string; exportId: string; platform: string; postedOn: string; views: number; avgWatchMs: number; features: unknown }

async function open(page: Page, state: { consent: boolean; results: Saved[] }) {
  const done = { id: "e1", status: "done", attempts: 1, error: null, docVersion: 1, ratio: "9:16", durationMs: 2350, videoBytes: 90_000, createdAt: "2026-12-20T10:00:00Z", finishedAt: "" };
  await fakeBackend(page, video, { tokens: words, exports: [done] });
  const reply = (body: unknown, status = 200) => ({ status, headers: h, body: JSON.stringify(body) });
  await page.route(`${FAKE.api}/api/projects/p1/document`, (r) => r.fulfill(r.request().method() === "OPTIONS" ? { status: 204, headers: h } : reply({ version: 1, document: serializeDocument(project) })));
  await page.route(`${FAKE.api}/api/exports/e1/downloads`, (r) => r.fulfill(r.request().method() === "OPTIONS" ? { status: 204, headers: h } : reply({ videoUrl: "https://r2.test/x.mp4", srtUrl: "", vttUrl: "", loudness: null, renderKey: renderKey(project) })));
  await page.route(`${FAKE.api}/api/results**`, (r) => {
    const q = r.request(), method = q.method(), url = q.url();
    if (method === "OPTIONS") return r.fulfill({ status: 204, headers: h });
    if (method === "PUT") { state.consent = q.postDataJSON().consent; if (!state.consent) state.results = []; return r.fulfill(reply({ consent: state.consent })); }
    if (method === "POST") { state.results.push({ ...q.postDataJSON(), id: "r-new", projectId: "p1", features: videoFeatures(project) }); return r.fulfill(reply({ saved: true }, 201)); }
    if (method === "DELETE") { state.results = state.results.filter((x) => !url.endsWith(x.id)); return r.fulfill(reply({ deleted: true })); }
    return r.fulfill(reply(state));
  });
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Export for posting…" }).click();
  return page.getByRole("region", { name: "Results" });
}

test("consent first, then type in a post, delete it, and switch off", async ({ page }) => {
  const state = { consent: false, results: [] as Saved[] };
  const card = await open(page, state);
  await expect(card.getByLabel("Save my post results")).not.toBeChecked();
  await expect(card.getByLabel("Views")).toHaveCount(0);
  await card.getByLabel("Save my post results").click();
  await card.getByLabel("Date posted").fill("2026-12-10");
  await card.getByLabel("Views").fill("850");
  await card.getByLabel("Average watch time (seconds)").fill("1.8");
  await card.getByRole("button", { name: "Save results" }).click();
  await expect(card.getByRole("status")).toHaveText("Saved.");
  expect(state.results[0]).toMatchObject({ exportId: "e1", platform: "tiktok", postedOn: "2026-12-10", views: 850, avgWatchMs: 1800 });
  await expect(card.getByTestId("verdict")).toHaveText("No estimate yet: 1 of 50 TikTok posts");
  await page.screenshot({ path: "test-results/results-desktop.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.getByRole("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await card.screenshot({ path: "test-results/results-phone.png" });
  await card.getByLabel("Save my post results").click(); // asks before deleting
  expect(state.consent).toBe(true);
  await card.getByRole("button", { name: "Delete them and switch off" }).click();
  await expect(card.getByLabel("Views")).toHaveCount(0);
  expect(state).toEqual({ consent: false, results: [] });
});

test("an estimate appears only once invented posts pass the test", async ({ page }) => {
  const f = videoFeatures(project)!;
  // Share watched follows the speaking rate closely; every video is the same length, so the baseline cannot know it.
  const results: Saved[] = Array.from({ length: 60 }, (_, i) => {
    const step = (i % 7) / 6;
    return {
      id: `r${i}`, projectId: "other", exportId: "x", platform: "tiktok", views: 500,
      postedOn: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      avgWatchMs: Math.round((0.3 + 0.4 * step) * f.lengthSec * 1000),
      features: { ...f, wordsPerSec: f.wordsPerSec - 1 + 2 * step },
    };
  });
  const card = await open(page, { consent: true, results });
  await expect(card.getByTestId("verdict")).toHaveText(/^Estimated share watched: \d+% \(\d+% to \d+%\)$/);
  await expect(card.getByText(/tested on the newest 20/)).toBeVisible();
  await card.screenshot({ path: "test-results/results-estimate.png" });
  await page.getByRole("group", { name: "Post to" }).getByRole("button", { name: "Reels" }).click();
  await expect(card.getByTestId("verdict")).toHaveText("No estimate yet: 0 of 50 Reels posts");
});
