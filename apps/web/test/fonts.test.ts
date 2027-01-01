import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveTemplate } from "@reelwright/templates";
import { FONT_URL, ensureTemplateFont, resetFontCache, type FontApi } from "../lib/fonts";

function fake(failures = 0) {
  let left = failures;
  const log: string[] = [];
  const api: FontApi = {
    create: (family, url, weight) => ({ load: async () => { log.push(`load ${family} ${weight} ${url}`); if (left-- > 0) throw new Error("404"); } }),
    add: () => { log.push("add"); },
  };
  return { api, log };
}

beforeEach(() => resetFontCache());

describe("ensureTemplateFont", () => {
  it("loads the template's own font file from /fonts and adds it once it is ready", async () => {
    const { api, log } = fake();
    expect(await ensureTemplateFont(resolveTemplate({ templateId: "first-pop" }), api)).toBe(true);
    // The extended Latin face comes with it, for the letters the main file does not have.
    expect(log).toEqual(["load RW Montserrat 800 800 /fonts/montserrat-latin-800-normal.woff2", "load RW Montserrat 800 Ext 800 /fonts/montserrat-latin-ext-800-normal.woff2", "load Inter Ext 600 /fonts/inter-latin-ext-600-normal.woff2", "load Inter Viet 600 /fonts/inter-vietnamese-600-normal.woff2", "load Noto Sans Arabic 700 /fonts/noto-sans-arabic-arabic-700-normal.woff2", "load Noto Sans Hebrew 700 /fonts/noto-sans-hebrew-hebrew-700-normal.woff2", "add", "add", "add", "add", "add", "add"]);
  });
  it("loads a font only once, however many times it is asked, even at the same moment", async () => {
    const { api, log } = fake();
    const t = resolveTemplate({ templateId: "boxed-word" });
    await Promise.all([ensureTemplateFont(t, api), ensureTemplateFont(t, api)]);
    await ensureTemplateFont(t, api);
    expect(log.filter((l) => l.startsWith("load"))).toHaveLength(6);
  });
  it("does not add a font that failed to load, answers false, and tries again next time", async () => {
    const { api, log } = fake(1);
    const t = resolveTemplate({ templateId: "subtitle" });
    expect(await ensureTemplateFont(t, api)).toBe(false);
    expect(log.filter((l) => l === "add")).toHaveLength(5); // the other five faces did load
    expect(await ensureTemplateFont(t, api)).toBe(true);
    expect(log.filter((l) => l.startsWith("load"))).toHaveLength(7); // only the failed one is asked again
  });
  it("has nothing to do where the browser has no font API (tests, old browsers): ready, no error", async () => {
    expect(await ensureTemplateFont(resolveTemplate({}), null)).toBe(true);
  });
  it("FONT_URL points into /fonts", () => expect(FONT_URL("a.woff2")).toBe("/fonts/a.woff2"));
  it("keeps the failure from escaping as an exception", async () => {
    const api: FontApi = { create: () => { throw new Error("bad font data"); }, add: vi.fn() };
    await expect(ensureTemplateFont(resolveTemplate({}), api)).resolves.toBe(false);
  });
});
