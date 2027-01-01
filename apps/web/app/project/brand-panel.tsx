"use client";
import { useEffect, useRef, useState } from "react";
import { BRAND_LIMITS, endCardSpec, type Brand, type BrandChange, type BrandColors, type Project } from "@reelwright/core";
import { FONT_FAMILIES, hasEmoji, resolveTemplate, type FontFamilyId } from "@reelwright/templates";
import { drawEndCard, type EndCardCtx } from "@reelwright/renderer";
import { forgetBrand, logoFromFile, saveBrand, savedBrand } from "../../lib/brand";
import { supabase } from "../../lib/supabase";
import { ensureEmojiFont, ensureTemplateFont } from "../../lib/fonts";

const COLORS: ReadonlyArray<{ key: keyof BrandColors; label: string; start: string }> = [
  { key: "text", label: "Text", start: "#ffffff" },
  { key: "accent", label: "Accent", start: "#c8f53c" },
  { key: "outline", label: "Outline", start: "#000000" },
  { key: "panel", label: "Panel", start: "#0b0b0b" },
];

/** A colour picker that reports the colour when it is chosen, not on every step of the drag (each report is an undo step). */
function Swatch({ label, value, disabled, onPick }: { label: string; value: string; disabled: boolean; onPick: (v: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.value = value;
    const done = () => pick.current(el.value);
    el.addEventListener("change", done);
    return () => el.removeEventListener("change", done);
  }, [value]);
  return <input ref={ref} type="color" aria-label={`${label} colour`} defaultValue={value} disabled={disabled} />;
}

