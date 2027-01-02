/// <reference lib="dom" />
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { createCanvas } from "@napi-rs/canvas";
import { buildSync } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_TITLE_STYLE, EMOJI_FONT, FALLBACK_FONTS, FONT_FILES, TEMPLATES, extFamily, extFile, resolveTitle } from "@reelwright/templates";
import { drawFrame, registerFonts, registerUserFont } from "../src/node";
import { drawTitles } from "../src";

// Does a real Chromium canvas draw the same caption pixels as the Node canvas the exporter uses?
// The golden-frame test in apps/media-worker proves "export == the shared renderer in Node". This proves the other
// half: "the browser preview == the shared renderer in Node". Skipped when no Chromium can be started, except where
// RW_REQUIRE_BROWSER is set (CI), so that a broken browser install cannot pass as a green run.

const W = 1080;
const H = 1920;
const fonts = join(__dirname, "../../templates/fonts");
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
let page: Awaited<ReturnType<Awaited<ReturnType<typeof chromium.launch>>["newPage"]>> | null = null;
let launchError = "";

beforeAll(async () => {
  registerFonts(fonts);
  try {
    // RW_CHROMIUM: path to a Chromium to use when Playwright's own download is not installed (a sandbox, say).
    // No font hinting: headless Chromium on some Linux machines (GitHub's runners) rounds letter widths to whole pixels,
    // which the exporter's canvas does not do.
    browser = await chromium.launch({ args: ["--font-render-hinting=none"], ...(process.env.RW_CHROMIUM ? { executablePath: process.env.RW_CHROMIUM } : {}) });
    console.log(`browser-match: Chromium ${browser.version()}`);
    page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    const out = buildSync({ entryPoints: [join(__dirname, "browser-entry.ts")], bundle: true, write: false, format: "iife", globalName: "RW", platform: "browser", target: "es2022" });
    await page.setContent("<!doctype html><html><body></body></html>");
    await page.addScriptTag({ content: out.outputFiles[0]!.text });
    const faces = [
      ...FONT_FILES.flatMap((f) => [[f.family, f.weight, f.file], [extFamily(f), f.weight, extFile(f)]] as const),
      ...FALLBACK_FONTS.map((f) => [f.family, f.weight, f.file] as const),
      [EMOJI_FONT.family, EMOJI_FONT.weight, EMOJI_FONT.file] as const,
    ].map(([family, weight, file]) => ({ family, weight, data: [...readFileSync(join(fonts, file))] }));
    await page.evaluate(async (fs) => {
      for (const f of fs) { const face = new FontFace(f.family, new Uint8Array(f.data).buffer, { weight: String(f.weight) }); await face.load(); (document.fonts as unknown as { add(f: unknown): void }).add(face); }
    }, faces);
  } catch (e) { launchError = (e as Error).message.split("\n")[0]!; browser = null; page = null; }
}, 120_000);
afterAll(async () => { await browser?.close(); });

const captions = [
  { start: 0, end: 1600, words: [{ text: "Hello,", start: 100, end: 500 }, { text: "brave", start: 500, end: 900 }, { text: "new", start: 900, end: 1200 }, { text: "world.", start: 1200, end: 1600 }] },
  { start: 2000, end: 3200, words: [{ text: "Second", start: 2000, end: 2500 }, { text: "caption", start: 2500, end: 3200 }] },
];

/** The browser draws the same frame; only the cropped region around the caption comes back. */
async function browserCrop(style: object, timeMs: number, box: { x: number; y: number; w: number; h: number }, words: typeof captions = captions): Promise<Uint8ClampedArray> {
  const arr = await page!.evaluate(({ style, captions, timeMs, box, W, H }) => {
    const RW = (globalThis as unknown as { RW: { drawCaption: Function; resolveTemplate: Function; OUTPUT_SIZE: unknown } }).RW;
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const ctx = c.getContext("2d")!;
    const cap = captions.find((k) => timeMs >= k.start && timeMs < k.end) ?? null;
    RW.drawCaption(ctx, cap, RW.OUTPUT_SIZE, RW.resolveTemplate(style), timeMs);
    return Array.from(ctx.getImageData(box.x, box.y, box.w, box.h).data);
  }, { style, captions: words, timeMs, box, W, H });
  return new Uint8ClampedArray(arr as number[]);
}

