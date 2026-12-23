// Session 20 "Done when": golden frames match, preview against export, for every effect. For each one a moment where the
// effect is strong is chosen; what Chromium shows there is compared with that frame of the video the REAL exporter makes
// from the same document (same plan the Worker builds, same FFmpeg pipeline as the container). Each comparison also has
// to notice an export WITHOUT effects, so it cannot pass by not seeing them. Black, white and grey source, so the two
// colour pipelines cannot differ by hue. It does not prove anything about a phone browser or real footage.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { buildExportPlan, createTimeMap, frameSchedule, serializeDocument, type ClipFx, type ExportPlan, type Project } from "@reelwright/core";
import { captionOptionsOf, resolveTemplate } from "@reelwright/templates";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeMusic, tokens } from "./fake-backend";

const WORKER = resolve(process.cwd(), "../media-worker"); // playwright runs from apps/web
const dir = () => mkdtempSync(join(tmpdir(), "rw-fx-"));

/** A still grid: whatever source frame is showing, it looks the same, and any shift or zoom moves an edge. */
function makeSource(): string {
  const file = join(dir(), "grid.webm");
  const w = 360, h = 640;
  const bars = [
    ...Array.from({ length: 5 }, (_, i) => `drawbox=x=${Math.round(((i + 0.3) * w) / 5)}:y=0:w=${Math.round(w / 16)}:h=${h}:color=white:t=fill`),
    ...[0.12, 0.33, 0.8].map((y) => `drawbox=x=0:y=${Math.round(y * h)}:w=${w}:h=${Math.round(h / 24)}:color=gray:t=fill`),
  ].join(",");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=c=black:s=${w}x${h}:r=25:d=2.4,${bars}`, "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2.4", "-c:v", "libvpx", "-b:v", "600k", "-c:a", "libopus", "-y", file]);
  return file;
}
let video = "", music = "";
test.beforeAll(() => { video = makeSource(); music = makeMusic(); });

function projectWith(fx1: ClipFx | undefined, fx2: ClipFx | undefined, triggers: number[] = [], extra: Partial<Project> = {}): Project {
  const clip = (id: string, first: number, last: number, fx?: ClipFx) => ({ id, assetId: "A", firstTokenId: `A-w${first}`, lastTokenId: `A-w${last}`, removed: [], ...(fx ? { fx } : {}) });
  return {
    tokens: tokens as Project["tokens"], sequence: [clip("c1", 0, 2, fx1), clip("c2", 3, 5, fx2)],
    music: { assetId: "M", gainDb: -12, duck: { on: false, amountDb: 9 }, triggers: { beats: triggers, hits: triggers } },
    captionStyle: {}, version: 1, ...extra,
  };
}

function planOf(p: Project): ExportPlan {
  const built = buildExportPlan(p, captionOptionsOf(resolveTemplate(p.captionStyle)), "9:16"); // as the API Worker does
  if (!built.ok) throw new Error(built.error);
  const { music: _sound, ...silent } = built.plan; // the picture is what is compared
  return silent;
}

function grey(input: string[], stdin?: Buffer): Buffer {
  const r = spawnSync("ffmpeg", ["-v", "error", ...input, "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { input: stdin, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return r.stdout;
}
function render(plan: ExportPlan): string {
  const at = dir();
  writeFileSync(join(at, "plan.json"), JSON.stringify(plan));
  execFileSync("pnpm", ["exec", "tsx", "scripts/export-file.ts", join(at, "plan.json"), video, join(at, "out.mp4")], { cwd: WORKER, stdio: ["ignore", "ignore", "inherit"] });
  return join(at, "out.mp4");
}
const frameOf = (file: string, k: number, w: number, h: number) => grey(["-i", file, "-vf", `select=eq(n\\,${k}),scale=${w}:${h}:flags=area`, "-frames:v", "1"]);
/** Mean absolute difference (0..255) inside the margins (the stage has rounded corners). */
function differ(a: Buffer, b: Buffer, w: number, h: number): number {
  let sum = 0, n = 0;
  for (let y = 10; y < h - 10; y++) for (let x = 10; x < w - 10; x++) { sum += Math.abs(a[y * w + x]! - b[y * w + x]!); n++; }
  return sum / n;
}

async function open(page: Page, project: Project) {
  await fakeBackend(page, video, { musicFile: music });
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

async function compare(page: Page, project: Project, ms: number, name: string) {
  const plan = planOf(project);
  const { k, at } = frameAt(plan, ms);
  await page.getByLabel("Position", { exact: true }).fill(String(at));
  await page.waitForTimeout(700);
  const png = await page.getByTestId("stage").screenshot({ path: `test-results/effects/${name}.png` });
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  const shown = grey(["-i", "pipe:0"], png);
  const made = frameOf(render(plan), k, w, h);
  const { fx: _none, ...still } = plan;
  const plain = frameOf(render(still), k, w, h);
  // For a person to look at: preview, export, export without effects.
  const gap = Buffer.alloc(8, 128);
  const raw = `test-results/effects/${name}.gray`;
  writeFileSync(raw, Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.concat([shown.subarray(y * w, (y + 1) * w), gap, made.subarray(y * w, (y + 1) * w), gap, plain.subarray(y * w, (y + 1) * w)]))));
  execFileSync("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${w * 3 + 16}x${h}`, "-i", raw, "-y", `test-results/effects/${name}-trio.png`]);
  const same = differ(shown, made, w, h), blind = differ(shown, plain, w, h);
  console.log(`${name} frame ${k} (${at} ms): preview vs export ${same.toFixed(2)}, vs export without the effect ${blind.toFixed(2)}`);
  return { same, blind };
}

