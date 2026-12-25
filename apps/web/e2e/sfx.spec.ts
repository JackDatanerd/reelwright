// Session 23: sound effects in a real browser. The preview must start the sound so that its hit point lands on the cut;
// what Web Audio is asked to do is recorded. It does not listen to anything.
import { expect, test } from "@playwright/test";
import { addTranscript, emptyProject, createTimeMap, cutsOf, removeTokens, serializeDocument, type Project } from "@reelwright/core";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeVideo, tokens } from "./fake-backend";

let video = "";
test.beforeAll(() => { video = makeVideo(); });

test("a whoosh on a cut starts 300 ms before the cut is heard", async ({ page }) => {
  const base = addTranscript(emptyProject(), "A", tokens as Project["tokens"]).project;
  const project: Project = { ...removeTokens(base, base.sequence[0]!.id, ["A-w2"]), version: 1 };
  const cut = cutsOf(createTimeMap(project), project)[0]!.at;
  await page.addInitScript(() => {
    const starts: Array<{ when: number; offset: number; now: number; video: number; length: number }> = [];
    (window as unknown as { starts: typeof starts }).starts = starts;
    const real = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when?: number, offset?: number) {
      const v = document.querySelector("video")!;
      starts.push({ when: when ?? 0, offset: offset ?? 0, now: this.context.currentTime, video: v.currentTime, length: this.buffer!.duration });
      real.call(this, when, offset);
    };
  });
  await fakeBackend(page, video);
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    if (route.request().method() === "PUT") return route.fulfill({ status: 200, headers: h, body: "{}" });
    return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ version: 1, document: serializeDocument(project) }) });
  });
  await page.goto("/project?id=p1");
  const panel = page.getByRole("region", { name: "Sound effects" });
  await panel.getByLabel("Effect", { exact: true }).selectOption("builtin:whoosh");
  await panel.getByRole("button", { name: "Put on this cut" }).click();
  await expect(page.getByTestId("sfx-lane").getByRole("button")).toHaveCount(1);
  await page.getByLabel("Position", { exact: true }).fill("0");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { starts: unknown[] }).starts.length), { timeout: 10_000 }).toBe(1);
  const s = await page.evaluate(() => (window as unknown as { starts: Array<{ when: number; offset: number; now: number; video: number; length: number }> }).starts[0]!);
  // Timeline time when the sound begins: the playhead at the call (before the cut, the video's time is the timeline's) plus the wait.
  const begins = (s.video + (s.when - s.now) - s.offset) * 1000;
  console.log(`cut at ${cut} ms; sound begins at ${begins.toFixed(0)} ms, wanted ${cut - 300}`);
  expect(s.length).toBeCloseTo(0.6, 2);
  expect(Math.abs(begins - (cut - 300))).toBeLessThan(80);
});
