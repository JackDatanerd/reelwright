// SPEC 13.3: ONE dated table of the areas that a platform's own screen covers. The preview overlay, the caption box's
// keep-out and the pre-flight check all read it, so they cannot disagree. Platform screens change: every entry says
// where its numbers come from and the day they were last checked. Shares are of the 1080x1920 frame.
//
// HONEST STATE OF THE NUMBERS (checked 2026-12-21, see `basis` on each entry): none of the four platforms prints these
// figures as text for ORGANIC posts. Meta, TikTok and Google give diagrams or downloads for ADS; the percentages below
// were read from third-party pages that quote them. Ad zones are larger than the organic ones, so captions kept out of
// them are safe in an organic post too. Nothing here was measured on a device. Edit this file when a platform changes.

export const ZONE_IDS = ["reels", "tiktok", "shorts", "grid"] as const;
export type ZoneId = (typeof ZONE_IDS)[number];

/** A rectangle as shares of the frame: x and y of the top-left corner, width and height. */
export interface Rect { x: number; y: number; w: number; h: number }

export interface PlatformZone {
  id: ZoneId;
  label: string;
  /**
   * "ui": the platform draws its own interface over the picture; `inset` is kept clear, `blocks` are extra covered
   *       rectangles (such as the button column).
   * "crop": the platform shows only a centred part of the picture of this width:height ratio; the rest is cut away.
   */
  kind: "ui" | "crop";
  inset: { top: number; bottom: number; left: number; right: number };
  blocks: readonly Rect[];
  /** For kind "crop": the ratio that is shown, width then height. */
  cropRatio?: readonly [number, number];
  /** What the numbers are, in one line. */
  basis: string;
  source: string;
  /** Day the source was last read (YYYY-MM-DD). */
  checkedOn: string;
  /** What the overlay says on the covered top and bottom. */
  note: string;
  /** Longest video the platform takes, in seconds, for the pre-flight list. Absent for Grid (a crop, not a platform). */
  maxSeconds?: number;
  /** Where that limit comes from; these change often and sources disagree. */
  lengthBasis?: string;
}

const CHECKED = "2026-12-21";

/** Share of 1080 / 1920 for a pixel figure of the published diagrams. */
const px = (n: number, of: number): number => Math.round((n / of) * 10000) / 10000;

const TABLE: readonly PlatformZone[] = [
  {
    id: "reels",
    label: "Reels",
    kind: "ui",
    // Meta's Reels ad guidance: keep text and logos out of the top 14%, the bottom 35% and 6% on each side; its diagram
    // also covers a block at the bottom right (21% wide, 40% tall) behind the like and share buttons.
    inset: { top: 0.14, bottom: 0.35, left: 0.06, right: 0.06 },
    blocks: [{ x: 0.79, y: 0.6, w: 0.21, h: 0.4 }],
    basis: "Meta Reels AD guidance (percentages as quoted by third-party pages; Meta's help page states the rule in words). Organic Reels publish no figure.",
    source: "https://www.facebook.com/business/ads-guide/reels (percentages quoted at https://www.sirency.com/blog/instagram-reels-safe-zone and https://ads.brevo.com/tools/safe-zone-checker)",
    checkedOn: CHECKED,
    note: "Reels header and caption area",
    maxSeconds: 180,
    lengthBasis: "Instagram raised the Reels limit to 3 minutes in January 2025 (third-party reports). Some pages say up to 20 minutes, but not shown to new viewers past 3. Check in the app.",
  },
  {
    id: "tiktok",
    label: "TikTok",
    kind: "ui",
    // TikTok's In-Feed ad template (a download; read here from a third party that measured it): top 240 px, bottom 660 px,
    // 120 px each side, and the button column widens the right margin to 300 px from 840 px down.
    inset: { top: px(240, 1920), bottom: px(660, 1920), left: px(120, 1080), right: px(120, 1080) },
    blocks: [{ x: px(1080 - 300, 1080), y: px(840, 1920), w: px(300, 1080), h: px(1920 - 840, 1920) }],
    basis: "TikTok In-Feed AD safe-zone template (a download; numbers as measured and quoted by a third party). Organic TikTok publishes no figure; other pages quote smaller organic margins (about 130 / 480 / 140 px).",
    source: "https://ads.tiktok.com/help (In-Feed ads safe zone files; figures quoted at https://adkit.so/tools/safe-zones/tiktok)",
    checkedOn: CHECKED,
    note: "TikTok tabs and caption area",
    maxSeconds: 600,
    lengthBasis: "10 minutes in the app (third-party reports, December 2026); TikTok has been testing longer. Check in the app.",
  },
  {
    id: "shorts",
    label: "Shorts",
    kind: "ui",
    // Google Ads help prints 288 / 672 / 48 / 192 px on its 1080x1920 safe-zone image for vertical video ads on YouTube.
    inset: { top: px(288, 1920), bottom: px(672, 1920), left: px(48, 1080), right: px(192, 1080) },
    blocks: [],
    basis: "Google Ads help, vertical video AD safe-zone image (pixel values quoted by third-party pages). Organic Shorts publish no figure.",
    source: "https://support.google.com/google-ads/answer/9128498 (values quoted at https://www.socialync.io/tools/safe-zones/youtube-shorts)",
    checkedOn: CHECKED,
    note: "Shorts search bar and channel area",
    maxSeconds: 180,
    lengthBasis: "3 minutes since October 2024 (YouTube Help, \"Understand three-minute YouTube Shorts\", as quoted by third-party pages).",
  },
  {
    id: "grid",
    label: "Grid",
    kind: "crop",
    inset: { top: 0, bottom: 0, left: 0, right: 0 },
    blocks: [],
    // A 3:4 centre crop is what a third-party guide reports for Instagram's profile grid; the feed shows 4:5. SPEC 13.3 says
    // "4:5 profile-grid crop". The ratio is one line here; Session 17 builds the 4:5 picture itself.
    cropRatio: [3, 4],
    basis: "Instagram profile grid centre crop, as reported by a third-party size guide (3:4). SPEC 13.3 names a 4:5 crop; the feed uses 4:5. Not confirmed by Instagram's help pages.",
    source: "https://www.linearity.io/sizes/instagram/",
    checkedOn: CHECKED,
    note: "Cut away in the profile grid",
  },
];

