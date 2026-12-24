// Session 22: speed, preview against export, in a real browser and the real exporter. A white bar crosses the source
// picture, so where it is says which source moment is on screen. It does not prove anything about a phone or real footage.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { buildExportPlan, createTimeMap, frameSchedule, serializeDocument, setClipSpeed, type Project } from "@reelwright/core";
import { captionOptionsOf, resolveTemplate } from "@reelwright/templates";
import { FAKE } from "../playwright.config";
import { fakeBackend, tokens } from "./fake-backend";

const WORKER = resolve(process.cwd(), "../media-worker");
const dir = () => mkdtempSync(join(tmpdir(), "rw-speed-"));
const PX_PER_S = 140; // the bar's travel across the 360 px wide source

let video = "";
test.beforeAll(() => {
  video = join(dir(), "bar.webm");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=360x640:r=25:d=2.4", "-f", "lavfi", "-i", "color=c=white:s=16x640:r=25:d=2.4", "-f", "lavfi", "-i", "sine=frequency=440",
    "-filter_complex", `[0][1]overlay=x='t*${PX_PER_S}':y=0:eval=frame[v]`, "-map", "[v]", "-map", "2:a", "-t", "2.4", "-c:v", "libvpx", "-b:v", "900k", "-c:a", "libopus", "-y", video]);
});

const base = (): Project => ({
  tokens: tokens as Project["tokens"],
  sequence: [{ id: "c1", assetId: "A", firstTokenId: "A-w0", lastTokenId: "A-w2", removed: [] }, { id: "c2", assetId: "A", firstTokenId: "A-w3", lastTokenId: "A-w5", removed: [] }],
  music: null, captionStyle: {}, version: 1,
});
const sped = (): Project => setClipSpeed(setClipSpeed(base(), "c1", 50, 200).project, "c2", 150).project;

async function open(page: Page, project: Project) {
  await fakeBackend(page, video);
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    if (route.request().method() === "PUT") return route.fulfill({ status: 200, headers: h, body: "{}" });
    return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ version: 1, document: serializeDocument(project) }) });
  });
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await page.addStyleTag({ content: "[data-testid='caption-box'], [data-testid='captions'] { visibility: hidden !important; }" });
}

function grey(input: string[], stdin?: Buffer): Buffer {
  const r = spawnSync("ffmpeg", ["-v", "error", ...input, "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { input: stdin, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return r.stdout;
}
/** The source moment (ms) a picture shows, from the middle of the bar. */
function moment(pic: Buffer, w: number, h: number): number {
  const row = Math.floor(h / 2);
  let sum = 0, n = 0;
  for (let x = 3; x < w - 3; x++) if (pic[row * w + x]! > 160) /* the edge columns can hold the page behind the stage */ { sum += x + 0.5; n++; }
  expect(n, "the bar is in the picture").toBeGreaterThan(0);
  return (((sum / n) * (360 / w) - 8) / PX_PER_S) * 1000;
}

test.use({ viewport: { width: 1440, height: 1200 } });

test("the preview shows the same source moment as the export, along a ramp and at a steady speed", async ({ page }) => {
  test.setTimeout(240_000);
  const project = sped();
  const built = buildExportPlan(project, captionOptionsOf(resolveTemplate(project.captionStyle)), "9:16");
  if (!built.ok) throw new Error(built.error);
  const plan = { ...built.plan, captions: [] };
  const at = dir();
  writeFileSync(join(at, "plan.json"), JSON.stringify(plan));
  execFileSync("pnpm", ["exec", "tsx", "scripts/export-file.ts", join(at, "plan.json"), video, join(at, "out.mp4")], { cwd: WORKER, stdio: ["ignore", "ignore", "inherit"] });
  const tm = createTimeMap(project);
  const sched = frameSchedule(plan);
  await open(page, project);
  let checked = 0;
  for (const ms of [200, 600, 1000, tm.clipStart("c2") + 100, tm.clipStart("c2") + 400]) {
    let k = 0;
    while (k + 1 < sched.frames && sched.planTimeMs(k) < ms) k++;
    const t = Math.round(sched.planTimeMs(k) / 10) * 10; // what the position slider can name
    await page.getByLabel("Position", { exact: true }).fill(String(t));
    await page.waitForTimeout(700);
    const png = await page.getByTestId("stage").screenshot();
    const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    const shown = moment(grey(["-i", "pipe:0"], png), w, h);
    const made = moment(grey(["-i", join(at, "out.mp4"), "-vf", `select=eq(n\\,${k}),scale=${w}:${h}:flags=area`, "-frames:v", "1"]), w, h);
    const want = tm.toSource(t)!.srcMs;
    console.log(`at ${t} ms: time map ${want}, preview ${shown.toFixed(0)}, export ${made.toFixed(0)} (source ms)`);
    // one source frame is 40 ms
    expect(Math.abs(shown - want), "preview").toBeLessThan(55);
    expect(Math.abs(made - want), "export").toBeLessThan(55);
    expect(Math.abs(made - shown), "preview against export").toBeLessThan(55);
    checked++;
  }
  expect(checked).toBe(5);
});

test("playing: the video runs at the clip's speed with its pitch kept, and the Speed section changes it", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, sped());
  const rate = () => page.getByLabel("Video preview").evaluate((v: HTMLVideoElement) => ({ rate: v.playbackRate, pitch: v.preservesPitch, t: v.currentTime }));
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(400);
  const early = await rate();
  expect(early.pitch).toBe(true);
  expect(early.rate).toBeGreaterThanOrEqual(0.5);
  expect(early.rate).toBeLessThan(1);
  await page.waitForTimeout(900);
  expect((await rate()).rate).toBeGreaterThan(early.rate);
  await page.getByRole("button", { name: "Pause", exact: true }).click();

  await expect(page.getByTestId("tl-speed")).toHaveCount(2);
  await page.getByRole("button", { name: "four", exact: true }).click();
  await page.getByTestId("speed").getByLabel("Speed", { exact: true }).selectOption("200");
  await expect(page.getByTestId("tl-speed").nth(1)).toHaveText("2×");
});
