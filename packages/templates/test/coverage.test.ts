import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EMOJI_FONT, FALLBACK_FONTS, FONT_FILES, extFile, missingLetters } from "../src";
// @ts-expect-error a plain script without types
import { coverageSource } from "../scripts/font-coverage.mjs";

describe("letters the bundled fonts can draw", () => {
  it("the table matches the font files (run scripts/font-coverage.mjs after changing one)", () => {
    const built = coverageSource(join(__dirname, "../fonts"), { FONT_FILES, FALLBACK_FONTS, EMOJI_FONT, extFile }) as string;
    expect(readFileSync(join(__dirname, "../src/coverage.ts"), "utf8")).toBe(built);
  });
  it("English, Swahili, accented Latin, Vietnamese and emoji are covered by every family", () => {
    for (const f of FONT_FILES) expect(missingLetters(["Habari ya asubuhi! ng\u2019ombe $5 … “ok” ĩ ũ š ł ŋ ₦ ẹ ọ Ấ", "🔥 👨‍👩‍👧 🇰🇪 1️⃣", "e\u0301"], f.id), f.id).toEqual([]);
  });
  it("other scripts are named, each letter once", () => {
    expect(missingLetters(["ok 你好 你", "Привет"], "inter")).toEqual(["你", "好", "П", "р", "и", "в", "е", "т"]);
    expect(missingLetters(["ሰላም"], "montserrat")).toEqual(["ሰ", "ላ", "ም"]);
  });
});