function boxOf(rgba: Uint8ClampedArray, pad = 12) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (rgba[(y * W + x) * 4 + 3]! > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Differences on premultiplied colour (what a viewer sees over any background), 0..255. */
function compare(node: Uint8ClampedArray, box: { x: number; y: number; w: number; h: number }, browserPx: Uint8ClampedArray) {
  let sum = 0; let big = 0; let max = 0; let alphaMass = 0;
  for (let y = 0; y < box.h; y++) for (let x = 0; x < box.w; x++) {
    const ni = ((box.y + y) * W + box.x + x) * 4;
    const bi = (y * box.w + x) * 4;
    const na = node[ni + 3]! / 255; const ba = browserPx[bi + 3]! / 255;
    let worst = Math.abs(node[ni + 3]! - browserPx[bi + 3]!);
    for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(node[ni + c]! * na - browserPx[bi + c]! * ba));
    sum += worst; if (worst > 32) big++; if (worst > max) max = worst; alphaMass += node[ni + 3]!;
  }
  const n = box.w * box.h;
  return { mean: sum / n, bigFraction: big / n, max, coverage: alphaMass / (255 * n) };
}

// Two different rasterisers (Chromium's Skia and @napi-rs/canvas's) round glyph edges differently: measured about 1.6-4 mean
// and 2-4.5% of box pixels clearly different, all on glyph and outline edges. The limits sit above that and well below what a
// different font, size or position gives (the negative controls below prove it).
const MEAN_LIMIT = 6;
const BIG_LIMIT = 0.08;

/** Largest difference, in pixels, between the edges of the ink (alpha > 8) in the two pictures. */
function inkDelta(node: Uint8ClampedArray, box: { x: number; y: number; w: number; h: number }, px: Uint8ClampedArray): number {
  const edges = (get: (x: number, y: number) => number) => { let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1; for (let y = 0; y < box.h; y++) for (let x = 0; x < box.w; x++) if (get(x, y) > 8) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return [x0, y0, x1, y1]; };
  const a = edges((x, y) => node[((box.y + y) * W + box.x + x) * 4 + 3]!);
  const b = edges((x, y) => px[(y * box.w + x) * 4 + 3]!);
  return Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));
}

describe("browser canvas vs Node canvas (the preview vs the exporter)", () => {
  // Two different rasterisers (Chromium's Skia and @napi-rs/canvas's) round glyph edges differently: measured about 1.6-4 mean
// and 2-4.5% of box pixels clearly different, all on glyph and outline edges. The limits sit above that and well below what a
// different font, size or position gives (the negative controls below prove it).
const MEAN_LIMIT = 6;
const BIG_LIMIT = 0.08;

/** Largest difference, in pixels, between the edges of the ink (alpha > 8) in the two pictures. */
function inkDelta(node: Uint8ClampedArray, box: { x: number; y: number; w: number; h: number }, px: Uint8ClampedArray): number {
  const edges = (get: (x: number, y: number) => number) => { let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1; for (let y = 0; y < box.h; y++) for (let x = 0; x < box.w; x++) if (get(x, y) > 8) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return [x0, y0, x1, y1]; };
  const a = edges((x, y) => node[((box.y + y) * W + box.x + x) * 4 + 3]!);
  const b = edges((x, y) => px[(y * box.w + x) * 4 + 3]!);
  return Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));
}

/** With RW_DIFF_DIR set, a moment that is over a limit is saved: exporter's crop on the left, browser's on the right. */
function saveDiff(name: string, node: Uint8ClampedArray, box: { x: number; y: number; w: number; h: number }, px: Uint8ClampedArray) {
  const dir = process.env.RW_DIFF_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const c = createCanvas(box.w * 2 + 8, box.h);
  const g = c.getContext("2d");
  const left = g.createImageData(box.w, box.h);
  for (let y = 0; y < box.h; y++) { const from = ((box.y + y) * W + box.x) * 4; left.data.set(node.subarray(from, from + box.w * 4), y * box.w * 4); }
  const right = g.createImageData(box.w, box.h);
  right.data.set(px);
  g.putImageData(left, 0, 0);
  g.putImageData(right, box.w + 8, 0);
  writeFileSync(join(dir, `${name}.png`), c.toBuffer("image/png"));
}

