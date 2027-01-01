import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FONT_FILES, TEMPLATES, cssFont, fontFileFor, isColor, validateTemplate, templateById, type Template } from "../src";

const clone = (t: Template): Record<string, unknown> => JSON.parse(JSON.stringify(t));
const set = (t: Record<string, unknown>, path: string, value: unknown) => {
  const keys = path.split(".");
  let o = t;
  for (const k of keys.slice(0, -1)) o = o[k] as Record<string, unknown>;
  o[keys.at(-1)!] = value;
  return t;
};

describe("the built-in templates", () => {
  it("are the eight of SPEC 7, with unique ids and names (Session 13 added the last five)", () => {
    expect(TEMPLATES.map((t) => t.name)).toEqual(["First Pop Highlight", "Boxed Word", "Subtitle", "Impact Stack", "Editorial Serif", "Lime Bar", "Typewriter", "Hand Marker"]);
    expect(TEMPLATES.map((t) => t.id)).toEqual(["first-pop", "boxed-word", "subtitle", "impact-stack", "editorial-serif", "lime-bar", "typewriter", "hand-marker"]);
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(8);
    expect(new Set(TEMPLATES.map((t) => t.name)).size).toBe(8);
  });
  it("the first three are exactly as Session 7 shipped them (saved projects must not change look)", () => {
    const first = TEMPLATES.slice(0, 3);
    expect(first.map((t) => [t.font.family, t.font.px, t.fill, t.limits.maxWords, t.limits.maxChars, t.position.centerYRatio])).toEqual([
      ["montserrat", 84, "#ffffff", 4, 24, 0.62], ["poppins", 80, "#ffffff", 5, 28, 0.64], ["inter", 54, "#ffffff", 7, 32, 0.72],
    ]);
  });
  // WCAG relative luminance and contrast. What matters is that every text colour can be told from what it sits on:
  // the outline for an outlined template, the panel for a boxed one, the highlight for a highlighted word.
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  };
  const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
  for (const t of TEMPLATES) {
    it(`${t.name}: the text can be told from what is behind it (contrast of at least 4.5)`, () => {
      const behind = t.box.enabled ? t.box.fill : t.strokePx > 0 ? t.stroke : null;
      expect(behind, "a template needs an outline or a box").not.toBeNull();
      expect(contrast(t.fill, behind!.slice(0, 7))).toBeGreaterThanOrEqual(4.5);
      if (t.activeWord.mode === "color") expect(contrast(t.activeWord.fill, behind!.slice(0, 7))).toBeGreaterThanOrEqual(4.5);
      if (t.activeWord.mode === "box") {
        expect(contrast(t.activeWord.fill, t.activeWord.boxFill)).toBeGreaterThanOrEqual(4.5);
        // the highlight itself must stand out from the plain text around it
        expect(contrast(t.activeWord.boxFill, behind!.slice(0, 7))).toBeGreaterThanOrEqual(3);
      }
    });
  }
  for (const t of TEMPLATES) {
    it(`${t.name} is valid`, () => expect(validateTemplate(t)).toEqual([]));
    it(`${t.name} cannot be changed by accident (frozen all the way down)`, () => {
      expect(Object.isFrozen(t)).toBe(true);
      expect(Object.isFrozen(t.font)).toBe(true);
      expect(Object.isFrozen(t.limits)).toBe(true);
    });
    it(`${t.name} keeps its caption box inside the screen even with a long caption`, () => {
      expect(t.safeZone.top + t.safeZone.bottom).toBeLessThan(0.5);
      expect(t.position.centerYRatio).toBeGreaterThan(t.safeZone.top);
      expect(t.position.centerYRatio).toBeLessThan(1 - t.safeZone.bottom);
    });
  }
  it("are all different from each other in the things a viewer sees", () => {
    const look = (t: Template) => JSON.stringify([t.font.family, t.text, t.activeWord.mode, t.box.enabled, t.animation.kind]);
    expect(new Set(TEMPLATES.map(look)).size).toBe(8);
    expect(new Set(TEMPLATES.map((t) => t.font.family)).size).toBe(8);
  });
  it("cover case, punctuation, safe zone, animation, box and active word between them (SPEC 7)", () => {
    expect(new Set(TEMPLATES.map((t) => t.text.case)).size).toBeGreaterThan(1);
    expect(new Set(TEMPLATES.map((t) => t.text.punctuation)).size).toBeGreaterThan(1);
    expect(TEMPLATES.some((t) => t.animation.kind !== "none")).toBe(true);
    expect(TEMPLATES.some((t) => t.box.enabled)).toBe(true);
    expect(new Set(TEMPLATES.map((t) => t.activeWord.mode))).toEqual(new Set(["color", "box", "none"]));
  });
  it("templateById finds them and nothing else", () => {
    expect(templateById("boxed-word")?.name).toBe("Boxed Word");
    expect(templateById("nope")).toBeUndefined();
    expect(templateById("__proto__")).toBeUndefined();
    expect(templateById(undefined)).toBeUndefined();
  });
});

