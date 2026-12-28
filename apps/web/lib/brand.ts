// Session 27: the parts of the Brand panel that need the browser: shrinking a logo, and keeping one brand on this device.
import { BRAND_LIMITS, isBrandLogo, parseBrand, type Brand } from "@reelwright/core";

const KEY = "reelwright.brand";
/** Kept per account, so two people using one browser do not get each other's logo. "" = not signed in. */
const keyFor = (owner: string): string => (owner ? `${KEY}:${owner}` : KEY);
/** A logo file bigger than this is refused before it is decoded. */
const MAX_FILE = 5 * 1024 * 1024;

/** A picture as a PNG data URL small enough to travel in the project. null = it could not be read or shrunk. */
export async function logoFromFile(file: File): Promise<string | null> {
  if (!/^image\/(png|jpeg|webp)$/u.test(file.type) || file.size > MAX_FILE) return null;
  let image: ImageBitmap;
  try { image = await createImageBitmap(file); } catch { return null; }
  const canvas = document.createElement("canvas");
  for (let side: number = BRAND_LIMITS.logoPx; side >= 64; side = Math.floor(side * 0.75)) {
    const scale = Math.min(1, side / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/png");
    if (isBrandLogo(url)) return url;
  }
  return null;
}

/** The brand kept on this device, or null. Storage is read as untrusted. */
export function savedBrand(owner = ""): Brand | null {
  try {
    // A brand saved before accounts had their own place moves to the first account that reads it.
    const old = owner ? localStorage.getItem(KEY) : null;
    if (old !== null && localStorage.getItem(keyFor(owner)) === null) { localStorage.setItem(keyFor(owner), old); localStorage.removeItem(KEY); }
    const parsed = parseBrand(JSON.parse(localStorage.getItem(keyFor(owner)) ?? "null"));
    return typeof parsed === "string" || Object.keys(parsed).length === 0 ? null : parsed;
  } catch { return null; }
}

export function saveBrand(brand: Brand, owner = ""): boolean {
  try { localStorage.setItem(keyFor(owner), JSON.stringify(brand)); return true; } catch { return false; }
}

export function forgetBrand(owner = ""): boolean {
  try { localStorage.removeItem(keyFor(owner)); return true; } catch { return false; }
}
