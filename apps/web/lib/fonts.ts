// Session 7: loads the caption font a template needs, so the canvas measures and draws with the real font and
// not the fallback. The canvas never loads fonts by itself: until the font is ready it would draw in a standard
// font, and the layout would be wrong. Callers redraw when this resolves.
import { EMOJI_FONT, FALLBACK_FONTS, USER_FONT_BACKING, extFamily, extFile, fontFileFor, isUserFontId, userFontFamily, type Template, type UserFontId } from "@reelwright/templates";
import { userFontLoader } from "./user-font-loader";

export const FONT_URL = (file: string): string => `/fonts/${file}`;

/** The part of the browser's font API we use, so it can be replaced in tests. */
export interface FontApi {
  create(family: string, url: string, weight: number): { load(): Promise<unknown> };
  /** A face made from the file's own bytes: an uploaded font. */
  fromBytes?(family: string, bytes: ArrayBuffer): { load(): Promise<unknown> };
  add(face: unknown): void;
}



function browserFonts(): FontApi | null {
  if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts) return null;
  return {
    create: (family, url, weight) => new FontFace(family, `url(${url}) format("woff2")`, { weight: String(weight) }),
    fromBytes: (family, bytes) => new FontFace(family, bytes),
    add: (face) => document.fonts.add(face as FontFace),
  };
}

const requests = new Map<string, Promise<boolean>>();

function ensureFace(family: string, file: string, weight: number, api: FontApi): Promise<boolean> {
  // One file can stand behind two names (Inter's extended letters do), and each name has to be registered.
  const key = `${family}|${file}`;
  const hit = requests.get(key);
  if (hit) return hit;
  const p = (async () => {
    try {
      const face = api.create(family, FONT_URL(file), weight);
      await face.load();
      api.add(face);
      return true;
    } catch {
      requests.delete(key);
      return false;
    }
  })();
  requests.set(key, p);
  return p;
}

function ensureUserFace(id: UserFontId, api: FontApi): Promise<boolean> {
  const hit = requests.get(id);
  if (hit) return hit;
  const p = (async () => {
    try {
      const load = userFontLoader();
      if (!load || !api.fromBytes) return false;
      const face = api.fromBytes(userFontFamily(id), await load(id.slice(2)));
      await face.load();
      api.add(face);
      return true;
    } catch {
      requests.delete(id);
      return false;
    }
  })();
  requests.set(id, p);
  return p;
}

/**
 * Resolves true when the template's font (with its accented-Latin face) is ready, or there is nothing to load, as in a
 * test; false if it could not be loaded, in which case captions use a fallback font. A failure is not remembered, so
 * choosing the template again tries again.
 */
export function ensureTemplateFont(t: Template, api: FontApi | null = browserFonts()): Promise<boolean> {
  if (api === null) return Promise.resolve(true);
  const fallbacks = () => FALLBACK_FONTS.map((b) => ensureFace(b.family, b.file, b.weight, api));
  if (isUserFontId(t.font.family)) {
    return Promise.all([
      ensureUserFace(t.font.family, api),
      ensureFace(USER_FONT_BACKING.family, USER_FONT_BACKING.file, USER_FONT_BACKING.weight, api),
      ...fallbacks(),
    ]).then((ok) => ok.every(Boolean));
  }
  const f = fontFileFor(t.font.family, t.font.weight);
  return Promise.all([
    ensureFace(f.family, f.file, f.weight, api),
    ensureFace(extFamily(f), extFile(f), f.weight, api),
    ...fallbacks(),
  ]).then((ok) => ok.every(Boolean));
}

/** The emoji face is large, so it is asked for only when some text on screen has an emoji. */
export function ensureEmojiFont(api: FontApi | null = browserFonts()): Promise<boolean> {
  return api === null ? Promise.resolve(true) : ensureFace(EMOJI_FONT.family, EMOJI_FONT.file, EMOJI_FONT.weight, api);
}

/** Forget what has been loaded. For tests. */
export const resetFontCache = (): void => requests.clear();
