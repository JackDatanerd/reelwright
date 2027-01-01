import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CLEAR_OF_PLATFORMS, EMOJI_FONT, FALLBACK_FONTS, FONT_FILES, MIN_TEXT_CONTRAST, TEMPLATES, ZONES, contrastRatio, cssFont, displayWords, extFile, hasEmoji, looksSame,
  placementFor, resolveTemplate, touchesCovered, type Template,
} from "../src";

// Section 14 audit: caption drawing.

const COLOURS = ["#ffffff", "#000000", "#ff0000", "#ffff00", "#ffd60a", "#00ff00", "#0000ff", "#808080", "#7c3aed", "#c7ff3d", "#111111", "#f5f5f5"];
const backdropOf = (t: Template): string | null => (t.box.enabled ? t.box.fill.slice(0, 7) : t.strokePx > 0 ? t.stroke : null);

describe("a brand can never make captions invisible", () => {
  it("text stays readable and the standing-out word stays different, for every template and colour pair", () => {
    const failures: string[] = [];
    for (const t of TEMPLATES) for (const chosen of ["text", "accent", "outline", "panel"]) for (const other of ["text", "accent", "outline", "panel"]) for (const a of COLOURS) for (const b of COLOURS) {
      const colors: Record<string, string> = { [chosen]: a, [other]: b };
      const r = resolveTemplate({ templateId: t.id, brand: { colors } });
      const behind = backdropOf(r);
      const where = `${t.id} ${JSON.stringify(colors)}`;
      if (behind && contrastRatio(r.fill, behind) < MIN_TEXT_CONTRAST) failures.push(`${where}: text`);
      if (r.activeWord.mode === "color" && looksSame(r.activeWord.fill, r.fill)) failures.push(`${where}: spoken word`);
      if (r.emphasis?.fill && looksSame(r.emphasis.fill, r.fill)) failures.push(`${where}: marked word`);
    }
    expect(failures.slice(0, 10)).toEqual([]);
  });
  it("leaves a readable brand exactly as chosen", () => {
    const r = resolveTemplate({ templateId: "first-pop", brand: { colors: { text: "#eeeeee", accent: "#ff0066", outline: "#001122" } } });
    expect([r.fill, r.activeWord.fill, r.stroke]).toEqual(["#eeeeee", "#ff0066", "#001122"]);
  });
  it("changes the colour the user did not choose", () => {
    expect(resolveTemplate({ templateId: "subtitle", brand: { colors: { text: "#000000" } } }).fill).toBe("#000000");
    expect(resolveTemplate({ templateId: "subtitle", brand: { colors: { panel: "#ffffff" } } }).fill).toBe("#000000");
  });
});

describe("how words are shown", () => {
  it("title case does not capitalise a letter that follows a digit", () => {
    expect(displayWords(["3rd", "(hello", "éte", "\"ok"], { case: "title", punctuation: "keep" })).toEqual(["3rd", "(Hello", "Éte", "\"Ok"]);
  });
  it("strip keeps the marks that are part of the word", () => {
    const shown = displayWords([".5", ".NET,", "students'", "goin'.", "'til", "'90s!", "'n'", "'hello'", "word.", "...and"], { case: "as_typed", punctuation: "strip" });
    expect(shown).toEqual([".5", ".NET", "students'", "goin'", "'til", "'90s", "'n'", "hello", "word", "and"]);
  });
});

describe("default captions are clear of every platform's screen", () => {
  it("the clear zone lies inside the open part of each platform and its button column", () => {
    const c = CLEAR_OF_PLATFORMS;
    const open = { x: c.left, y: c.top, w: 1 - c.left - c.right, h: 1 - c.top - c.bottom };
    for (const z of ZONES.filter((z) => z.kind === "ui")) expect(touchesCovered(z, open), z.id).toBe(false);
  });
  it("every built-in template asks to sit inside it", () => {
    for (const t of TEMPLATES) {
      const p = placementFor(t);
      expect(p.zone).toBe(CLEAR_OF_PLATFORMS);
      expect(p.cy, t.id).toBeGreaterThan(CLEAR_OF_PLATFORMS.top);
      expect(p.cy, t.id).toBeLessThan(1 - CLEAR_OF_PLATFORMS.bottom);
    }
  });
  it("a placed box, or another shape, keeps the template's own margins", () => {
    const t = resolveTemplate({ templateId: "first-pop" });
    expect(placementFor(t, { width: 1080, height: 1350 }).zone).toBe(t.safeZone);
    const moved = resolveTemplate({ templateId: "first-pop", box: { cx: 0.5, cy: 0.7, w: 0.8 } });
    expect(placementFor(moved)).toMatchObject({ cx: 0.5, cy: 0.7, w: 0.8, zone: moved.safeZone });
  });
});

describe("bundled faces", () => {
  const dir = join(__dirname, "../fonts");
  it("every caption font has an extended Latin file, and there is one emoji face", () => {
    for (const f of FONT_FILES) expect(existsSync(join(dir, extFile(f))), extFile(f)).toBe(true);
    expect(existsSync(join(dir, EMOJI_FONT.file))).toBe(true);
  });
  it("the canvas font list names them before any system fallback", () => {
    expect(cssFont("anton", 400, 50)).toContain('"RW Anton 400", "RW Anton 400 Ext", "Inter Ext", "Inter Viet", "Noto Sans Arabic", "Noto Sans Hebrew", "Reelwright Emoji", ');
    expect(cssFont("inter", 600, 50)).toContain('"RW Inter 600", "RW Inter 600 Ext", "Inter Ext", "Inter Viet", "Noto Sans Arabic", "Noto Sans Hebrew", "Reelwright Emoji", ');
    for (const f of FALLBACK_FONTS) expect(existsSync(join(dir, f.file)), f.file).toBe(true);
  });
  it("knows which text needs the emoji face", () => {
    expect(["fire 🔥", "🇰🇪", "1️⃣", "ok 👍🏾"].map(hasEmoji)).toEqual([true, true, true, true]);
    expect(["plain 123 #1", "Reelwright™ © 2026", "ĩũšłŋ"].map(hasEmoji)).toEqual([false, false, false]);
  });
});

describe("a chosen word colour against a brand's outline", () => {
  const spoken = (activeColor: string, outline?: string) => resolveTemplate({ templateId: "first-pop", activeColor, ...(outline ? { brand: { colors: { outline } } } : {}) }).activeWord.fill;
  it("is used when it can be read, and left out when it cannot", () => {
    expect(spoken("#5ab0ff")).toBe("#5ab0ff");
    expect(spoken("#ffd60a", "#ffffff")).not.toBe("#ffd60a");
    expect(spoken("#ffd60a", "#000000")).toBe("#ffd60a");
  });
});
