// Session 17 "Done when", in a real browser: for each shape, what Chromium shows in the preview is compared with a frame of
// the video the REAL exporter makes from the document the page saved (same plan the Worker builds, same FFmpeg pipeline as
// the container). Picture framing and captions both have to agree. The source is black and white bars, so the two colour
// pipelines cannot differ by hue. It does not prove anything about a phone browser or about a real talking head.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { RATIO_SIZE, buildExportPlan, parseDocument, type Project, type Ratio } from "@reelwright/core";
import { captionOptionsOf, placementFor, resolveTemplate, styleForRatio } from "@reelwright/templates";
import { FAKE } from "../playwright.config";
import { fakeBackend } from "./fake-backend";

const WORKER = resolve(process.cwd(), "../media-worker"); // playwright runs from apps/web
const dir = () => mkdtempSync(join(tmpdir(), "rw-ratio-"));

/** A picture with structure both ways, so a crop in the wrong place cannot go unnoticed. */
function makeSource(w: number, h: number): string {
  const file = join(dir(), "grid.webm");
  const bars = [
    ...Array.from({ length: 5 }, (_, i) => `drawbox=x=${Math.round(((i + 0.3) * w) / 5)}:y=0:w=${Math.round(w / 16)}:h=${h}:color=white:t=fill`),
    ...[0.12, 0.33, 0.8].map((y) => `drawbox=x=0:y=${Math.round(y * h)}:w=${w}:h=${Math.round(h / 24)}:color=gray:t=fill`),
  ].join(",");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=c=black:s=${w}x${h}:r=25:d=2.4,${bars}`, "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2.4", "-c:v", "libvpx", "-b:v", "600k", "-c:a", "libopus", "-y", file]);
  return file;
}
let wide = "", tall = "";
test.beforeAll(() => { wide = makeSource(640, 360); tall = makeSource(360, 640); });

async function open(page: Page, video: string) {
  await fakeBackend(page, video);
  const puts: string[] = [];
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    const req = route.request();
    const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    if (req.method() === "PUT") { puts.push(req.postData() ?? ""); return route.fulfill({ status: 200, headers: h, body: "{}" }); }
    return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ version: null, document: null }) });
  });
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await expect(page.locator("canvas")).toHaveAttribute("data-caption", "one two three four five six");
  // The caption frame is an editing handle, not part of the picture.
  await page.addStyleTag({ content: "[data-testid='caption-box'] { visibility: hidden !important; }" });
  /** The saved project, once saving has settled. */
  const project = async (): Promise<Project> => {
    await expect.poll(() => puts.length, { timeout: 10_000 }).toBeGreaterThan(0);
    await expect(page.locator(".topbar [role=status]")).toHaveText("All changes saved");
    const parsed = parseDocument((JSON.parse(puts[puts.length - 1]!) as { document: unknown }).document);
    if (!parsed.ok) throw new Error("saved document does not parse");
    return parsed.project;
  };
  return { project };
}
const shape = (page: Page, r: Ratio) => page.getByRole("group", { name: "Shape" }).getByRole("button", { name: r, exact: true }).click();
const seek = async (page: Page, ms: number) => {
  await page.getByLabel("Position", { exact: true }).fill(String(ms));
  await expect(page.getByTestId("time")).toContainText("0:01.0");
  await page.waitForTimeout(400);
};

/** The exporter's frame at `ms`, as grey pixels of the given size. `captions: false` renders the bare picture. */
function exported(project: Project, ratio: Ratio, video: string, ms: number, w: number, h: number, captions = true): Buffer {
  // What the Worker builds (apps/workers/src/export.ts planFor).
  const built = buildExportPlan(ratio === "9:16" ? project : { ...project, captionStyle: { ...styleForRatio(project.captionStyle, ratio) } }, captionOptionsOf(resolveTemplate(project.captionStyle)), ratio);
  if (!built.ok) throw new Error(built.error);
  const at = dir();
  writeFileSync(join(at, "plan.json"), JSON.stringify(captions ? built.plan : { ...built.plan, captions: [] }));
  execFileSync("pnpm", ["exec", "tsx", "scripts/export-file.ts", join(at, "plan.json"), video, join(at, "out.mp4")], { cwd: WORKER, stdio: ["ignore", "ignore", "inherit"] });
  const size = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height", "-of", "csv=p=0", join(at, "out.mp4")]).toString().trim();
  expect(size).toBe(`${RATIO_SIZE[ratio].width},${RATIO_SIZE[ratio].height}`);
  return grey(["-i", join(at, "out.mp4"), "-vf", `select=eq(n\\,${Math.round((ms * 30) / 1000)}),scale=${w}:${h}:flags=area`, "-frames:v", "1"]);
}
function grey(input: string[], stdin?: Buffer): Buffer {
  const r = spawnSync("ffmpeg", ["-v", "error", ...input, "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { input: stdin, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return r.stdout;
}
/** Mean absolute difference (0..255) inside the margins (the stage has rounded corners). */
function differ(a: Buffer, b: Buffer, w: number, h: number, rows: [number, number] = [0, 1]): number {
  let sum = 0, n = 0;
  for (let y = Math.max(10, Math.round(rows[0] * h)); y < Math.min(h - 10, Math.round(rows[1] * h)); y++)
    for (let x = 10; x < w - 10; x++) { sum += Math.abs(a[y * w + x]! - b[y * w + x]!); n++; }
  return sum / n;
}

async function compare(page: Page, project: Project, ratio: Ratio, video: string, name: string) {
  const png = await page.getByTestId("stage").screenshot({ path: `test-results/ratios/${name}.png` });
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  expect(Math.abs(w / h - RATIO_SIZE[ratio].width / RATIO_SIZE[ratio].height), `${name}: stage ${w}x${h}`).toBeLessThan(0.01);
  const shown = grey(["-i", "pipe:0"], png);
  const made = exported(project, ratio, video, 1000, w, h);
  const bare = exported(project, ratio, video, 1000, w, h, false);
  // The band the caption sits in (template's place, or this shape's own box).
  // Kept for a person to look at: preview on the left, export on the right.
  writeFileSync(`test-results/ratios/${name}.gray`, Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.concat([shown.subarray(y * w, (y + 1) * w), Buffer.alloc(8, 255), made.subarray(y * w, (y + 1) * w)]))));
  execFileSync("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${w * 2 + 8}x${h}`, "-i", `test-results/ratios/${name}.gray`, "-y", `test-results/ratios/${name}-pair.png`]);
  const own = styleForRatio(project.captionStyle, ratio).box?.cy ?? placementFor(resolveTemplate(project.captionStyle), RATIO_SIZE[ratio]).cy;
  const band: [number, number] = [own - 0.08, own + 0.08];
  const whole = differ(shown, made, w, h), captioned = differ(shown, made, w, h, band), without = differ(shown, bare, w, h, band);
  console.log(`${name} ${w}x${h}: whole ${whole.toFixed(2)}, caption band ${captioned.toFixed(2)} (against an export without captions ${without.toFixed(2)})`);
  expect(whole, `${name}: preview against export`).toBeLessThan(6);
  expect(captioned, `${name}: caption area`).toBeLessThan(12);
  expect(without, `${name}: the check can see a missing caption`).toBeGreaterThan(captioned + 4);
}

