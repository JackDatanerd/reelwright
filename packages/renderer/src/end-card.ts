import { cssFont, fontFileFor, isFontFamilyId, type FontFamilyId } from "@reelwright/templates";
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

/** Panel colour, then the logo, the headline and a second line in the accent colour, centred as one block. */
export function drawEndCard(ctx: EndCardCtx, card: EndCard, size: Size, logo: LogoImage | null = null): void {
  const { width, height } = size;
  ctx.save();
  ctx.fillStyle = cssColor(card.panel);
  ctx.fillRect(0, 0, width, height);
  const family: FontFamilyId = isFontFamilyId(card.font) ? card.font : "inter";
  const weight = fontFileFor(family, 700).weight;

  const scale = logo ? Math.min((width * 0.5) / logo.width, (height * 0.22) / logo.height) : 0;
  const logoH = logo ? logo.height * scale : 0;
  const texts = card.lines.slice(0, 2).flatMap((text, i) => {
    if (text === "") return [];
    let px = i === 0 ? 84 : 54;
    ctx.font = cssFont(family, weight, px);
    const w = ctx.measureText(text).width;
    if (w > width * 0.86) px = Math.floor((px * width * 0.86) / w);
    return [{ text, px, colour: i === 0 ? card.text : card.accent }];
  });
  const gap = 56;
  const total = logoH + (logo && texts.length ? gap : 0) + texts.reduce((n, t) => n + t.px * 1.4, 0);
  let y = (height - total) / 2;
  if (logo) {
    const w = logo.width * scale;
    ctx.drawImage(logo as never, (width - w) / 2, y, w, logoH);
    y += logoH + gap;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const t of texts) {
    ctx.font = cssFont(family, weight, t.px);
    ctx.fillStyle = cssColor(t.colour);
    ctx.fillText(t.text, width / 2, y + (t.px * 1.4) / 2);
    y += t.px * 1.4;
  }
  ctx.restore();
}
