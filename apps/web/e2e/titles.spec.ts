// A hook title and a word's own look in a real browser, on desktop and phone sizes.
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
  test(`a hook title and a styled word at ${size.width} wide`, async ({ page }) => {
    await page.setViewportSize(size);
    const puts: Array<{ document: { project: Project } }> = [];
    await fakeBackend(page, video, { tokens: words });
    await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (req.method() === "PUT") { puts.push(req.postDataJSON()); return route.fulfill({ status: 200, headers, body: "{}" }); }
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ version: 1, document: serializeDocument(project()) }) });
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/project?id=p1");
    await page.getByRole("button", { name: "three", exact: true }).click();
    const phone = size.width < 500;
    if (phone) await page.getByRole("navigation").getByRole("button", { name: "Captions" }).click();

    await page.getByRole("button", { name: "Bold" }).first().scrollIntoViewIfNeeded();
    const look = page.getByTestId("word-look");
    await look.getByRole("button", { name: "Bold" }).click();
    await expect.poll(() => puts.at(-1)?.document.project.tokens.find((t) => t.id === "A-w2")?.look).toEqual({ bold: true });

    const titles = page.getByTestId("titles");
    await titles.getByRole("button", { name: "Add hook title" }).click();
    await titles.getByLabel("Words").fill("Watch this\nclosely");
    await expect(page.getByTestId("captions")).toHaveAttribute("data-titles", "Watch this closely");
    await expect.poll(() => puts.at(-1)?.document.project.titles?.[0]?.text).toBe("Watch this\nclosely");
    await titles.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/titles-${size.width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });
}
