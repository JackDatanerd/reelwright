// Section 15 in a real browser: unsaved edits outlive a reload, also when they do not fit localStorage (IndexedDB),
// and a second tab saving does not take them away.
import { expect, test, type Page } from "@playwright/test";
import { FAKE } from "../playwright.config";
import { fakeBackend, makeVideo } from "./fake-backend";

let video = "";
test.beforeAll(() => { video = makeVideo(); });

const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
/** Saves are refused as a conflict when `refuse`, and accepted otherwise. */
async function saves(page: Page, refuse: boolean) {
  const sent: string[] = [];
  await page.route(`${FAKE.api}/api/projects/p1/document`, (route) => {
    const method = route.request().method();
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (method === "PUT") sent.push(route.request().postData() ?? "");
    const refused = method === "PUT" && refuse;
    return route.fulfill({ status: refused ? 409 : 200, headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(refused ? { error: "version_conflict" } : method === "PUT" ? {} : { version: null, document: null }) });
  });
  return sent;
}
const edit = async (page: Page) => {
  await page.getByRole("button", { name: "four", exact: true }).click();
  await page.keyboard.press("s"); // split the line at this word
};
const offer = (page: Page) => page.getByRole("button", { name: "Restore them" });

for (const full of [false, true]) {
  test(`a refused save is offered back after a reload${full ? ", from IndexedDB when localStorage is full" : ""}`, async ({ page }) => {
    await fakeBackend(page, video);
    if (full) await page.addInitScript(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k: string, v: string) { if (k.startsWith("rw-recovery:")) throw new DOMException("full", "QuotaExceededError"); set.call(this, k, v); };
    });
    await saves(page, true);
    await page.goto("/project?id=p1");
    await edit(page);
    await expect(page.getByText(/changed in another tab/)).toBeVisible();
    const local = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("rw-recovery:")).length);
    expect(await local()).toBe(full ? 0 : 1);
    await expect(page.getByText(/no room for a copy/)).toHaveCount(0);

    page.on("dialog", (d) => void d.accept()); // "leave with unsaved changes?"
    await page.unroute(`${FAKE.api}/api/projects/p1/document`);
    const sent = await saves(page, false);
    await page.reload();
    await offer(page).click();
    await expect.poll(() => sent.at(-1) ?? "", { timeout: 10_000 }).toContain('"clip-2"');
    await expect(offer(page)).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("button", { name: "four", exact: true })).toBeVisible();
    await expect(offer(page)).toHaveCount(0);
  });
}

test("a second tab that saves does not remove what the first one could not", async ({ context }) => {
  const a = await context.newPage(), b = await context.newPage();
  await fakeBackend(a, video);
  await fakeBackend(b, video);
  await saves(a, true);
  const sent = await saves(b, false);
  await a.goto("/project?id=p1");
  await edit(a);
  await expect(a.getByText(/changed in another tab/)).toBeVisible();
  await b.goto("/project?id=p1");
  await expect(offer(b)).toBeVisible();
  await edit(b);
  await expect.poll(() => sent.length, { timeout: 10_000 }).toBeGreaterThan(0);
  await b.waitForTimeout(500);
  expect(await b.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("rw-recovery:")).length)).toBe(1);
});
