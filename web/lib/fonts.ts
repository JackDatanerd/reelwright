// Session 7: loads the caption font a template needs, so the canvas measures and draws with the real font and
// not the fallback. The canvas never loads fonts by itself: until the font is ready it would draw in a standard
// font, and the layout would be wrong. Callers redraw when this resolves.
import { fontFileFor, type Template } from "@reelwright/templates";

export const FONT_URL = (file: string): string => `/fonts/${file}`;

/** The part of the browser's font API we use, so it can be replaced in tests. */
export interface FontApi {
  create(family: string, url: string, weight: number): { load(): Promise<unknown> };
  add(face: unknown): void;
}

function browserFonts(): FontApi | null {
  if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts) return null;
  return {
    create: (family, url, weight) => new FontFace(family, `url(${url}) format("woff2")`, { weight: String(weight) }),
    add: (face) => document.fonts.add(face as FontFace),
  };
}

const requests = new Map<string, Promise<boolean>>();

/**
 * Resolves true when the template's font is ready (or there is nothing to load, as in a test); false if it could
 * not be loaded, in which case captions use the standard fallback font. A failure is not remembered, so choosing
 * the template again tries again.
 */
export function ensureTemplateFont(t: Template, api: FontApi | null = browserFonts()): Promise<boolean> {
  if (api === null) return Promise.resolve(true);
  const f = fontFileFor(t.font.family, t.font.weight);
  const hit = requests.get(f.file);
  if (hit) return hit;
  const p = (async () => {
    try {
      const face = api.create(f.family, FONT_URL(f.file), f.weight);
      await face.load();
      api.add(face);
      return true;
    } catch {
      requests.delete(f.file);
      return false;
    }
  })();
  requests.set(f.file, p);
  return p;
}

/** Forget what has been loaded. For tests. */
export const resetFontCache = (): void => requests.clear();
