"use client";
import { useEffect, useState } from "react";
import { ANIMATION_KINDS, ALIGN_MODES, ACTIVE_WORD_MODES, CUSTOM_RULES, FONT_CATEGORY, FONT_FAMILIES, fontFileFor, isUserFontId, normalizeCaptionStyle, withCustom, withoutCustom, type CaptionCustom, type CaptionStyleSetting, type AnyFontId, type CustomKey, type FontCategory, type FontFamilyId, type Template } from "@reelwright/templates";
import type { HistoryMerge } from "@reelwright/core";
import { ensureTemplateFont } from "../../lib/fonts";
import { fontStore } from "../../lib/user-fonts";

// Every setting of the captions' look, on top of the chosen template. What is shown is what is drawn (the resolved
// template); what is saved is only what the person changed.

type Change = { [K in CustomKey]?: CaptionCustom[K] | null };
interface Props {
  style: Record<string, unknown>;
  /** The template as it is drawn now, with brand and the person's own settings applied. */
  shown: Template;
  disabled: boolean;
  choose(next: CaptionStyleSetting, merge?: HistoryMerge): void;
  /** This styles a title on screen: there is no spoken word, and "Word by word" means nothing. */
  title?: string | undefined;
}

const CATEGORY_LABEL: Record<FontCategory, string> = { sans: "Clean", display: "Bold and titles", serif: "Serif", hand: "Handwritten", mono: "Typewriter" };
const WEIGHT_LABEL: Record<number, string> = { 400: "Regular", 500: "Medium", 600: "Semi-bold", 700: "Bold", 800: "Extra bold", 900: "Black" };
const ANIMATION_LABEL = { none: "None", pop: "Pop", fade: "Fade", slide: "Slide up", zoom: "Zoom in", reveal: "Word by word" } as const;
const WORD_LABEL = { none: "No change", color: "Change colour", box: "Box behind it" } as const;
const ALIGN_LABEL = { left: "Align left", center: "Align centre", right: "Align right" } as const;

const rgb = (c: string): string => c.slice(0, 7);
const opacityOf = (c: string): number => (c.length === 9 ? Math.round((parseInt(c.slice(7), 16) / 255) * 100) : 100);

