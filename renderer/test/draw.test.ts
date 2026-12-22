import { describe, expect, it } from "vitest";
import { OUTPUT_SIZE, cssColor, drawCaption, paintKey } from "../src";
import { cap, recorder, tpl } from "./helpers";

const FRAME = OUTPUT_SIZE;
const sentence = cap([["Hello,", 1000, 1300], ["brave", 1300, 1600], ["world.", 1600, 2000]]);

describe("cssColor", () => {
  it("turns #rrggbb and #rrggbbaa into rgba()", () => {
    expect(cssColor("#ffd60a")).toBe("rgba(255,214,10,1)");
    expect(cssColor("#000000b3")).toBe("rgba(0,0,0,0.702)");
    expect(cssColor("#FFFFFF00")).toBe("rgba(255,255,255,0)");
  });
});

describe("drawCaption (recorded calls)", () => {
  it("clears the whole frame first and restores what it saved", () => {
    const { ctx, calls } = recorder();
    drawCaption(ctx, sentence, FRAME, tpl("subtitle"), 1100);
    expect(calls[0]).toEqual({ op: "clear", arg: `0,0,${FRAME.width},${FRAME.height}` });
    expect(calls.filter((c) => c.op === "save")).toHaveLength(calls.filter((c) => c.op === "restore").length);
    expect(calls.at(-1)!.op).toBe("restore");
  });
  it("null clears and draws nothing", () => {
    const { ctx, calls } = recorder();
    drawCaption(ctx, null, FRAME, tpl("first-pop"));
    expect(calls).toEqual([{ op: "clear", arg: `0,0,${FRAME.width},${FRAME.height}` }]);
  });
  it("a caption whose words all vanish (only punctuation) draws only the clear", () => {
    const { ctx, calls } = recorder();
    drawCaption(ctx, cap([["…", 0, 100], ["—", 100, 200]]), FRAME, tpl("first-pop"), 0);
    expect(calls.map((c) => c.op)).toEqual(["clear"]);
  });
  it("outlines each word under its fill when the template has an outline, and not otherwise", () => {
    const a = recorder();
    drawCaption(a.ctx, sentence, FRAME, tpl("first-pop"), 1100);
    const texts = a.calls.filter((c) => c.op === "strokeText" || c.op === "fillText");
    expect(texts.map((c) => `${c.op}:${c.arg}`)).toEqual(["strokeText:HELLO", "fillText:HELLO", "strokeText:BRAVE", "fillText:BRAVE", "strokeText:WORLD", "fillText:WORLD"]);
    const b = recorder();
    drawCaption(b.ctx, sentence, FRAME, tpl("subtitle"), 1100);
    expect(b.calls.some((c) => c.op === "strokeText")).toBe(false);
  });
  it("shows case and punctuation as the template says, without touching the caption itself", () => {
    const before = JSON.stringify(sentence);
    const keep = recorder();
    drawCaption(keep.ctx, sentence, FRAME, tpl("subtitle"), 1100);
    expect(keep.calls.filter((c) => c.op === "fillText").map((c) => c.arg)).toEqual(["Hello,", "brave", "world."]);
    const upperStrip = recorder();
    drawCaption(upperStrip.ctx, sentence, FRAME, tpl("subtitle", { case: "upper", punctuation: "strip" }), 1100);
    expect(upperStrip.calls.filter((c) => c.op === "fillText").map((c) => c.arg)).toEqual(["HELLO", "BRAVE", "WORLD"]);
    const trim = recorder();
    drawCaption(trim.ctx, sentence, FRAME, tpl("subtitle", { punctuation: "trim_end", case: "lower" }), 1100);
    expect(trim.calls.filter((c) => c.op === "fillText").map((c) => c.arg)).toEqual(["hello,", "brave", "world"]);
    expect(JSON.stringify(sentence)).toBe(before);
  });
  it("colours only the word being spoken (colour mode)", () => {
    const fills = (t: number) => {
      const { ctx, calls } = recorder();
      drawCaption(ctx, sentence, FRAME, tpl("first-pop"), t);
      return calls.filter((c) => c.op === "fillText").map((c) => c.fill);
    };
    const white = "rgba(255,255,255,1)";
    const yellow = "rgba(255,214,10,1)";
    expect(fills(1100)).toEqual([yellow, white, white]);
    expect(fills(1400)).toEqual([white, yellow, white]);
    expect(fills(1999)).toEqual([white, white, yellow]);
  });
  it("draws a box behind the word being spoken (box mode) and not behind the others", () => {
    const { ctx, calls } = recorder();
    drawCaption(ctx, sentence, FRAME, tpl("boxed-word"), 1400);
    const shapes = calls.filter((c) => c.op === "fillShape");
    expect(shapes).toHaveLength(1);
    expect(shapes[0]!.fill).toBe("rgba(124,58,237,1)");
    // The box is painted before the text of its word, and the boxed word has no outline.
    const order = calls.map((c) => c.op === "fillShape" ? "box" : `${c.op}:${c.arg ?? ""}`).filter((s) => s === "box" || s.startsWith("strokeText") || s.startsWith("fillText"));
    expect(order).toEqual(["strokeText:Hello", "fillText:Hello", "box", "fillText:brave", "strokeText:world", "fillText:world"]);
  });
  it("no highlight at all when the template has none, even though a word is being spoken", () => {
    const { ctx, calls } = recorder();
    drawCaption(ctx, sentence, FRAME, tpl("subtitle"), 1400);
    expect(new Set(calls.filter((c) => c.op === "fillText").map((c) => c.fill))).toEqual(new Set(["rgba(255,255,255,1)"]));
  });
  it("a caption box is painted first, before any text", () => {
    const { ctx, calls } = recorder();
    drawCaption(ctx, sentence, FRAME, tpl("subtitle"), 1100);
    const ops = calls.map((c) => c.op);
    expect(ops.indexOf("fillShape")).toBeGreaterThan(-1);
    expect(ops.indexOf("fillShape")).toBeLessThan(ops.indexOf("fillText"));
    expect(calls.find((c) => c.op === "fillShape")!.fill).toBe("rgba(0,0,0,0.702)");
  });
  it("pop: starts invisible and small, then settles fully drawn at normal size", () => {
    const start = recorder();
    drawCaption(start.ctx, sentence, FRAME, tpl("first-pop"), 1000);
    expect(start.calls.find((c) => c.op === "fillText")!.alpha).toBe(0);
    expect(start.calls.some((c) => c.op === "scale")).toBe(true);
    const later = recorder();
    drawCaption(later.ctx, sentence, FRAME, tpl("first-pop"), 1000 + 140);
    expect(later.calls.find((c) => c.op === "fillText")!.alpha).toBe(1);
    expect(later.calls.some((c) => c.op === "scale")).toBe(false);
  });
  it("a template without animation never changes alpha or scale", () => {
    const { ctx, calls } = recorder();
    drawCaption(ctx, sentence, FRAME, tpl("boxed-word"), 1000);
    expect(calls.some((c) => c.op === "scale" || c.op === "translate")).toBe(false);
    expect(new Set(calls.filter((c) => c.op === "fillText").map((c) => c.alpha))).toEqual(new Set([1]));
  });
});

