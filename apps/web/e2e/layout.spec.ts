// Session 12b in a real browser: the three-column layout at the widths you check (1280 and 1440), the views,
// speed buttons, zoom, both themes, and text contrast measured on the colours the browser really paints.
// Against the fake backend; no real service is reached. Screenshots go to test-results/layout/.
import { expect, test, type Page } from "@playwright/test";
import { fakeBackend as fakeBackendFor, makeVideo } from "./fake-backend";

let videoFile = "";
test.beforeAll(() => { videoFile = makeVideo(); });
const open = async (page: Page, scheme: "dark" | "light" = "dark") => {
  await page.emulateMedia({ colorScheme: scheme });
  await fakeBackendFor(page, videoFile);
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await expect(page.locator("canvas")).toHaveAttribute("data-caption", "one two three four five six");
};
const box = async (page: Page, label: string) => (await page.getByLabel(label, { exact: true }).first().boundingBox())!;
const stage = (page: Page) => page.getByTestId("stage").boundingBox().then((b) => b!);

const SIZES = [{ width: 1280, height: 800 }, { width: 1440, height: 900 }, { width: 1280, height: 720 }];

for (const size of SIZES) {
  test.describe(`${size.width} x ${size.height}`, () => {
    test.use({ viewport: size });

    test("three columns side by side, the timeline below, nothing off the page, the preview whole", async ({ page }) => {
      await open(page);
      const left = await box(page, "Script panel"), mid = await box(page, "Preview"), right = await box(page, "Inspector"), bottom = await box(page, "Timeline panel");
      expect(left.x).toBeLessThan(mid.x); expect(mid.x).toBeLessThan(right.x);
      expect(Math.abs(left.y - mid.y)).toBeLessThanOrEqual(1); expect(Math.abs(mid.y - right.y)).toBeLessThanOrEqual(1);
      expect(left.width).toBeGreaterThanOrEqual(300); expect(left.width).toBeLessThanOrEqual(381);
      expect(right.width).toBeGreaterThanOrEqual(260); expect(right.width).toBeLessThanOrEqual(321);
      expect(left.x + left.width).toBeLessThanOrEqual(mid.x + 1); expect(mid.x + mid.width).toBeLessThanOrEqual(right.x + 1);
      expect(bottom.y).toBeGreaterThanOrEqual(Math.max(left.y + left.height, mid.y + mid.height, right.y + right.height) - 1);
      expect(bottom.y + bottom.height).toBeLessThanOrEqual(size.height + 1);
      // The page itself never scrolls: each panel scrolls inside itself.
      const over = await page.evaluate(() => ({ x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight }));
      expect(over.x).toBeLessThanOrEqual(0); expect(over.y).toBeLessThanOrEqual(1);
      // The preview is whole, 9:16, in the window, and its controls are reachable.
      const s = await stage(page);
      expect(s.x).toBeGreaterThanOrEqual(mid.x); expect(s.x + s.width).toBeLessThanOrEqual(mid.x + mid.width + 1);
      expect(s.y + s.height).toBeLessThanOrEqual(size.height); expect(s.height).toBeGreaterThanOrEqual(250);
      expect(Math.abs(s.width / s.height - 9 / 16)).toBeLessThan(0.01);
      for (const name of ["Play", "0.5×", "1×", "1.5×", "2×", "Reels", "TikTok", "Shorts", "Grid"]) { const b = (await page.getByRole("button", { name, exact: true }).first().boundingBox())!; expect(b.y + b.height, name).toBeLessThanOrEqual(mid.y + mid.height + 1); expect(b.y, name).toBeGreaterThanOrEqual(s.y + s.height - 1); }
      // The timeline's clip strip and its toolbar are inside the window.
      const strip = (await page.locator(".tl-clip").first().boundingBox())!;
      expect(strip.y + strip.height).toBeLessThanOrEqual(size.height); expect(strip.width).toBeGreaterThan(300);
      await page.screenshot({ path: `test-results/layout/split-${size.width}x${size.height}-dark.png` });
    });

    test("the preview stays whole in every view, and each view hides what it should", async ({ page }) => {
      await open(page);
      const splitHeight = (await box(page, "Timeline panel")).height;
      for (const [view, left, bottom] of [["Script", true, false], ["Timeline", false, true], ["Split", true, true]] as const) {
        await page.getByRole("button", { name: view, exact: true }).click();
        await expect(page.getByLabel("Script panel", { exact: true })).toBeVisible({ visible: left });
        await expect(page.getByLabel("Timeline panel", { exact: true })).toBeVisible({ visible: bottom });
        const s = await stage(page);
        expect(s.y).toBeGreaterThanOrEqual(0); expect(s.y + s.height, view).toBeLessThanOrEqual(size.height); expect(s.height, view).toBeGreaterThanOrEqual(view === "Timeline" ? 200 : 250); // the Timeline view trades preview height for a taller timeline
        await expect(page.getByLabel("Inspector", { exact: true })).toBeVisible();
        if (view === "Timeline") expect((await box(page, "Timeline panel")).height).toBeGreaterThan(splitHeight);
        await page.screenshot({ path: `test-results/layout/${view.toLowerCase()}-${size.width}x${size.height}.png` });
      }
      // switching around lost nothing and the video kept its place
      await expect(page.locator("canvas")).toHaveAttribute("data-caption", "one two three four five six");
    });
  });
}