const moments = [100, 130, 200, 600, 1000, 1300, 2100, 2600];
  // Letters from the extended files and an emoji: the faces behind the main one.
  const beyond = [{ start: 0, end: 1600, words: [{ text: "Wanjikũ", start: 100, end: 500 }, { text: "łódź", start: 500, end: 900 }, { text: "₦ŋọ", start: 900, end: 1200 }, { text: "🔥👍🏾", start: 1200, end: 1600 }] }];
  for (const t of TEMPLATES) {
    it(`${t.name}: letters beyond the main font file and emoji match too`, async (ctx) => {
      if (!page) { if (process.env.RW_REQUIRE_BROWSER) throw new Error(`browser-match needs Chromium: ${launchError}`); ctx.skip(); return; }
      const style = { templateId: t.id };
      for (const ms of [600, 1300]) {
        const node = drawFrame(beyond, style, ms);
        const box = boxOf(node.rgba)!;
        const px = await browserCrop(style, ms, box, beyond);
        const r = compare(node.rgba, box, px);
        if (r.mean >= MEAN_LIMIT || r.bigFraction >= BIG_LIMIT) saveDiff(`${t.id}-beyond-${ms}`, node.rgba, box, px);
        console.log(`${t.id} beyond @${ms}ms mean ${r.mean.toFixed(3)} >32: ${(r.bigFraction * 100).toFixed(3)}%`);
        expect.soft(r.mean, `@${ms}ms mean difference`).toBeLessThan(MEAN_LIMIT);
        expect.soft(r.bigFraction, `@${ms}ms share of clearly different pixels`).toBeLessThan(BIG_LIMIT);
      }
    }, 120_000);
  }

  for (const t of TEMPLATES) {
    it(`${t.name}: a Chromium canvas draws the same pixels as the exporter's canvas`, async (ctx) => {
      if (!page) {
        if (process.env.RW_REQUIRE_BROWSER) throw new Error(`browser-match needs Chromium: ${launchError}`);
        console.warn(`browser-match skipped: ${launchError}`); ctx.skip(); return;
      }
      const style = { templateId: t.id };
      let compared = 0;
      for (const ms of moments) {
        const node = drawFrame(captions, style, ms);
        if (node.blank) continue;
        const box = boxOf(node.rgba);
        if (!box) continue; // the pop-in starts fully transparent
        const px = await browserCrop(style, ms, box);
        const r = compare(node.rgba, box, px);
        const row = `${t.id} @${ms}ms mean ${r.mean.toFixed(3)} >32: ${(r.bigFraction * 100).toFixed(3)}% max ${r.max.toFixed(0)} coverage ${(r.coverage * 100).toFixed(1)}%`;
        const ink = inkDelta(node.rgba, box, px);
        console.log(`${row} edges ${ink}px`);
        if (r.mean >= MEAN_LIMIT || r.bigFraction >= BIG_LIMIT || ink > 1) saveDiff(`${t.id}-${ms}ms`, node.rgba, box, px);
        expect.soft(r.coverage, `@${ms}ms the caption is really drawn`).toBeGreaterThan(0.01);
        expect.soft(r.mean, `@${ms}ms mean difference`).toBeLessThan(MEAN_LIMIT);
        expect.soft(r.bigFraction, `@${ms}ms share of clearly different pixels`).toBeLessThan(BIG_LIMIT);
        expect.soft(ink, `@${ms}ms the ink lands on the same pixels (box edges, px)`).toBeLessThanOrEqual(1);
        compared++;
      }
      expect(compared).toBeGreaterThanOrEqual(6);
    }, 120_000);
  }
});

