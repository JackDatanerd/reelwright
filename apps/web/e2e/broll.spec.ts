// Session 21 "Done when": golden frames match, preview against export, with B-roll. What Chromium shows at a moment
// is compared with that frame of the video the REAL exporter makes from the same document. Each comparison also has to
// notice an export WITHOUT the B-roll, so it cannot pass by not seeing it. Black, white and grey sources, so the two
// colour pipelines cannot differ by hue. It does not prove anything about a phone browser or real footage.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { buildExportPlan, frameSchedule, serializeDocument, type ExportPlan, type Overlay, type Project } from "@reelwright/core";
import { captionOptionsOf, resolveTemplate } from "@reelwright/templates";
import { FAKE } from "../playwright.config";
import { fakeBackend, tokens } from "./fake-backend";

const WORKER = resolve(process.cwd(), "../media-worker"); // playwright runs from apps/web
const dir = () => mkdtempSync(join(tmpdir(), "rw-broll-"));
const ffmpeg = (args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);

/** A still grid, portrait: the voice's picture. */
function makeVoice(): string {
  const file = join(dir(), "grid.webm");
  const bars = Array.from({ length: 5 }, (_, i) => `drawbox=x=${Math.round(((i + 0.3) * 360) / 5)}:y=0:w=22:h=640:color=white:t=fill`).join(",");
  ffmpeg(["-f", "lavfi", "-i", `color=c=black:s=360x640:r=25:d=2.4,${bars}`, "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2.4", "-c:v", "libvpx", "-b:v", "600k", "-c:a", "libopus", file]);
  return file;
}
/** Landscape, so fill and whole-picture differ. One picture for its first second, another after: where in the video we are shows. */
function makeCutaway(seconds: number): string {
  const file = join(dir(), "cutaway.webm");
  const first = "drawbox=x=0:y=60:w=640:h=50:color=white:t=fill,drawbox=x=280:y=0:w=80:h=360:color=gray:t=fill";
  const second = "drawbox=x=0:y=230:w=640:h=80:color=white:t=fill,drawbox=x=230:y=0:w=30:h=360:color=white:t=fill";
  ffmpeg(["-f", "lavfi", "-i", `color=c=black:s=640x360:r=25:d=${seconds},drawbox=enable='lt(t,1)':x=0:y=0:w=0:h=0`, "-vf",
    `${first.replace(/drawbox=/g, "drawbox=enable='lt(t,1)':")},${second.replace(/drawbox=/g, "drawbox=enable='gte(t,1)':")}`, "-c:v", "libvpx", "-b:v", "800k", file]);
  return file;
}
let voice = "", cutaway = "", brief = "";
test.beforeAll(() => { voice = makeVoice(); cutaway = makeCutaway(3); brief = makeCutaway(0.4); });

function projectWith(o: Partial<Overlay> | null, punch = false): Project {
  return {
    tokens: tokens as Project["tokens"],
    sequence: [
      { id: "c1", assetId: "A", firstTokenId: "A-w0", lastTokenId: "A-w2", removed: [] },
      { id: "c2", assetId: "A", firstTokenId: "A-w3", lastTokenId: "A-w5", removed: [], ...(punch ? { fx: { punch: true } } : {}) },
    ],
    music: null, captionStyle: {}, version: 1,
    ...(o ? { overlays: [{ id: "br-1", clipId: "c2", firstTokenId: "A-w4", lastTokenId: "A-w4", assetId: "B", srcStartMs: 0, ...o }] } : {}),
  };
}

function planOf(p: Project): ExportPlan {
  const built = buildExportPlan(p, captionOptionsOf(resolveTemplate(p.captionStyle)), "9:16"); // as the API Worker does
  if (!built.ok) throw new Error(built.error);
  return built.plan;
}

function grey(input: string[], stdin?: Buffer): Buffer {
  const r = spawnSync("ffmpeg", ["-v", "error", ...input, "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { input: stdin, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return r.stdout;
}
function render(plan: ExportPlan, broll: string): string {
  const at = dir();
  writeFileSync(join(at, "plan.json"), JSON.stringify(plan));
  execFileSync("pnpm", ["exec", "tsx", "scripts/export-file.ts", join(at, "plan.json"), voice, join(at, "out.mp4"), `B=${broll}`], { cwd: WORKER, stdio: ["ignore", "ignore", "inherit"] });
  return join(at, "out.mp4");
}
const frameOf = (file: string, k: number, w: number, h: number) => grey(["-i", file, "-vf", `select=eq(n\\,${k}),scale=${w}:${h}:flags=area`, "-frames:v", "1"]);
/** Mean absolute difference (0..255) inside the margins (the stage has rounded corners). */
function differ(a: Buffer, b: Buffer, w: number, h: number): number {
  let sum = 0, n = 0;
  for (let y = 10; y < h - 10; y++) for (let x = 10; x < w - 10; x++) { sum += Math.abs(a[y * w + x]! - b[y * w + x]!); n++; }
  return sum / n;
}

async function open(page: Page, project: Project, broll: string) {
  await fakeBackend(page, voice, { brollFile: broll });
  await page.route(`${FAKE.api}/api/projects/p1/document`, async (route) => {
    const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: h });
    if (route.request().method() === "PUT") return route.fulfill({ status: 200, headers: h, body: "{}" });
    return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ version: 1, document: serializeDocument(project) }) });
  });
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await page.addStyleTag({ content: "[data-testid='caption-box'] { visibility: hidden !important; }" });
}