function EndCardStill({ brand, width, height }: { brand: Brand; width: number; height: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const card = endCardSpec(brand);
  const key = JSON.stringify(card);
  useEffect(() => {
    let live = true;
    if (!card) return;
    const base = resolveTemplate({});
    const paint = (logo: HTMLImageElement | null) => {
      const ctx = live ? canvas.current?.getContext("2d") : null;
      if (ctx) drawEndCard(ctx as unknown as EndCardCtx, card, { width, height }, logo);
    };
    void Promise.all([
      ensureTemplateFont({ ...base, font: { ...base.font, family: card.font as FontFamilyId, weight: 700 } }),
      hasEmoji(key) ? ensureEmojiFont() : true,
    ]).then(() => {
      if (!card.logo) return paint(null);
      const image = new Image();
      image.onload = () => paint(image);
      image.src = card.logo;
    });
    return () => { live = false; };
    // `key` says when the card changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, width, height]);
  return <canvas ref={canvas} width={width} height={height} className="end-card-still" data-testid="end-card" role="img" aria-label="End card" />;
}

export interface BrandPanelProps {
  project: Project;
  disabled: boolean;
  size: { width: number; height: number };
  change: (c: BrandChange) => void;
}

export function BrandPanel({ project, disabled, size, change }: BrandPanelProps) {
  const brand = project.brand ?? {};
  const [problem, setProblem] = useState("");
  const [said, setSaid] = useState("");
  const [kept, setKept] = useState<Brand | null>(null);
  const [owner, setOwner] = useState("");
  useEffect(() => {
    let live = true;
    setKept(savedBrand());
    void supabase().auth.getSession().then(({ data }) => {
      const id = data.session?.user.id;
      if (live && id) { setOwner(id); setKept(savedBrand(id)); }
    }, () => {});
    return () => { live = false; };
  }, []);
  const card = brand.endCard;
  const setColor = (key: keyof BrandColors, value: string | undefined) => {
    const colors: BrandColors = { ...brand.colors };
    if (value === undefined) delete colors[key];
    else colors[key] = value;
    change({ colors: Object.keys(colors).length ? colors : undefined });
  };
  const setLine = (i: number, text: string) => {
    if (!card) return;
    const lines = [card.lines[0] ?? "", card.lines[1] ?? ""];
    lines[i] = text;
    change({ endCard: { ...card, lines } });
  };
  const upload = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    setProblem("");
    const logo = await logoFromFile(file);
    if (logo) change({ logo });
    else setProblem("That picture could not be used. Use a PNG, JPEG or WebP under 5 MB.");
  };

  return (
    <section aria-label="Brand" className="brand-panel">
      <h2>Brand</h2>
      <p className="muted">These replace the matching parts of whichever caption template is chosen.</p>
      {COLORS.map((c) => (
        <div className="brand-row" key={c.key}>
          <label className="check">
            <input type="checkbox" checked={brand.colors?.[c.key] !== undefined} disabled={disabled} onChange={(e) => setColor(c.key, e.currentTarget.checked ? c.start : undefined)} /> {c.label}
          </label>
          {brand.colors?.[c.key] !== undefined && <Swatch label={c.label} value={brand.colors[c.key]!} disabled={disabled} onPick={(v) => setColor(c.key, v)} />}
        </div>
      ))}
      <p className="muted">Panel colours the end card, and the caption box of templates that have one. Outline does nothing on templates without one (Subtitle, Typewriter). If two colours would make captions or the end card unreadable, one you did not pick is changed; if you picked both, the text colour is replaced.</p>

      <label htmlFor="brand-font">Font</label>
      <select id="brand-font" value={brand.font ?? ""} disabled={disabled} onChange={(e) => change({ font: e.currentTarget.value || undefined })}>
        <option value="">The template’s own</option>
        {FONT_FAMILIES.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
      </select>

      <label htmlFor="brand-logo">Logo (shown on the end card)</label>
      <input id="brand-logo" type="file" accept="image/png,image/jpeg,image/webp" disabled={disabled} onChange={(e) => void upload(e.currentTarget)} />
      {brand.logo && (
        <div className="brand-row">
          <img src={brand.logo} alt="Your logo" className="brand-logo" />
          <button className="secondary" disabled={disabled} onClick={() => change({ logo: undefined })}>Remove logo</button>
        </div>
      )}
      {problem && <p className="error" role="alert">{problem}</p>}

      <label className="check">
        <input type="checkbox" checked={!!card} disabled={disabled} onChange={(e) => change({ endCard: e.currentTarget.checked ? { lines: ["", ""], ms: BRAND_LIMITS.defaultMs } : undefined })} /> Add an end card
      </label>
      {card && (
        <>
          {[0, 1].map((i) => (
            <div key={`${i}:${card.lines[i] ?? ""}`}>
              <label htmlFor={`brand-line-${i}`}>{i === 0 ? "Headline" : "Second line"}</label>
              <input id={`brand-line-${i}`} type="text" maxLength={BRAND_LIMITS.lineChars} defaultValue={card.lines[i] ?? ""} disabled={disabled}
                onBlur={(e) => setLine(i, e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
            </div>
          ))}
          <label htmlFor="brand-ms">Length</label>
          <select id="brand-ms" value={card.ms} disabled={disabled} onChange={(e) => change({ endCard: { ...card, ms: Number(e.currentTarget.value) } })}>
            {[...new Set([1000, 2000, 3000, 4000, 5000, card.ms])].sort((a, b) => a - b).map((ms) => <option key={ms} value={ms}>{ms / 1000} s</option>)}
          </select>
          <EndCardStill brand={brand} width={size.width} height={size.height} />
          <p className="muted">Added after the last frame when you export. Playback here does not show it. Music carries on and fades out under it.</p>
        </>
      )}

      <div className="row">
        <button className="secondary" disabled={!project.brand} onClick={() => {
          const ok = saveBrand(brand, owner);
          setKept(savedBrand(owner));
          setSaid(ok ? "Saved in this browser." : "This browser would not save it.");
        }}>Save as my brand</button>
        <button className="secondary" disabled={disabled || !kept} onClick={() => { if (kept) change({ colors: kept.colors, font: kept.font, logo: kept.logo, endCard: kept.endCard }); }}>Apply my brand</button>
        {kept && <button className="secondary" onClick={() => {
          if (!window.confirm("Delete the brand saved in this browser? Projects that already use it keep it.")) return;
          const ok = forgetBrand(owner);
          setKept(savedBrand(owner));
          setSaid(ok ? "Your saved brand is deleted." : "This browser would not delete it.");
        }}>Forget my brand</button>}
        <button className="secondary" disabled={disabled || !project.brand} onClick={() => change({ colors: undefined, font: undefined, logo: undefined, endCard: undefined })}>Remove brand</button>
      </div>
      {said && <p className="muted" role="status">{said}</p>}
    </section>
  );
}