test.use({ viewport: { width: 1440, height: 1200 } });
const boundary = () => createTimeMap(projectWith(undefined, undefined)).clipStart("c2");

const cases: Array<{ name: string; project: () => Project; at: () => number }> = [
  { name: "punch-in", project: () => projectWith({ punch: true }, undefined), at: () => 500 },
  { name: "shake", project: () => projectWith({ shake: "beat" }, undefined, [500]), at: () => 500 },
  { name: "shake-settling", project: () => projectWith({ shake: "hit" }, undefined, [500]), at: () => 600 },
  { name: "glow-flash", project: () => projectWith({ flash: "beat" }, undefined, [500]), at: () => 500 },
  { name: "glow-flash-fading", project: () => projectWith({ flash: "hit" }, undefined, [500]), at: () => 600 },
  { name: "whip-out", project: () => projectWith(undefined, { whip: true }), at: () => boundary() - 60 },
  { name: "whip-in", project: () => projectWith(undefined, { whip: true }), at: () => boundary() },
  { name: "whip-settling", project: () => projectWith(undefined, { whip: true }), at: () => boundary() + 60 },
  { name: "all-at-once", project: () => projectWith(undefined, { punch: true, whip: true, shake: "beat", flash: "beat" }, [boundary() + 30]), at: () => boundary() + 60 },
];

for (const c of cases) {
  test(`${c.name}: preview and export agree`, async ({ page }) => {
    test.setTimeout(180_000);
    const project = c.project();
    await open(page, project);
    const { same, blind } = await compare(page, project, c.at(), c.name);
    expect(same, "preview against export").toBeLessThan(8);
    expect(blind, "the comparison can see the effect").toBeGreaterThan(same * 2);
  });
}

test("highlighted and popping keyword: preview and export agree", async ({ page }) => {
  test.setTimeout(180_000);
  const marked = tokens.map((t) => (t.id === "A-w1" ? { ...t, emphasis: true } : t)) as Project["tokens"];
  const project = projectWith(undefined, undefined, [], { tokens: marked, captionStyle: { popStress: true } });
  await open(page, project);
  const plan = planOf(project);
  const { k, at } = frameAt(plan, 500); // 100 ms into the marked word
  await page.getByLabel("Position", { exact: true }).fill(String(at));
  await page.waitForTimeout(700);
  const png = await page.getByTestId("stage").screenshot({ path: "test-results/effects/keyword.png" });
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  // Greyscale barely sees a change of colour, so this one counts the highlight's own yellow (#ffd60a).
  const rgb = (input: string[], stdin?: Buffer) => {
    const r = spawnSync("ffmpeg", ["-v", "error", ...input, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { input: stdin, maxBuffer: 1 << 28 });
    if (r.status !== 0) throw new Error(r.stderr.toString());
    return r.stdout;
  };
  const yellow = (d: Buffer) => {
    let n = 0, x = 0, y = 0;
    for (let i = 0; i < d.length; i += 3) if (d[i]! > 200 && d[i + 1]! > 160 && d[i + 2]! < 110) { n++; x += (i / 3) % w; y += Math.floor(i / 3 / w); }
    return { n, x: n ? x / n : 0, y: n ? y / n : 0 };
  };
  const frame = (file: string) => rgb(["-i", file, "-vf", `select=eq(n\\,${k}),scale=${w}:${h}:flags=area`, "-frames:v", "1"]);
  const shown = yellow(rgb(["-i", "pipe:0"], png));
  const made = yellow(frame(render(plan)));
  const unmarked = yellow(frame(render(planOf(projectWith(undefined, undefined)))));
  console.log(`keyword frame ${k} (${at} ms): yellow pixels preview ${shown.n}, export ${made.n}, without the mark ${unmarked.n}`);
  expect(shown.n).toBeGreaterThan(200);
  expect(Math.abs(made.n - shown.n) / shown.n, "as much highlight, so the same pop size").toBeLessThan(0.15);
  expect(Math.hypot(made.x - shown.x, made.y - shown.y), "in the same place").toBeLessThan(3);
  expect(unmarked.n).toBeLessThan(shown.n / 10);
});