describe("validateTemplate", () => {
  const good = () => clone(TEMPLATES[0]!);
  const bad: Array<[string, string, unknown, RegExp]> = [
    ["id", "id", "Has Spaces", /id must be/],
    ["name", "name", "", /name must be/],
    ["font family", "font.family", "comic-sans", /font\.family must be one of/],
    ["font size too small", "font.px", 5, /font\.px must be between/],
    ["font size not whole", "font.px", 80.5, /font\.px must be a whole number/],
    ["min size above size", "font.minPx", 120, /minPx must not be larger/],
    ["line height", "lineHeight", 5, /lineHeight must be between/],
    ["fill colour", "fill", "white", /fill must be a colour/],
    ["colour with wrong length", "stroke", "#fff", /stroke must be a colour/],
    ["stroke width", "strokePx", -1, /strokePx must be between/],
    ["box flag", "box.enabled", "yes", /box\.enabled must be true or false/],
    ["box padding", "box.padX", 500, /box\.padX must be between/],
    ["active mode", "activeWord.mode", "blink", /activeWord\.mode must be one of/],
    ["centre", "position.centerYRatio", 1.5, /centerYRatio must be between/],
    ["width ratio too narrow", "position.maxWidthRatio", 0.1, /maxWidthRatio must be between/],
    ["safe zone negative", "safeZone.top", -0.1, /safeZone\.top must be between/],
    ["case", "text.case", "shout", /text\.case must be one of/],
    ["punctuation", "text.punctuation", "some", /text\.punctuation must be one of/],
    ["max words zero", "limits.maxWords", 0, /maxWords must be between/],
    ["max words too many", "limits.maxWords", 40, /maxWords must be between/],
    ["max chars tiny", "limits.maxChars", 3, /maxChars must be between/],
    ["ideal above max", "limits.idealChars", 60, /idealChars must not be larger/],
    ["duration", "limits.maxDurationMs", 10, /maxDurationMs must be between/],
    ["animation kind", "animation.kind", "spin", /animation\.kind must be one of/],
    ["animation length", "animation.durationMs", 5000, /durationMs must be between/],
    ["NaN", "font.px", Number.NaN, /font\.px must be a number/],
  ];
  for (const [label, path, value, message] of bad) {
    it(`reports a bad ${label}`, () => {
      const errs = validateTemplate(set(good(), path, value));
      expect(errs.some((e) => message.test(e)), errs.join(" | ")).toBe(true);
    });
  }
  it("reports safe zones that leave too little room", () => {
    const tall = set(set(good(), "safeZone.top", 0.45), "safeZone.bottom", 0.45);
    expect(validateTemplate(tall).some((e) => /top \+ safeZone\.bottom leave too little room/.test(e))).toBe(true);
    const wide = set(set(good(), "safeZone.left", 0.35), "safeZone.right", 0.35);
    expect(validateTemplate(wide).some((e) => /left \+ safeZone\.right leave too little room/.test(e))).toBe(true);
  });
  it("reports a missing group and non-objects instead of throwing", () => {
    const t = good();
    delete t.limits;
    expect(validateTemplate(t)).toContain("limits is missing");
    for (const x of [null, undefined, 5, "t", []]) expect(validateTemplate(x)).toEqual(["template is not an object"]);
  });
  it("accepts 8-digit colours (with transparency)", () => {
    expect(validateTemplate(set(good(), "box.fill", "#00000080"))).toEqual([]);
    expect(isColor("#12345g")).toBe(false);
    expect(isColor("#AbCdEf")).toBe(true);
  });
});

describe("fonts", () => {
  const dir = join(__dirname, "../fonts");
  it("every listed font file is really there, with its licence", () => {
    for (const f of FONT_FILES) {
      expect(existsSync(join(dir, f.file)), f.file).toBe(true);
      expect(existsSync(join(dir, `${f.name.replace(/ /g, "")}-OFL.txt`)), `${f.name} licence`).toBe(true);
    }
  });
  it("every template's font resolves to a listed file of its own family", () => {
    for (const t of TEMPLATES) {
      const f = fontFileFor(t.font.family, t.font.weight);
      expect(f.id).toBe(t.font.family);
      expect(FONT_FILES).toContain(f);
    }
  });
  it("an odd weight snaps to the nearest weight we have", () => {
    expect(fontFileFor("montserrat", 100).weight).toBe(400);
    expect(fontFileFor("inter", 900).weight).toBe(800);
  });
  it("builds a canvas font value with the family and a fallback", () => {
    expect(cssFont("poppins", 700, 80)).toMatch(/^700 80px "RW Poppins 700", /u);
    expect(cssFont("poppins", 700, 80)).toContain("sans-serif");
  });
});