/** The first output frame at or after `ms` whose time the position slider can name exactly. */
function frameAt(plan: ExportPlan, ms: number): { k: number; at: number } {
  const s = frameSchedule(plan);
  for (let k = 0; k < s.frames; k++) {
    const at = s.planTimeMs(k);
    if (at >= ms - 0.5 && Math.abs(at - Math.round(at / 10) * 10) < 2) return { k, at: Math.round(at / 10) * 10 };
  }
  throw new Error(`no frame near ${ms}`);
}

test.use({ viewport: { width: 1440, height: 1200 } });

// Times are read from the plan, so "the last frame before" and "the first frame after" are exactly that.
type When = (span: { start: number; end: number }) => number;
const inside: When = (s) => s.start + 150;
const cases: Array<{ name: string; o: Partial<Overlay>; punch?: boolean; when: When; short?: boolean; covered: boolean }> = [
  { name: "fill", o: {}, when: inside, covered: true },
  { name: "whole-picture", o: { fit: true }, when: inside, covered: true },
  { name: "starts-later-in-its-video", o: { srcStartMs: 1400 }, when: inside, covered: true },
  { name: "whole-line-punched", o: { firstTokenId: "A-w3", lastTokenId: "A-w5", fromStart: true, toEnd: true }, punch: true, when: (s) => s.start + 400, covered: true },
  { name: "first-frame", o: {}, when: (s) => s.start, covered: true },
  { name: "just-before-the-word", o: {}, when: (s) => s.start - 100, covered: false },
  { name: "just-after-the-word", o: {}, when: (s) => s.end, covered: false },
  { name: "video-run-out", o: { firstTokenId: "A-w3", lastTokenId: "A-w5", fromStart: true, toEnd: true }, when: (s) => s.start + 800, short: true, covered: false },
];

for (const c of cases) {
  test(`${c.name}: preview and export agree`, async ({ page }) => {
    test.setTimeout(180_000);
    const project = projectWith(c.o, c.punch);
    const source = c.short ? brief : cutaway;
    await open(page, project, source);
    const plan = planOf(project);
    const { k, at } = frameAt(plan, c.when(plan.broll![0]!));
    await page.getByLabel("Position", { exact: true }).fill(String(at));
    await page.waitForTimeout(1500);
    const png = await page.getByTestId("stage").screenshot({ path: `test-results/broll/${c.name}.png` });
    const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    const shown = grey(["-i", "pipe:0"], png);
    const made = frameOf(render(plan, source), k, w, h);
    const without = frameOf(render(planOf(projectWith(null, c.punch)), source), k, w, h);
    const same = differ(shown, made, w, h), blind = differ(shown, without, w, h);
    console.log(`${c.name} frame ${k} (${at} ms): preview vs export ${same.toFixed(2)}, vs export without B-roll ${blind.toFixed(2)}`);
    expect(same, "preview against export").toBeLessThan(8);
    if (c.covered) expect(blind, "the comparison can see the B-roll").toBeGreaterThan(Math.max(10, same * 2));
    else expect(blind, "no B-roll at this moment").toBeLessThan(8);
  });
}

test("playing: the B-roll comes up on its word and follows the clock", async ({ page }) => {
  await open(page, projectWith({ firstTokenId: "A-w3", lastTokenId: "A-w5", fromStart: true, toEnd: true }), cutaway);
  const showing = () => page.evaluate(() => {
    const v = [...document.querySelectorAll<HTMLVideoElement>("video.broll")].find((e) => e.style.visibility === "visible");
    return v ? { t: v.currentTime, paused: v.paused, muted: v.muted } : null;
  });
  await page.waitForTimeout(800);
  expect(await showing()).toBeNull();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(showing, { timeout: 5000, intervals: [100] }).not.toBeNull();
  const first = (await showing())!;
  expect(first.muted).toBe(true);
  await page.waitForTimeout(400);
  const later = (await showing())!;
  expect(later.paused).toBe(false);
  expect(later.t).toBeGreaterThan(first.t + 0.2);
});
