import { createHash } from "node:crypto";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { OUTPUT_SIZE, layoutCaption, paintKey, visualOrder } from "../src";
import { drawFrame, registerFonts } from "../src/node";
import { resolveTemplate } from "@reelwright/templates";

beforeAll(() => registerFonts(join(__dirname, "../../templates/fonts")));

const words = [{ start: 0, end: 2000, words: [{ text: "Hello", start: 0, end: 500 }, { text: "brave", start: 500, end: 1000 }, { text: "world", start: 1000, end: 2000 }] }];
const picture = (custom: object, ms = 700): string => createHash("sha256").update(drawFrame(words, { templateId: "subtitle", custom }, ms).rgba).digest("hex");

describe("every setting changes the exported picture", () => {
  it.each([
    { font: "lobster" }, { weight: 800 }, { weight: 400 }, { size: 120 }, { italic: true }, { underline: true }, { textColor: "#ff0000" },
    { strokeColor: "#ff0000", strokeWidth: 12 }, { shadow: true }, { box: true, boxColor: "#ff0000" }, { rotation: 15 }, { letterSpacing: 10 },
    { align: "left", size: 120 }, { wordStyle: "box" }, { wordStyle: "color" },
  ])("%o", (custom) => { expect(picture(custom)).not.toBe(picture({})); });

  it("thicker and thinner really differ", () => { expect(picture({ font: "montserrat", weight: 400 })).not.toBe(picture({ font: "montserrat", weight: 900 })); });
  it("word by word shows the words spoken so far", () => {
    expect(picture({ animation: "reveal" }, 100)).not.toBe(picture({ animation: "reveal" }, 1500));
    const t = resolveTemplate({ custom: { animation: "reveal", wordStyle: "none" } });
    expect(paintKey(words[0]!, t, 100)).not.toBe(paintKey(words[0]!, t, 600));
  });
});

describe("a turned caption stays on screen", () => {
  it.each([0, 20, 45, 90, -135, 180])("at %i degrees", (rotation) => {
    const t = resolveTemplate({ custom: { rotation, size: 150 }, box: { cx: 0.95, cy: 0.95, w: 0.9 } });
    const l = layoutCaption((s, px) => s.length * px * 0.6, ["a", "rather", "long", "caption", "indeed"], OUTPUT_SIZE, t);
    expect(l.block.left).toBeGreaterThanOrEqual(-0.5);
    expect(l.block.top).toBeGreaterThanOrEqual(-0.5);
    expect(l.block.right).toBeLessThanOrEqual(OUTPUT_SIZE.width + 0.5);
    expect(l.block.bottom).toBeLessThanOrEqual(OUTPUT_SIZE.height + 0.5);
  });
});

describe("right-to-left captions", () => {
  const order = (texts: string[], rtl: boolean) => visualOrder(texts.map((text) => ({ text })), rtl).map((w) => w.text);
  it("reads from the right", () => {
    expect(order(["אחת", "שתיים", "שלוש"], true)).toEqual(["שלוש", "שתיים", "אחת"]);
    expect(order(["one", "two"], false)).toEqual(["one", "two"]);
  });
  it("keeps the order inside a run going the other way", () => {
    expect(order(["אחת", "New", "York", "שתיים"], true)).toEqual(["שתיים", "New", "York", "אחת"]);
    expect(order(["say", "אחת", "שתיים", "now"], false)).toEqual(["say", "שתיים", "אחת", "now"]);
  });
  it("places the first word of a Hebrew line furthest right, through the real layout", () => {
    const l = layoutCaption((s, px) => s.length * px * 0.6, ["אחת", "שתיים"], OUTPUT_SIZE, resolveTemplate({}));
    const [first] = l.lines[0]!.words;
    expect(first!.index).toBe(1);
  });
});
