// Section 9 audit: trimming by drag, split / use again / join, and the preview after clips of two videos change places,
// in a real browser. Source moments are read from the media elements; it does not prove anything about a phone.
import { expect, test, type Page } from "@playwright/test";
import { serializeDocument, type Project } from "@reelwright/core";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeVideo, tokens } from "./fake-backend";

let videoA = "";
let videoB = "";
test.beforeAll(() => { videoA = makeVideo(); videoB = makeVideo({ still: true }); });
test.use({ viewport: { width: 1440, height: 1100 } });

const other = tokens.map((t, i) => ({ ...t, id: `B-w${i}`, assetId: "B", text: ["red", "green", "blue", "cyan", "pink", "gold"][i]! }));
const line = (id: string, assetId: string, from: number, to: number) => ({ id, assetId, firstTokenId: `${assetId}-w${from}`, lastTokenId: `${assetId}-w${to}`, removed: [] });
const project = (sequence: Project["sequence"]): Project => ({ tokens: [...tokens, ...other] as Project["tokens"], sequence, music: null, captionStyle: {}, version: 1 });

async function open(page: Page, p: Project) {
  await fakeBackend(page, videoA, { brollFile: videoB });
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    if (route.request().method() === "PUT") return route.fulfill({ status: 200, headers: h, body: "{}" });
    return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ version: 1, document: serializeDocument(p) }) });
  });
  await page.goto("/project?id=p1");
  await page.getByTestId("timeline").waitFor();
}

const clips = (page: Page) => page.getByTestId("timeline").locator("[data-clip]");
const lengths = (page: Page) => clips(page).locator(".tl-len").allTextContents();

test("a trim handle does nothing for a shake, shows where it will land, then trims there", async ({ page }) => {
  await open(page, project([line("c1", "A", 0, 5)]));
  const before = await lengths(page);
  const handle = page.getByRole("button", { name: /^Trim the end of clip 1/ });
  const box = (await handle.boundingBox())!;
  const strip = (await clips(page).first().boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 2, y);
  await expect(page.getByTestId("tl-trim-preview")).toHaveCount(0);
  await page.mouse.up();
  expect(await lengths(page)).toEqual(before);

  const again = (await handle.boundingBox())!;
  await page.mouse.move(again.x + again.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(again.x + again.width / 2 - strip.width / 2, y, { steps: 5 });
  await expect(page.getByTestId("tl-trim-preview")).toHaveText(/^Ends on “(three|four)” · \d\.\ds$/);
  const said = (await page.getByTestId("tl-trim-preview").textContent())!;
  await page.mouse.up();
  expect((await lengths(page))[0]).toBe(said.split("· ")[1]);
});

test("a clip can be split, used again and joined back", async ({ page }) => {
  await open(page, project([line("c1", "A", 0, 5)]));
  await page.getByLabel("Position", { exact: true }).fill("1200");
  await page.getByRole("button", { name: "Split clip at the playhead" }).click();
  await expect(clips(page)).toHaveCount(2);
  await clips(page).first().press("Enter");
  await page.getByRole("button", { name: "Join with the next clip" }).click();
  await expect(clips(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Use the selected clip again" }).click();
  await expect(clips(page)).toHaveCount(2);
  await page.getByRole("button", { name: "Join with the next clip" }).click();
  await expect(page.getByText(/carries straight on/)).toBeVisible();
});

test("the preview shows the right video after clips of two videos change places", async ({ page }) => {
  await open(page, project([line("c1", "A", 0, 5), line("c2", "B", 0, 5)]));
  const source = () => page.locator("video[aria-label='Video preview']").evaluate((v: HTMLVideoElement) => `${v.currentSrc.split("/").pop()} ${v.currentTime.toFixed(1)}`);
  await page.getByLabel("Position", { exact: true }).fill("500");
  await expect.poll(source).toBe("A.webm 0.5");
  // Remove the clip being shown: the same place on the timeline now belongs to the other video.
  await clips(page).first().press("Enter");
  await page.getByLabel("Position", { exact: true }).fill("500");
  await page.getByRole("button", { name: "Remove the selected clip" }).click();
  await expect.poll(source).toBe("B.webm 0.5");
});