export function StylePanel({ style, shown, disabled, choose, title }: Props) {
  // Two of these can be on the page at once, so their fields are named apart.
  const id = title === undefined ? "sty" : `title-${title}`;
  const custom = normalizeCaptionStyle(style).custom ?? {};
  /** A drag of a slider or a colour well is one undo step, not hundreds. */
  const set = (change: Change) => choose(withCustom(style, change), { key: `${id}-${Object.keys(change).join("-")}`, at: Date.now() });
  const mine = fontStore.useSeen().items;
  // An uploaded font is one file: it has no other thicknesses.
  const family = FONT_FAMILIES.find((f) => f.id === shown.font.family) ?? { weights: [400] as readonly number[] };
  const weight = fontFileFor(shown.font.family, shown.font.weight).weight;
  const heaviest = family.weights[family.weights.length - 1]!;
  const lightest = family.weights[0]!;
  const changed = Object.keys(custom).length > 0 || normalizeCaptionStyle(style).activeColor !== undefined;

  const slider = (key: CustomKey, label: string, value: number, step = 1, unit = "") => {
    const rule = CUSTOM_RULES[key];
    if (rule.kind !== "number") return null;
    return (
      <div className="field">
        <label htmlFor={`${id}-${key}`}>{label} <span className="muted">{Math.round(value * 100) / 100}{unit}</span></label>
        <input id={`${id}-${key}`} type="range" min={rule.range[0]} max={rule.range[1]} step={step} value={value} disabled={disabled} onChange={(e) => set({ [key]: Number(e.currentTarget.value) })} />
      </div>
    );
  };
  const colour = (key: CustomKey, label: string, value: string) => (
    <label className="colourfield">
      <input type="color" value={rgb(value)} disabled={disabled} onChange={(e) => set({ [key]: e.currentTarget.value })} />
      <span>{label}</span>
    </label>
  );
  const toggle = (label: string, on: boolean, change: () => void, unavailable = false) => (
    <button type="button" className="secondary" aria-pressed={on} disabled={disabled || unavailable} onClick={change}>{label}</button>
  );
  const pick = <T extends string>(key: CustomKey, label: string, value: T, of: readonly T[], names: Record<T, string>) => (
    <div className="field">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <select id={`${id}-${key}`} value={value} disabled={disabled} onChange={(e) => set({ [key]: e.currentTarget.value })}>
        {of.map((v) => <option key={v} value={v}>{names[v]}</option>)}
      </select>
    </div>
  );

  return (
    <div className="stylepanel">
      <details open>
        <summary>Font and text</summary>
        <div className="field">
          <label htmlFor={`${id}-font`}>Font</label>
          <select id={`${id}-font`} value={shown.font.family} disabled={disabled} onChange={(e) => set({ font: e.currentTarget.value as AnyFontId })}>
            {(Object.keys(CATEGORY_LABEL) as FontCategory[]).map((c) => (
              <optgroup key={c} label={CATEGORY_LABEL[c]}>
                {FONT_FAMILIES.filter((f) => FONT_CATEGORY[f.id] === c).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </optgroup>
            ))}
            {(mine.length > 0 || isUserFontId(shown.font.family)) && (
              <optgroup label="Your fonts">
                {mine.map((f) => <option key={f.id} value={`u:${f.id}`}>{f.name}</option>)}
                {isUserFontId(shown.font.family) && !mine.some((f) => `u:${f.id}` === shown.font.family) && <option value={shown.font.family}>A font of yours</option>}
              </optgroup>
            )}
          </select>
        </div>
        <FontGallery chosen={shown.font.family} disabled={disabled} onPick={(font) => set({ font })} />
        {family.weights.length > 1 && (
          <div className="field">
            <label htmlFor={`${id}-weight`}>Thickness</label>
            <select id={`${id}-weight`} value={weight} disabled={disabled} onChange={(e) => set({ weight: Number(e.currentTarget.value) })}>
              {family.weights.map((w) => <option key={w} value={w}>{WEIGHT_LABEL[w] ?? w}</option>)}
            </select>
          </div>
        )}
        <div className="row" role="group" aria-label="Text style">
          {toggle("Bold", weight >= 700 && weight === heaviest, () => set({ weight: weight === heaviest ? lightest : heaviest }), family.weights.length < 2)}
          {toggle("Italic", !!shown.italic, () => set({ italic: !shown.italic }))}
          {toggle("Underline", !!shown.underline, () => set({ underline: !shown.underline }))}
        </div>
        {slider("size", "Size", shown.font.px)}
        {slider("letterSpacing", "Letter spacing", shown.letterSpacing ?? 0, 0.5)}
        {slider("lineHeight", "Line spacing", shown.lineHeight, 0.05)}
        <div className="row" role="group" aria-label="Alignment">
          {ALIGN_MODES.map((a) => <span key={a}>{toggle(ALIGN_LABEL[a], (shown.align ?? "center") === a, () => set({ align: a }))}</span>)}
        </div>
        {slider("rotation", "Rotation", shown.rotation ?? 0, 1, "°")}
      </details>

      <details>
        <summary>Colours and outline</summary>
        <div className="row">
          {colour("textColor", "Text", shown.fill)}
          {title === undefined && shown.emphasis?.fill && colour("markColor", "Marked words", shown.emphasis.fill)}
          {colour("strokeColor", "Outline", shown.stroke)}
        </div>
        {slider("strokeWidth", "Outline thickness", shown.strokePx)}
      </details>

      <details>
        <summary>Shadow</summary>
        <div className="row">{toggle(shown.shadow ? "Shadow on" : "Shadow off", !!shown.shadow, () => set({ shadow: !shown.shadow }))}</div>
        {shown.shadow && <>
          <div className="row">{colour("shadowColor", "Shadow colour", shown.shadow.color)}</div>
          {slider("shadowBlur", "Softness (glow)", shown.shadow.blur)}
          {slider("shadowX", "Across", shown.shadow.x)}
          {slider("shadowY", "Down", shown.shadow.y)}
        </>}
      </details>

      <details>
        <summary>Background box</summary>
        <div className="row">{toggle(shown.box.enabled ? "Box on" : "Box off", shown.box.enabled, () => set({ box: !shown.box.enabled }))}</div>
        {shown.box.enabled && <>
          <div className="row">{colour("boxColor", "Box colour", shown.box.fill)}</div>
          {slider("boxOpacity", "Opacity", opacityOf(shown.box.fill), 1, "%")}
          {slider("boxPadX", "Space at the sides", shown.box.padX)}
          {slider("boxPadY", "Space above and below", shown.box.padY)}
          {slider("boxRadius", "Round corners", shown.box.radius)}
        </>}
      </details>

      <details>
        <summary>Movement</summary>
        {title === undefined && pick("wordStyle", "The word being spoken", shown.activeWord.mode, ACTIVE_WORD_MODES, WORD_LABEL)}
        {pick("animation", title === undefined ? "How a caption appears" : "How it appears", shown.animation.kind, title === undefined ? ANIMATION_KINDS : ANIMATION_KINDS.filter((k) => k !== "reveal"), ANIMATION_LABEL)}
        {shown.animation.kind !== "none" && shown.animation.kind !== "reveal" && slider("animationMs", "Entrance length", shown.animation.durationMs, 10, " ms")}
      </details>

      <button type="button" className="secondary" disabled={disabled || !changed} onClick={() => choose(withoutCustom(style))}>Reset to the template</button>
    </div>
  );
}

/** Each name in its own font. The fonts are fetched only when this is opened. */
function FontGallery({ chosen, disabled, onPick }: { chosen: AnyFontId; disabled: boolean; onPick(id: FontFamilyId): void }) {
  const [open, setOpen] = useState(false);
  const [, setLoaded] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    for (const f of FONT_FAMILIES) {
      const face = fontFileFor(f.id, 700);
      void ensureTemplateFont({ font: { family: f.id, weight: face.weight } } as Template).then(() => { if (live) setLoaded((n) => n + 1); });
    }
    return () => { live = false; };
  }, [open]);
  return (
    <details className="fontgallery" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>See the fonts</summary>
      {open && (
        <div className="fontgrid">
          {FONT_FAMILIES.map((f) => {
            const face = fontFileFor(f.id, 700);
            return <button type="button" key={f.id} className="secondary" aria-pressed={chosen === f.id} disabled={disabled} style={{ fontFamily: `"${face.family}", ${face.fallback}`, fontWeight: face.weight }} onClick={() => onPick(f.id)}>{f.name}</button>;
          })}
        </div>
      )}
    </details>
  );
}
