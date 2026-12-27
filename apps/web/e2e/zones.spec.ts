// Session 16 in a real browser: the safe-zone overlay against the stage's real pixels, a real mouse drag of the caption
// box, and the real canvas: after "keep clear" no painted caption pixel lies inside a hatched area.
// Against the fake backend; no real service is reached.
import { expect, test, type Page } from "@playwright/test";
import { ZONES, coveredRects, zoneById } from "@reelwright/templates";
import { fakeBackend as fakeBackendFor, makeVideo } from "./fake-backend";

let videoFile = "";
test.beforeAll(() => { videoFile = makeVideo(); });
test.use({ viewport: { width: 1440, height: 900 } });

const open = async (page: Page) => {
  await fakeBackendFor(page, videoFile);
  await page.goto("/project?id=p1");
  await page.getByRole("button", { name: "four", exact: true }).waitFor();
  await expect(page.locator("canvas[data-testid='captions']")).toHaveAttribute("data-caption", "one two three four five six");
};
const stage = (page: Page) => page.getByTestId("stage").boundingBox().then((b) => b!);
const frame = (page: Page) => page.getByTestId("caption-box");
const boxOf = async (page: Page) => (await frame(page).getAttribute("data-box"))!.split(",").map(Number) as [number, number, number];

/** Rows and columns (shares of the canvas) where the caption canvas is painted, and every painted pixel's position. */
const ink = (page: Page) => page.evaluate(() => {
  const c = document.querySelector<HTMLCanvasElement>("canvas[data-testid='captions']")!;
  const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  const pts: Array<[number, number]> = [];
  for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) if (d[(y * c.width + x) * 4 + 3]! > 16) {
    pts.push([x / c.width, y / c.height]);
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { box: x1 < 0 ? null : { left: x0 / c.width, top: y0 / c.height, right: x1 / c.width, bottom: y1 / c.height }, pts };
});

test("the overlay of every platform lies exactly where the table says, in real pixels", async ({ page }) => {
  await open(page);
  for (const z of ZONES) {
    await page.getByRole("group", { name: "Safe zones" }).getByRole("button", { name: z.label, exact: true }).click();
    const s = await stage(page);
    const want = coveredRects(zoneById(z.id)!);
    const rects = page.locator(".zone-rect");
    await expect(rects).toHaveCount(want.length);
    for (let i = 0; i < want.length; i++) {
      const b = (await rects.nth(i).boundingBox())!;
      expect(Math.abs((b.x - s.x) / s.width - want[i]!.x), `${z.id} #${i} x`).toBeLessThan(0.01);
      expect(Math.abs((b.y - s.y) / s.height - want[i]!.y), `${z.id} #${i} y`).toBeLessThan(0.01);
      expect(Math.abs(b.width / s.width - want[i]!.w), `${z.id} #${i} w`).toBeLessThan(0.01);
      expect(Math.abs(b.height / s.height - want[i]!.h), `${z.id} #${i} h`).toBeLessThan(0.01);
    }
    await page.screenshot({ path: `test-results/zones/${z.id}.png` });
  }
});

test("a real mouse drag moves the caption on the canvas by the distance dragged, as one undo step", async ({ page }) => {
  await open(page);
  const before = await ink(page);
  const s = await stage(page);
  const [cx0, cy0] = await boxOf(page);
  const f = (await frame(page).boundingBox())!;
  await page.mouse.move(f.x + f.width / 2, f.y + f.height / 2);
  await page.mouse.down();
  // Only a little sideways: this caption is wide, and the box stops where the text reaches the side margin.
  for (let i = 1; i <= 12; i++) await page.mouse.move(f.x + f.width / 2 - i, f.y + f.height / 2 - i * 10, { steps: 2 });
  await page.mouse.up();
  const [cx1, cy1] = await boxOf(page);
  expect(cx1 - cx0).toBeCloseTo(-12 / s.width, 2);
  expect(cy1 - cy0).toBeCloseTo(-120 / s.height, 2);
  await expect.poll(async () => (await ink(page)).box?.top ?? 1).toBeLessThan(before.box!.top - 0.04);
  const after = (await ink(page)).box!;
  expect(after.top - before.box!.top).toBeCloseTo(-120 / s.height, 1); // the painted words moved by what the mouse moved
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  expect(await boxOf(page)).toEqual([cx0, cy0, (await boxOf(page))[2]]);
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled(); // ONE step for the whole drag
});

test("dragging the right edge makes the text area narrower and the words wrap sooner, words unchanged", async ({ page }) => {
  await open(page);
  const [, , w0] = await boxOf(page);
  const h = (await page.getByTestId("caption-box-right").boundingBox())!;
  const s = await stage(page);
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 - s.width * 0.3, h.y + h.height / 2, { steps: 8 });
  await page.mouse.up();
  const [, , w1] = await boxOf(page);
  expect(w1).toBeLessThan(w0 - 0.2);
  await expect(page.locator("canvas[data-testid='captions']")).toHaveAttribute("data-caption", "one two three four five six");
});

test("'Keep captions clear' leaves no painted caption pixel inside any hatched area (Reels), and undo brings the overlap back", async ({ page }) => {
  await open(page);
  const z = zoneById("reels")!;
  await page.getByRole("group", { name: "Safe zones" }).getByRole("button", { name: "Reels", exact: true }).click();
  const inside = (pts: Array<[number, number]>) => pts.filter(([x, y]) => coveredRects(z).some((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h)).length;
  expect(inside((await ink(page)).pts), "the template's usual place is already clear").toBe(0);
  // The person moves the caption low, into what Reels covers.
  for (let i = 0; i < 3; i++) await frame(page).press("Shift+ArrowDown");
  await expect.poll(async () => inside((await ink(page)).pts)).toBeGreaterThan(0);
  await page.getByRole("button", { name: /Keep captions clear of Reels/ }).click();
  await expect(page.getByTestId("zone-ok")).toBeVisible();
  const after = await ink(page);
  expect(after.pts.length).toBeGreaterThan(100); // the caption is still there
  expect(inside(after.pts)).toBe(0);
  await page.screenshot({ path: "test-results/zones/reels-after-fix.png" });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => inside((await ink(page)).pts)).toBeGreaterThan(0);
});