test.describe("preview against export", () => {
// Big enough that a letter edge is not a whole percent of the picture.
test.use({ viewport: { width: 1440, height: 1200 } });

test("a wide video, filled and panned, with a moved caption box at 4:5: preview and export agree at every shape", async ({ page }) => {
  test.setTimeout(240_000);
  const { project } = await open(page, wide);
  await page.getByRole("button", { name: "Fill the frame" }).click();
  const slider = page.getByLabel("Crop position at the playhead");
  await slider.fill("70");
  await slider.blur();
  await shape(page, "4:5");
  for (let i = 0; i < 8; i++) await page.getByRole("button", { name: "Up", exact: true }).click();
  for (const r of ["9:16", "4:5", "1:1"] as const) {
    await shape(page, r);
    await seek(page, 1000);
    await compare(page, await project(), r, wide, `wide-${r.replace(":", "x")}`);
  }
});

test("a tall video cut to 1:1 near the top, and left whole at 4:5: preview and export agree", async ({ page }) => {
  test.setTimeout(240_000);
  const { project } = await open(page, tall);
  await shape(page, "1:1");
  await page.getByRole("button", { name: "Fill the frame" }).click();
  const height = page.getByLabel("Height of the crop at the playhead");
  await height.fill("25");
  await height.blur();
  await seek(page, 1000);
  await compare(page, await project(), "1:1", tall, "tall-1x1");
  await shape(page, "4:5");
  await seek(page, 1000);
  await compare(page, await project(), "4:5", tall, "tall-4x5-whole");
});

});

for (const size of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
  test.describe(`${size.width} x ${size.height}`, () => {
    test.use({ viewport: size });
    test("every shape fits the preview column whole, and the switch is reachable", async ({ page }) => {
      await open(page, wide);
      const column = (await page.locator(".panel.center").boundingBox())!;
      for (const r of ["9:16", "4:5", "1:1"] as const) {
        await shape(page, r);
        await page.waitForTimeout(150);
        const s = (await page.getByTestId("stage").boundingBox())!;
        expect(Math.abs(s.width / s.height - RATIO_SIZE[r].width / RATIO_SIZE[r].height), `${r} ${s.width}x${s.height}`).toBeLessThan(0.01);
        expect(s.x).toBeGreaterThanOrEqual(column.x - 1);
        expect(s.x + s.width).toBeLessThanOrEqual(column.x + column.width + 1);
        expect(s.y + s.height).toBeLessThanOrEqual(column.y + column.height + 1);
        expect(s.height).toBeGreaterThan(150);
        await page.screenshot({ path: `test-results/ratios/page-${size.width}-${r.replace(":", "x")}.png` });
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  });
}