test.describe("controls in a real browser", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("speed buttons set the video's speed; the script and timeline keys work in every view", async ({ page }) => {
    await open(page);
    const rate = () => page.evaluate(() => (document.querySelector("video") as HTMLVideoElement).playbackRate);
    for (const [label, r] of [["0.5×", 0.5], ["1.5×", 1.5], ["2×", 2], ["1×", 1]] as const) {
      await page.getByRole("button", { name: label, exact: true }).click();
      expect(await rate()).toBe(r);
      await expect(page.getByRole("button", { name: label, exact: true })).toHaveAttribute("aria-pressed", "true");
    }
    // S with only the Script view showing (timeline hidden), then Timeline view (script hidden): the clip count is the proof.
    await page.getByRole("button", { name: "four", exact: true }).click();
    await page.getByRole("button", { name: "Script", exact: true }).click();
    await page.keyboard.press("s");
    await page.getByRole("button", { name: "Timeline", exact: true }).click();
    await expect(page.locator(".tl-clip")).toHaveCount(2);
    await page.keyboard.press("Control+z");
    await expect(page.locator(".tl-clip")).toHaveCount(1);
  });

  test("zoom widens the strip and scrolls with the playhead; Fit brings it back", async ({ page }) => {
    await open(page);
    const dims = () => page.getByTestId("timeline-scroll").evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth, left: e.scrollLeft }));
    const fit = await dims();
    expect(fit.sw).toBeLessThanOrEqual(fit.cw + 1);
    await page.getByLabel("Timeline zoom").fill("4");
    await expect(page.getByTestId("zoom-text")).toHaveText("400%");
    const zoomed = await dims();
    expect(zoomed.sw).toBeGreaterThan(zoomed.cw * 3.5);
    await page.getByRole("button", { name: "five", exact: true }).click();
    await expect.poll(async () => (await dims()).left).toBeGreaterThan(0);
    // the playhead is inside the visible part of the strip
    const scroller = (await page.getByTestId("timeline-scroll").boundingBox())!;
    const head = (await page.locator(".tl-head").boundingBox())!;
    expect(head.x).toBeGreaterThanOrEqual(scroller.x - 1); expect(head.x).toBeLessThanOrEqual(scroller.x + scroller.width + 1);
    expect((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth))).toBeLessThanOrEqual(0); // zooming never widens the page
    await page.getByRole("button", { name: "Fit", exact: true }).click();
    const back = await dims();
    expect(back.sw).toBeLessThanOrEqual(back.cw + 1);
    await page.screenshot({ path: "test-results/layout/zoom-fit.png" });
  });

  test("Export opens the export panel over the editor and Escape closes it", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const pop = page.locator("#export-pop");
    await expect(pop).toBeVisible();
    const b = (await pop.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(1280);
    await expect(pop.getByRole("button", { name: "Export video" })).toBeVisible();
    await page.screenshot({ path: "test-results/layout/export-open.png" });
    await page.getByRole("button", { name: "Export", exact: true }).press("Escape");
    await expect(pop).toBeHidden();
  });

  test("the Media tab shows the upload and the clip list", async ({ page }) => {
    await open(page);
    await page.getByRole("tab", { name: "Media" }).click();
    await expect(page.getByLabel("Choose a clip")).toBeVisible();
    await expect(page.getByText("a.webm", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "four", exact: true })).toBeHidden();
    await page.getByRole("tab", { name: "Script" }).click();
    await expect(page.getByRole("button", { name: "four", exact: true })).toBeVisible();
  });
});