describe("the person's own settings look the same in the preview and the export", () => {
  const styles: Record<string, object> = {
    "font, size, italic, underline": { custom: { font: "lobster", size: 110, italic: true, underline: true, textColor: "#ffffff", strokeColor: "#101010", strokeWidth: 10 } },
    "shadow and letter spacing": { custom: { font: "bebas-neue", size: 120, letterSpacing: 8, shadow: true, shadowBlur: 10, shadowY: 8, align: "left" } },
    "turned, with a box": { custom: { font: "roboto", weight: 900, rotation: -12, box: true, boxColor: "#7c3aed", boxOpacity: 80, boxRadius: 24 } },
  };
  const rtl = [{ start: 0, end: 1600, words: [{ text: "שלום", start: 100, end: 500 }, { text: "مرحبا", start: 500, end: 900 }, { text: "2027", start: 900, end: 1200 }] }];
  const check = async (name: string, style: object, words: typeof captions, ms: number) => {
    const node = drawFrame(words, style, ms);
    const box = boxOf(node.rgba)!;
    const r = compare(node.rgba, box, await browserCrop(style, ms, box, words));
    console.log(`${name} @${ms}ms mean ${r.mean.toFixed(3)} >32: ${(r.bigFraction * 100).toFixed(3)}%`);
    expect.soft(r.coverage).toBeGreaterThan(0.01);
    expect.soft(r.mean, `${name} mean difference`).toBeLessThan(MEAN_LIMIT);
    expect.soft(r.bigFraction, `${name} share of clearly different pixels`).toBeLessThan(BIG_LIMIT);
  };
  for (const [name, style] of Object.entries(styles)) {
    it(name, async (ctx) => {
      if (!page) { if (process.env.RW_REQUIRE_BROWSER) throw new Error(`browser-match needs Chromium: ${launchError}`); ctx.skip(); return; }
      for (const ms of [600, 1300]) await check(name, style, captions, ms);
    }, 120_000);
  }
  it("Arabic and Hebrew", async (ctx) => {
    if (!page) { ctx.skip(); return; }
    await check("rtl", { templateId: "subtitle" }, rtl, 1000);
  }, 120_000);
});

describe("the comparison can fail (negative controls)", () => {
  it("a different template, or a caption two pixels off, is outside the limits", async (ctx) => {
    if (!page) { ctx.skip(); return; }
    const node = drawFrame(captions, { templateId: "subtitle" }, 1000);
    const box = boxOf(node.rgba)!;
    const other = compare(node.rgba, box, await browserCrop({ templateId: "boxed-word" }, 1000, box));
    expect(other.mean > MEAN_LIMIT || other.bigFraction > BIG_LIMIT, `a different template: mean ${other.mean.toFixed(1)}, ${(other.bigFraction * 100).toFixed(1)}%`).toBe(true);
    const first = drawFrame(captions, { templateId: "first-pop" }, 1000);
    const fbox = boxOf(first.rgba)!;
    const shifted = compare(first.rgba, fbox, await browserCrop({ templateId: "first-pop" }, 1000, { ...fbox, x: fbox.x + 2, y: fbox.y + 2 }));
    expect(shifted.mean > MEAN_LIMIT || shifted.bigFraction > BIG_LIMIT, `shifted 2px: mean ${shifted.mean.toFixed(1)}, ${(shifted.bigFraction * 100).toFixed(1)}%`).toBe(true);
    if (process.env.RW_VERBOSE) console.log(`control: other template mean ${other.mean.toFixed(1)} big ${(other.bigFraction * 100).toFixed(1)}%; shifted 2px mean ${shifted.mean.toFixed(1)} big ${(shifted.bigFraction * 100).toFixed(1)}%`);
  }, 120_000);
});

describe("word looks and title line breaks look the same in the preview and the export", () => {
  const words = [{ start: 0, end: 1600, words: [
    { text: "Bold", start: 100, end: 500, look: { bold: true, color: "#ff5a1f" } },
    { text: "big", start: 500, end: 900, look: { scale: 1.6, underline: true } },
    { text: "slanted", start: 900, end: 1200, look: { italic: true, bg: "#7c3aed" }, newLine: true },
    { text: "plain", start: 1200, end: 1600 },
  ] }];
  for (const templateId of ["subtitle", TEMPLATES[1]!.id]) {
    it(templateId, async (ctx) => {
      if (!page) { if (process.env.RW_REQUIRE_BROWSER) throw new Error(`browser-match needs Chromium: ${launchError}`); ctx.skip(); return; }
      for (const ms of [600, 1300]) {
        const node = drawFrame(words, { templateId }, ms);
        const box = boxOf(node.rgba)!;
        const px = await browserCrop({ templateId }, ms, box, words);
        const r = compare(node.rgba, box, px);
        console.log(`looks ${templateId} @${ms}ms mean ${r.mean.toFixed(3)} >32: ${(r.bigFraction * 100).toFixed(3)}%`);
        expect.soft(r.mean).toBeLessThan(MEAN_LIMIT);
        expect.soft(r.bigFraction).toBeLessThan(BIG_LIMIT);
        expect.soft(inkDelta(node.rgba, box, px)).toBeLessThanOrEqual(1);
      }
    }, 120_000);
  }
});

