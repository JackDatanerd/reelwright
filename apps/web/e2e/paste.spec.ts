// Session 18b in a real browser: an untranscribed clip gets its script from a pasted SRT.
import { expect, test } from "@playwright/test";
import { fakeBackend, makeVideo } from "./fake-backend";

let video = "";
test.beforeAll(() => { video = makeVideo(); });

test("paste an SRT for an untranscribed clip: captions at the cue times, no paid transcription offered, Undo takes it back", async ({ page }) => {
  await fakeBackend(page, video, { untranscribed: true });
  await page.goto("/project?id=p1");
  await page.getByRole("tab", { name: "Media" }).click();
  const transcribe = page.getByRole("button", { name: "Transcribe" });
  const draft = page.getByRole("button", { name: "Make a draft" });
  await expect(transcribe).toBeVisible();

  await page.getByRole("tab", { name: "Script" }).click();
  await page.getByText("Paste a transcript or SRT").click();
  await page.getByLabel("Transcript or SRT").fill("1\n00:00:00,400 --> 00:00:01,200\nHabari yako\n\n2\n00:00:01,200 --> 00:00:02,200\nrafiki yangu\n");
  await page.getByRole("button", { name: "Use SRT as the script of a.webm" }).click();
  await expect(page.getByRole("button", { name: "Habari", exact: true })).toBeVisible();

  const position = page.getByLabel("Position", { exact: true });
  const caption = page.locator("canvas[data-caption]");
  await position.fill("500");
  await expect(caption).toHaveAttribute("data-caption", "Habari yako");
  await position.fill("1500");
  await expect(caption).toHaveAttribute("data-caption", "rafiki yangu");

  await page.getByRole("tab", { name: "Media" }).click();
  await expect(page.getByText("Script from SRT")).toBeVisible();
  await expect(transcribe).toHaveCount(0);
  await expect(draft).toBeDisabled();

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(transcribe).toBeVisible();
  await expect(draft).toBeEnabled();
});
