import { describe, expect, it } from "vitest";
import { FONT_FAMILIES, FONT_FILES, TEMPLATES, looksSame, normalizeCaptionStyle, resolveTemplate, sameStyle, validateTemplate, withActiveColor, withCustom, withTemplate, withoutCustom } from "../src";

describe("the person's own caption settings", () => {
  it("are applied on top of the template and the brand", () => {
    const style = { templateId: "subtitle", brand: { font: "poppins", colors: { text: "#112233" } }, custom: { font: "lobster", size: 120, textColor: "#FF0000", italic: true, underline: true, rotation: -8, letterSpacing: 4, align: "left", box: true, boxColor: "#000000", boxOpacity: 50 } };
    const t = resolveTemplate(style);
    expect([t.font.family, t.font.px, t.fill, t.italic, t.underline, t.rotation, t.letterSpacing, t.align]).toEqual(["lobster", 120, "#ff0000", true, true, -8, 4, "left"]);
    expect([t.box.enabled, t.box.fill]).toEqual([true, "#00000080"]);
  });
  it("drops an odd value on its own and keeps the rest", () => {
    expect(normalizeCaptionStyle({ custom: { size: 9000, font: "comic", textColor: "red", italic: "yes", rotation: 12, nonsense: 1 } }).custom).toEqual({ rotation: 12 });
  });
  it("can be set, put back one at a time, and reset together; a template switch keeps them", () => {
    let s = withCustom({}, { size: 90, italic: true });
    expect(s.custom).toEqual({ size: 90, italic: true });
    expect(sameStyle(s, withCustom(s, { size: 91 }))).toBe(false);
    s = withCustom(s, { size: null });
    expect(s.custom).toEqual({ italic: true });
    expect(withTemplate(s, "boxed-word").custom).toEqual({ italic: true });
    expect(withoutCustom(withActiveColor(s, "#ff0000"))).toEqual({ templateId: "subtitle" });
    expect(withCustom(s, { italic: null }).custom).toBeUndefined();
  });
  it("leaves the built-in templates as they were when nothing is set", () => {
    for (const t of TEMPLATES) {
      const r = resolveTemplate({ templateId: t.id });
      expect(r.fill).toBe(t.fill);
      expect(r.font).toEqual(t.font);
      expect(r.italic ?? r.shadow ?? r.rotation).toBeUndefined();
      expect(validateTemplate(t)).toEqual([]);
    }
  });
});

describe("the spoken word stays visible", () => {
  it("ignores a swatch equal to text the person did not choose (white on white text)", () => {
    for (const t of TEMPLATES.filter((x) => x.activeWord.mode === "color")) {
      const r = resolveTemplate({ templateId: t.id, activeColor: t.fill.slice(0, 7) });
      expect(looksSame(r.activeWord.fill, r.fill), t.id).toBe(false);
    }
  });
  it("moves the template's accent out of the way of a text colour that equals it", () => {
    for (const t of TEMPLATES.filter((x) => x.activeWord.mode === "color")) {
      const r = resolveTemplate({ templateId: t.id, custom: { textColor: t.activeWord.fill.slice(0, 7) } });
      expect(looksSame(r.activeWord.fill, r.fill), t.id).toBe(false);
    }
  });
  it("gives the spoken word's box a colour that shows on the caption's own box", () => {
    const r = resolveTemplate({ templateId: "subtitle", custom: { box: true, boxColor: "#ffffff", textColor: "#111111", wordStyle: "box" } });
    expect(looksSame(r.activeWord.boxFill, r.box.fill.slice(0, 7))).toBe(false);
    expect(looksSame(r.activeWord.boxFill, r.fill)).toBe(false);
  });
  it("does what the person says when they choose both", () => {
    expect(resolveTemplate({ templateId: "first-pop", activeColor: "#00ff00", custom: { textColor: "#00ff00" } }).activeWord.fill).toBe("#00ff00");
  });
});

describe("fonts", () => {
  it("offers many families, each weight under a name of its own", () => {
    expect(FONT_FAMILIES.length).toBeGreaterThanOrEqual(55);
    expect(new Set(FONT_FILES.map((f) => f.family)).size).toBe(FONT_FILES.length);
  });
});