describe("an on-screen title looks the same in the preview and the export", () => {
  it("default style, two typed lines, over an empty frame", async (ctx) => {
    if (!page) { if (process.env.RW_REQUIRE_BROWSER) throw new Error(`browser-match needs Chromium: ${launchError}`); ctx.skip(); return; }
    const style = DEFAULT_TITLE_STYLE;
    const words = [{ text: "Nobody" }, { text: "tells" }, { text: "you" }, { text: "this", newLine: true }];
    const ms = 1500;
    const canvas = createCanvas(W, H);
    const g = canvas.getContext("2d");
    drawTitles(g as never, [{ start: 0, end: 3000, words, template: resolveTitle(style) }], { width: W, height: H }, ms);
    const node = g.getImageData(0, 0, W, H).data;
    const box = boxOf(node)!;
    const arr = await page.evaluate(({ style, words, ms, box, W, H }) => {
      const RW = (globalThis as unknown as { RW: { drawTitles: Function; resolveTitle: Function; OUTPUT_SIZE: unknown } }).RW;
      const c = document.createElement("canvas"); c.width = W; c.height = H;
      const ctx = c.getContext("2d")!;
      RW.drawTitles(ctx, [{ start: 0, end: 3000, words, template: RW.resolveTitle(style) }], RW.OUTPUT_SIZE, ms);
      return Array.from(ctx.getImageData(box.x, box.y, box.w, box.h).data);
    }, { style, words, ms, box, W, H });
    const px = new Uint8ClampedArray(arr as number[]);
    const r = compare(node, box, px);
    console.log(`title @${ms}ms mean ${r.mean.toFixed(3)} >32: ${(r.bigFraction * 100).toFixed(3)}%`);
    expect.soft(r.mean).toBeLessThan(MEAN_LIMIT);
    expect.soft(r.bigFraction).toBeLessThan(BIG_LIMIT);
    expect.soft(inkDelta(node, box, px)).toBeLessThanOrEqual(1);
  }, 120_000);
});

describe("an uploaded font looks the same in the preview and the export", () => {
  const ID = "11111111-1111-4111-8111-111111111111";
  // A light face and a heavy one: neither canvas may thicken or thin what was uploaded.
  const files = ["/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"];
  const words = [{ start: 0, end: 1600, words: [{ text: "Brand", start: 100, end: 500 }, { text: "Font", start: 500, end: 900, look: { bold: true } }, { text: "Qgy", start: 900, end: 1600 }] }];
  files.forEach((file, i) => {
    it(file.split("/").pop()!, async (ctx) => {
      if (!page || !existsSync(file)) { if (process.env.RW_REQUIRE_BROWSER) throw new Error(`browser-match needs Chromium and ${file}`); ctx.skip(); return; }
      const id = ID.slice(0, -1) + String(i);
      const style = { templateId: "subtitle", custom: { font: `u:${id}`, weight: 900 } };
      expect(registerUserFont(file, id)).toBe(true);
      await page.evaluate(async ({ family, data }) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const face = new FontFace(family, bytes.buffer);
        await face.load();
        (document.fonts as unknown as { add(f: FontFace): void }).add(face); // `add` is not in this project's DOM types
      }, { family: `RW User ${id}`, data: readFileSync(file).toString("base64") });
      const node = drawFrame(words, style, 600);
      const box = boxOf(node.rgba)!;
      const px = await browserCrop(style, 600, box, words);
      const r = compare(node.rgba, box, px);
      console.log(`user font ${file.split("/").pop()} mean ${r.mean.toFixed(3)} >32: ${(r.bigFraction * 100).toFixed(3)}%`);
      expect.soft(r.mean).toBeLessThan(MEAN_LIMIT);
      expect.soft(r.bigFraction).toBeLessThan(BIG_LIMIT);
      expect.soft(inkDelta(node.rgba, box, px)).toBeLessThanOrEqual(1);
    }, 120_000);
  });
});
