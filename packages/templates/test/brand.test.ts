import { describe, expect, it } from "vitest";
import { TEMPLATES, highlightColor, resolveTemplate, styleForRatio, validateTemplate } from "../src";

const brand = { font: "anton", colors: { text: "#eeeeee", accent: "#ff0066", outline: "#001122", panel: "#334455" } };

describe("one brand on all eight templates", () => {
  for (const t of TEMPLATES) {
    it(t.name, () => {
      const r = resolveTemplate({ templateId: t.id, brand });
      expect(validateTemplate(r)).toEqual([]);
      expect([r.font.family, r.fill, r.stroke]).toEqual(["anton", "#eeeeee", "#001122"]);
      expect(r.box.fill).toBe("#334455" + t.box.fill.slice(7));
      if (t.activeWord.mode === "color") expect(r.activeWord.fill).toBe("#ff0066");
      if (t.activeWord.mode === "box") expect([r.activeWord.boxFill, r.activeWord.fill]).toEqual(["#ff0066", "#000000"]);
      expect(r.emphasis!.fill).toBe("#ff0066");
      // The built-in itself is untouched.
      expect(resolveTemplate({ templateId: t.id }).emphasis!.fill).toBe(highlightColor(t));
      expect(resolveTemplate({ templateId: t.id }).fill).toBe(t.fill);
    });
  }
  it("ignores odd values and keeps the highlight switched off", () => {
    const t = TEMPLATES[0]!;
    const r = resolveTemplate({ templateId: t.id, highlight: false, brand: { font: "nope", colors: { text: "red", accent: "#ff0066" } } });
    expect([r.font.family, r.fill, r.emphasis!.fill]).toEqual([t.font.family, t.fill, null]);
    expect(resolveTemplate(styleForRatio({ templateId: t.id }, "4:5")).fill).toBe(t.fill);
  });
});
