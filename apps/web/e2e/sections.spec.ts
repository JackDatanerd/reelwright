// Session 18 in a real browser: label, split, move from the script; thumbnails are read from the video.
import { expect, test } from "@playwright/test";
import { fakeBackend, makeVideo } from "./fake-backend";

let video = "";
test.beforeAll(() => { video = makeVideo(); });

test("label a line, move it from the script, captions go with it, one Undo puts it back", async ({ page }) => {
  await fakeBackend(page, video);
  await page.goto("/project?id=p1");
  const four = page.getByRole("button", { name: "four", exact: true });
  await four.click();
  await expect(four).toHaveClass(/active/);
  await page.keyboard.press("s");
  const heads = page.locator(".script h3");
  const lines = page.getByTestId("line");
  await expect(lines).toHaveCount(2);
  await expect(lines.first().locator("img")).toBeVisible();

  await page.getByRole("button", { name: "Accept all suggested labels" }).click();
  await expect(heads).toHaveText(["Hook", "CTA"]);
  const own = page.getByLabel("Label of line 2");
  await own.fill("My ending");
  await own.press("Enter");
  await expect(heads).toHaveText(["Hook", "My ending"]);

  const up = page.getByRole("button", { name: "Move line 2 up" });
  await up.focus();
  await page.keyboard.press("Enter");
  await expect(heads).toHaveText(["My ending", "Hook"]);
  await expect(lines.first()).toContainText("four");
  await page.getByLabel("Position", { exact: true }).fill("100");
  await expect(page.locator("canvas[data-caption]")).toHaveAttribute("data-caption", /^four/);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(heads).toHaveText(["Hook", "My ending"]);
  await lines.nth(1).locator(".thumb").dragTo(lines.first());
  await expect(heads).toHaveText(["My ending", "Hook"]);
});