describe("paintKey", () => {
  const t = tpl("first-pop");
  it("is empty for no caption", () => expect(paintKey(null, t, 0)).toBe(""));
  it("changes when the spoken word changes, not while it stays the same", () => {
    expect(paintKey(sentence, t, 1200)).toBe(paintKey(sentence, t, 1250));
    expect(paintKey(sentence, t, 1200)).not.toBe(paintKey(sentence, t, 1350));
  });
  it("changes every frame while the animation runs and then stays put", () => {
    expect(paintKey(sentence, t, 1000)).not.toBe(paintKey(sentence, t, 1032));
    expect(paintKey(sentence, t, 1200)).toBe(paintKey(sentence, t, 1210));
  });
  it("does not change with time at all for a template with no animation and no active word", () => {
    const s = tpl("subtitle");
    expect(paintKey(sentence, s, 1000)).toBe(paintKey(sentence, s, 1900));
  });
  it("changes with the template, the case choice, the punctuation choice and the words", () => {
    const keys = [
      paintKey(sentence, tpl("subtitle"), 1500),
      paintKey(sentence, tpl("boxed-word"), 1500),
      paintKey(sentence, tpl("subtitle", { case: "upper" }), 1500),
      paintKey(sentence, tpl("subtitle", { punctuation: "strip" }), 1500),
      paintKey(cap([["Hello,", 1000, 1300], ["there", 1300, 1600], ["world.", 1600, 2000]]), tpl("subtitle"), 1500),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
});