// ---- themes ----
const BG = { dark: "rgb(11, 11, 12)", light: "rgb(241, 241, 236)" };
test.describe("themes in a real browser", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  const bodyBg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  test("follows the device by default, the switch overrides it, and the choice survives a reload", async ({ page }) => {
    await open(page, "light");
    expect(await bodyBg(page)).toBe(BG.light);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.getByLabel("Theme").selectOption("dark");
    expect(await bodyBg(page)).toBe(BG.dark);
    await page.reload();
    await page.getByRole("button", { name: "four", exact: true }).waitFor();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark"); // still dark although the device says light
    expect(await bodyBg(page)).toBe(BG.dark);
    await page.getByLabel("Theme").selectOption("system");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.emulateMedia({ colorScheme: "dark" }); // the device changes while the page is open
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  for (const scheme of ["dark", "light"] as const) {
    test(`${scheme}: every visible piece of text has enough contrast on the colour it is painted on`, async ({ page }) => {
      await open(page, scheme);
      // open the extra panels so their text is measured too
      await page.getByRole("button", { name: "Clean up fillers and pauses" }).click();
      await page.getByRole("button", { name: "Export", exact: true }).click();
      await page.getByRole("button", { name: "four", exact: true }).click();
      await page.keyboard.press("Delete"); // a cut word is drawn faded and crossed out
      await page.getByRole("button", { name: "Split clip at the playhead" }).click();
      await page.screenshot({ path: `test-results/layout/states-${scheme}.png` });
      const report = await page.evaluate(() => {
        const parse = (c: string) => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return null; const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0]!, g: p[1]!, b: p[2]!, a: p[3] ?? 1 }; };
        const lum = (c: { r: number; g: number; b: number }) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
        const mix = (top: { r: number; g: number; b: number; a: number }, under: { r: number; g: number; b: number }) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a) });
        const backdrop = (el: Element) => { // the opaque colour behind an element
          const chain: { r: number; g: number; b: number; a: number }[] = [];
          for (let e: Element | null = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { chain.push(c); if (c.a >= 1) break; } }
          let base = { r: 11, g: 11, b: 12 };
          for (const c of chain.reverse()) base = mix(c, base);
          return base;
        };
        const opacity = (el: Element) => { let o = 1; for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
        const bad: string[] = []; let checked = 0;
        const all = document.querySelectorAll("body *");
        for (const el of all) {
          if (el.closest(".stage, option, [hidden], script, style, progress")) continue;
          if ((el as HTMLButtonElement).disabled) continue; // disabled controls are exempt (WCAG 1.4.3)
          const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim().length > 0);
          const field = el.matches("select, input:not([type=range]):not([type=checkbox]):not([type=file])");
          if (!own && !field) continue;
          const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) continue;
          const cs = getComputedStyle(el); if (cs.visibility === "hidden") continue;
          const fgc = parse(cs.color); if (!fgc) continue;
          const bg = backdrop(el);
          const o = opacity(el) * fgc.a;
          const fg = mix({ ...fgc, a: o }, bg);
          const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
          const ratio = (hi! + 0.05) / (lo! + 0.05);
          checked++;
          const large = parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.66 && Number(cs.fontWeight) >= 700);
          if (ratio < (large ? 3 : 4.5)) bad.push(`${ratio.toFixed(2)}:1  <${el.tagName.toLowerCase()} class="${el.className}"> "${(el.textContent ?? "").trim().slice(0, 30)}"  fg ${cs.color} on bg rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)}) opacity ${o.toFixed(2)}`);
        }
        return { checked, bad };
      });
      expect(report.checked).toBeGreaterThan(40); // it really looked at the page
      expect(report.bad, report.bad.join("\n")).toEqual([]);
    });
  }
});
