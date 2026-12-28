import { CLEAR_OF_PLATFORMS, cssFont, fontFileFor, isFontFamilyId, type FontFamilyId } from "@reelwright/templates";
import { cssColor, type Ctx2D } from "./draw";
import type { Size } from "./layout";

// Session 27: the one drawing of the end card. The Brand panel shows it on a browser canvas; the export draws the same.

/** core's EndCardSpec fits this; the renderer does not import core. */
export interface EndCard { lines: readonly string[]; panel: string; text: string; accent: string; font: string }

export interface LogoImage { width: number; height: number }
export interface EndCardCtx extends Ctx2D {
  fillRect(x: number, y: number, w: number, h: number): void;
  drawImage(image: never, x: number, y: number, w: number, h: number): void;
}

/**
 * Panel colour, then the logo, the headline and a second line in the accent colour, centred as one block. At 9:16 the
 * block is held clear of what the platforms cover: it is no wider than that area and moves off centre only as far as
 * its widest part needs.
 */
export function drawEndCard(ctx: EndCardCtx, card: EndCard, size: Size, logo: LogoImage | null = null): void {
  const { width, height } = size;
  ctx.save();
  ctx.fillStyle = cssColor(card.panel);
  ctx.fillRect(0, 0, width, height);
  const family: FontFamilyId = isFontFamilyId(card.font) ? card.font : "inter";
  const weight = fontFileFor(family, 700).weight;

  const vertical = height / width > 1.7;
  const clear = CLEAR_OF_PLATFORMS;
  const maxW = vertical ? width * (1 - clear.left - clear.right) : width * 0.86;

  const scale = logo ? Math.min(Math.min(width * 0.5, maxW) / logo.width, (height * 0.22) / logo.height) : 0;
  const logoH = logo ? logo.height * scale : 0;
  const texts = card.lines.slice(0, 2).flatMap((text, i) => {
    if (text === "") return [];
    let px = i === 0 ? 84 : 54;
    ctx.font = cssFont(family, weight, px);
    const w = ctx.measureText(text).width;
    if (w > maxW) px = Math.floor((px * maxW) / w);
    return [{ text, px, colour: i === 0 ? card.text : card.accent, width: Math.min(w, maxW) }];
  });
  const gap = 56;
  const total = logoH + (logo && texts.length ? gap : 0) + texts.reduce((n, t) => n + t.px * 1.4, 0);
  const widest = Math.max(logo ? logo.width * scale : 0, ...texts.map((t) => t.width));
  const centreX = vertical ? Math.max(width * clear.left + widest / 2, Math.min(width / 2, width * (1 - clear.right) - widest / 2)) : width / 2;
  let y = (height - total) / 2;
  if (vertical) y = Math.max(height * clear.top, Math.min(y, height * (1 - clear.bottom) - total));
  if (logo) {
    const w = logo.width * scale;
    ctx.drawImage(logo as never, centreX - w / 2, y, w, logoH);
    y += logoH + gap;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const t of texts) {
    ctx.font = cssFont(family, weight, t.px);
    ctx.fillStyle = cssColor(t.colour);
    ctx.fillText(t.text, centreX, y + (t.px * 1.4) / 2);
    y += t.px * 1.4;
  }
  ctx.restore();
}
