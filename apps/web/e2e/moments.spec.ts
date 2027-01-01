// Moment finding in a real browser: search, preview, open as a clip, go back, at desktop and phone size. The moments
// come from the fake backend; no model is called.
import { expect, test } from "@playwright/test";
import { addTranscript, emptyProject, serializeDocument, type Project } from "@reelwright/core";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeVideo } from "./fake-backend";

let video = "";
test.beforeAll(() => { video = makeVideo(); });

const words = ["one", "two.", "three", "four.", "five", "six."].map((text, i) => ({ id: `A-w${i}`, assetId: "A", kind: "word" as const, start: i * 400, end: i * 400 + 350, text }));
const project = (): Project => ({ ...addTranscript(emptyProject(), "A", words).project, version: 1 });
const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };

for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`find, preview, save, edit and go back at ${size.width} wide`, async ({ page }) => {
    await page.setViewportSize(size);
    const puts: Array<{ document: { project: Project } }> = [];
    await fakeBackend(page, video, { tokens: words });
    await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (req.method() === "PUT") { puts.push(req.postDataJSON()); return route.fulfill({ status: 200, headers, body: "{}" }); }
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ version: 1, document: serializeDocument(project()) }) });
    });
    await page.route(`${FAKE.api}/api/projects/p1/moments`, async (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (req.method() === "GET") return route.fulfill({ status: 200, headers, body: JSON.stringify({ searches: [] }) });
      const items = [{ firstTokenId: "A-w2", lastTokenId: "A-w3", title: "The middle part", hook: "Why the middle matters", why: "It stands on its own." }];
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ assetId: "A", length: "medium", items, saved: true }) });
    });
    await page.goto("/project?id=p1");
    await expect(page.getByRole("button", { name: "three", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Find moments" }).click();
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByText("The middle part")).toBeInViewport();
    await page.screenshot({ path: `test-results/moments-${size.width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

    await page.getByRole("button", { name: "Preview The middle part" }).click();
    await expect(page.getByTestId("moment-preview")).toBeVisible();
    await expect(page.getByTestId("captions")).toHaveAttribute("data-caption", /three|five/);
    await expect(page.getByTestId("captions")).not.toHaveAttribute("data-caption", /one/);
    expect(puts).toHaveLength(0);
    await page.getByRole("button", { name: "Stop previewing" }).click();

    await page.getByRole("button", { name: "Save The middle part as a clip" }).click();
    await expect.poll(() => puts.at(-1)?.document.project.saved?.clips.map((c) => c.name)).toEqual(["The middle part"]);
    await expect(page.getByRole("button", { name: "one", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Edit The middle part", exact: true }).click();
    await expect.poll(() => puts.at(-1)?.document.project.sequence.map((c) => [c.firstTokenId, c.lastTokenId])).toEqual([["A-w2", "A-w3"]]);
    await expect(page.getByRole("button", { name: "one", exact: true })).toHaveCount(0);
    await page.getByRole("region", { name: "Saved clips" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/saved-${size.width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Back to the whole video" }).click();
    await expect(page.getByRole("button", { name: "one", exact: true })).toBeVisible();
    await expect.poll(() => puts.at(-1)?.document.project.saved?.open).toBeUndefined();
  });
}
