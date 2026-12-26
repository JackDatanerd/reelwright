// Session 27: the Brand tab in a real browser: a picture becomes a small PNG logo, the end card is drawn with it, the
// brand is saved with the project, one Undo takes back one change, and "my brand" comes back after it is removed.
import { expect, test, type Page } from "@playwright/test";
import { addTranscript, emptyProject, isBrandLogo, serializeDocument, type Project } from "@reelwright/core";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeVideo, tokens } from "./fake-backend";

let video = "";
test.beforeAll(() => { video = makeVideo(); });

/** A 900x300 white PNG, made in the page. */
const picture = (page: Page) => page.evaluate(() => { const c = document.createElement("canvas"); c.width = 900; c.height = 300; const g = c.getContext("2d")!; g.fillStyle = "#fff"; g.fillRect(0, 0, 900, 300); return c.toDataURL("image/png").split(",")[1]!; });

test("logo, colours and end card are drawn and saved", async ({ page }) => {
  const project: Project = { ...addTranscript(emptyProject(), "A", tokens as Project["tokens"]).project, version: 1 };
  let saved: Project | null = null;
  await fakeBackend(page, video);
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    if (route.request().method() === "PUT") { saved = (route.request().postDataJSON() as { document: { project: Project } }).document.project; return route.fulfill({ status: 200, headers: h, body: "{}" }); }
    return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ version: 1, document: serializeDocument(project) }) });
  });
  await page.goto("/project?id=p1");
  await page.getByRole("tab", { name: "Brand" }).click();
  const panel = page.getByRole("region", { name: "Brand" });
  await panel.getByLabel("Panel", { exact: true }).check();
  await panel.getByLabel("Panel colour").fill("#204060");
  await panel.getByLabel("Logo (shown on the end card)").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from(await picture(page), "base64") });
  await expect(panel.getByAltText("Your logo")).toBeVisible();
  await panel.getByLabel("Add an end card").check();
  await panel.getByLabel("Headline").fill("Saltern Studio");
  await panel.getByLabel("Headline").blur();
  // A corner is the panel colour; somewhere in the middle column the white logo is drawn.
  await expect.poll(() => panel.getByTestId("end-card").evaluate((c: HTMLCanvasElement) => {
    const g = c.getContext("2d")!;
    const corner = [...g.getImageData(2, 2, 1, 1).data].slice(0, 3).join(",");
    const column = g.getImageData(c.width / 2, 0, 1, c.height).data;
    let white = 0;
    for (let i = 0; i < column.length; i += 4) if (column[i]! > 250 && column[i + 1]! > 250 && column[i + 2]! > 250) white++;
    return `${corner} ${white > 100}`;
  })).toBe("32,64,96 true");
  await expect.poll(() => saved?.brand?.endCard?.lines[0]).toBe("Saltern Studio");
  expect(isBrandLogo(saved!.brand!.logo)).toBe(true);
  expect(saved!.brand!.colors).toEqual({ panel: "#204060" });

  await panel.getByRole("button", { name: "Save as my brand" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(panel.getByLabel("Headline")).toHaveValue("");
  await panel.getByRole("button", { name: "Remove brand" }).click();
  await expect(panel.getByTestId("end-card")).toHaveCount(0);
  await panel.getByRole("button", { name: "Apply my brand" }).click();
  await expect(panel.getByLabel("Headline")).toHaveValue("Saltern Studio");
});
