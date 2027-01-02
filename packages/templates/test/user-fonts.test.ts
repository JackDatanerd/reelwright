import { describe, expect, it } from "vitest";
import { cssFont, missingLetters, resolveTemplate, userFontsIn } from "../src";

const ID = "11111111-1111-4111-8111-111111111111";
const style = { templateId: "subtitle", custom: { font: `u:${ID}`, weight: 900 } };

describe("uploaded fonts in a style", () => {
  it("are kept, drawn at one weight with a bundled face behind them, and listed for the export", () => {
    const t = resolveTemplate(style);
    expect(t.font.family).toBe(`u:${ID}`);
    expect(cssFont(t.font.family, t.font.weight, 80)).toContain(`400 80px "RW User ${ID}", "RW User ${ID} Ext", "RW Inter 600"`);
    expect(userFontsIn([style, { custom: { font: "inter" } }, style, null])).toEqual([ID]);
    expect(missingLetters(["abc ŋ"], t.font.family)).toEqual([]);
  });
  it("are not taken from an id of the wrong shape", () => {
    expect(resolveTemplate({ templateId: "subtitle", custom: { font: "u:../../x" } }).font.family).not.toContain("u:");
  });
});