export const ZONES: readonly PlatformZone[] = TABLE;
export const zoneById = (id: unknown): PlatformZone | undefined => TABLE.find((z) => z.id === id);

/**
 * The part of a 9:16 frame that no platform's screen covers: the largest inset of every "ui" entry, with the button
 * columns (`blocks`) counted as part of the right margin. Default caption placement is held inside it (SPEC 13.3).
 */
export const CLEAR_OF_PLATFORMS: { readonly top: number; readonly bottom: number; readonly left: number; readonly right: number } = (() => {
  const ui = TABLE.filter((z) => z.kind === "ui");
  return Object.freeze({
    top: Math.max(...ui.map((z) => z.inset.top)),
    bottom: Math.max(...ui.map((z) => z.inset.bottom)),
    left: Math.max(...ui.map((z) => z.inset.left)),
    right: Math.round(Math.max(...ui.flatMap((z) => [z.inset.right, ...z.blocks.map((b) => 1 - b.x)])) * 10000) / 10000,
  });
})();

/** What is kept clear, as rectangles of the frame (shares), for the overlay. The same numbers the checks use. */
export function coveredRects(z: PlatformZone, frameW = 1080, frameH = 1920): Rect[] {
  if (z.kind === "crop") {
    const [rw, rh] = z.cropRatio ?? [9, 16];
    const shownH = Math.min(1, (frameW / frameH) * (rh / rw)); // share of the height that stays
    const cut = (1 - shownH) / 2;
    return cut > 0 ? [{ x: 0, y: 0, w: 1, h: cut }, { x: 0, y: 1 - cut, w: 1, h: cut }] : [];
  }
  const { top, bottom, left, right } = z.inset;
  const rects: Rect[] = [];
  if (top > 0) rects.push({ x: 0, y: 0, w: 1, h: top });
  if (bottom > 0) rects.push({ x: 0, y: 1 - bottom, w: 1, h: bottom });
  const midH = 1 - top - bottom;
  if (left > 0) rects.push({ x: 0, y: top, w: left, h: midH });
  if (right > 0) rects.push({ x: 1 - right, y: top, w: right, h: midH });
  for (const b of z.blocks) rects.push({ ...b });
  return rects;
}

/** The rectangle inside the inset (before the extra blocks): where a caption box may sit. */
export function openRect(z: PlatformZone, frameW = 1080, frameH = 1920): Rect {
  if (z.kind === "crop") {
    const rects = coveredRects(z, frameW, frameH);
    const cut = rects[0]?.h ?? 0;
    return { x: 0, y: cut, w: 1, h: 1 - 2 * cut };
  }
  const { top, bottom, left, right } = z.inset;
  return { x: left, y: top, w: 1 - left - right, h: 1 - top - bottom };
}

const overlaps = (a: Rect, b: Rect): boolean => a.x < b.x + b.w - 1e-9 && b.x < a.x + a.w - 1e-9 && a.y < b.y + b.h - 1e-9 && b.y < a.y + a.h - 1e-9;

/** True when `box` touches anything the platform covers. */
export function touchesCovered(z: PlatformZone, box: Rect): boolean {
  return coveredRects(z).some((r) => overlaps(box, r));
}

/**
 * Move `box` (same size) the shortest way so it touches nothing the platform covers. It is first held inside the open
 * rectangle, then, if a block still overlaps, moved up or left of it, whichever is the smaller move that stays inside.
 * Returns null when the box is too big to fit at all.
 */
export function holdInside(z: PlatformZone, box: Rect): Rect | null {
  const open = openRect(z);
  if (box.w > open.w + 1e-9 || box.h > open.h + 1e-9) return null;
  const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
  let r: Rect = { ...box, x: clamp(box.x, open.x, open.x + open.w - box.w), y: clamp(box.y, open.y, open.y + open.h - box.h) };
  for (const b of z.blocks) {
    if (!overlaps(r, b)) continue;
    const up: Rect = { ...r, y: b.y - r.h };
    const left: Rect = { ...r, x: b.x - r.w };
    const fits = (c: Rect): boolean => c.y >= open.y - 1e-9 && c.x >= open.x - 1e-9 && !z.blocks.some((o) => overlaps(c, o));
    const options = [up, left].filter(fits);
    if (options.length === 0) return null;
    const dist = (c: Rect): number => Math.abs(c.x - r.x) + Math.abs(c.y - r.y);
    r = options.reduce((best, c) => (dist(c) < dist(best) ? c : best));
  }
  return r;
}
