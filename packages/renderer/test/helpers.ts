import { resolveTemplate, type Template } from "@reelwright/templates";
import type { Ctx2D, Measure, RenderCaption } from "../src";

/** Fixed-width "font": 40 px per character at 100 px, so wrapping is exact and easy to read. */
export const mono: Measure = (t, px) => [...t].length * px * 0.4;
export const size = { width: 1000, height: 2000 };

/** A plain template with round numbers, for layout tests. */
export const plain: Template = {
  ...resolveTemplate({ templateId: "subtitle" }),
  id: "test",
  font: { family: "inter", weight: 600, px: 100, minPx: 20 },
  lineHeight: 1.2,
  strokePx: 0,
  box: { enabled: false, fill: "#000000", padX: 0, padY: 0, radius: 0 },
  // A box the user placed (it has a centerXRatio), so the template's own safe zone applies, not the default's clear one.
  position: { centerXRatio: 0.5, centerYRatio: 0.5, maxWidthRatio: 0.8 },
  clearCenterYRatio: 0.5,
  safeZone: { top: 0.1, bottom: 0.1, left: 0.05, right: 0.05 },
  text: { case: "as_typed", punctuation: "keep" },
  animation: { kind: "none", durationMs: 0 },
};

export const tpl = (id: string, text: Partial<Template["text"]> = {}): Template => {
  const t = resolveTemplate({ templateId: id });
  return { ...t, text: { ...t.text, ...text } };
};

/** words: [text, start, end] triples on the timeline. */
export const cap = (words: Array<[string, number, number]>): RenderCaption => ({
  words: words.map(([text, start, end]) => ({ text, start, end })),
  start: words[0]![1],
  end: words.at(-1)![2],
});

export interface Call { op: string; arg?: string; fill?: unknown; stroke?: unknown; alpha?: number; lineWidth?: number }

/** A fake canvas context that records what is drawn with which colour. */
export function recorder() {
  const calls: Call[] = [];
  const ctx: Ctx2D = {
    font: "", fillStyle: "", strokeStyle: "", lineWidth: 0, lineJoin: "", textAlign: "", textBaseline: "", globalAlpha: 1,
    save: () => { calls.push({ op: "save" }); },
    restore: () => { calls.push({ op: "restore" }); },
    translate: (x, y) => { calls.push({ op: "translate", arg: `${x.toFixed(1)},${y.toFixed(1)}` }); },
    scale: (x) => { calls.push({ op: "scale", arg: x.toFixed(3) }); },
    rotate: (a) => { calls.push({ op: "rotate", arg: a.toFixed(3) }); },
    transform: (a, b, c) => { calls.push({ op: "transform", arg: `${a},${b},${c}` }); },
    clearRect: (x, y, w, h) => { calls.push({ op: "clear", arg: `${x},${y},${w},${h}` }); },
    beginPath: () => { calls.push({ op: "beginPath" }); },
    moveTo: () => {},
    arcTo: () => {},
    closePath: () => {},
    fill: () => { calls.push({ op: "fillShape", fill: ctx.fillStyle, alpha: ctx.globalAlpha }); },
    fillText: (t) => { calls.push({ op: "fillText", arg: t, fill: ctx.fillStyle, alpha: ctx.globalAlpha }); },
    strokeText: (t) => { calls.push({ op: "strokeText", arg: t, stroke: ctx.strokeStyle, lineWidth: ctx.lineWidth, alpha: ctx.globalAlpha }); },
    measureText: (t) => ({ width: [...t].length * 30 }),
  };
  return { ctx, calls };
}
