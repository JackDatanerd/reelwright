// A single word's own look, on top of the captions' style: colour, size, weight, slant, underline and a highlight
// behind it. Styling only: it never changes a word, a time or a break. It belongs to the word, so every clip that
// shows the word shows it the same way.
import type { Project, Token, WordLook } from "./types";

export const WORD_SCALE = { min: 0.6, max: 1.8 } as const;
const COLOR = /^#[0-9a-f]{6}$/;

/** The valid parts of `raw`, or undefined when there are none. */
export function normalizeWordLook(raw: unknown): WordLook | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const out: WordLook = {};
  for (const k of ["color", "bg"] as const) {
    const v = typeof o[k] === "string" ? (o[k] as string).toLowerCase() : "";
    if (COLOR.test(v)) out[k] = v;
  }
  if (typeof o.scale === "number" && o.scale >= WORD_SCALE.min && o.scale <= WORD_SCALE.max && o.scale !== 1) out.scale = Math.round(o.scale * 100) / 100;
  for (const k of ["bold", "italic", "underline"] as const) if (o[k] === true) out[k] = true;
  return Object.keys(out).length ? out : undefined;
}

export type WordLookChange = { [K in keyof WordLook]?: WordLook[K] | null };

/** Change how some words look; null takes a setting away, and `null` for all of it takes everything. Same project back when nothing changes. */
export function setWordLook(p: Project, tokenIds: readonly string[], change: WordLookChange | null): Project {
  const ids = new Set(tokenIds);
  let changed = false;
  const tokens = p.tokens.map((t): Token => {
    if (!ids.has(t.id) || t.kind !== "word") return t;
    const merged: Record<string, unknown> = change === null ? {} : { ...t.look };
    for (const [k, v] of Object.entries(change ?? {})) if (v === null || v === undefined) delete merged[k]; else merged[k] = v;
    const look = normalizeWordLook(merged);
    if (JSON.stringify(look) === JSON.stringify(t.look)) return t;
    changed = true;
    const { look: _old, ...rest } = t;
    return look ? { ...rest, look } : rest;
  });
  return changed ? { ...p, tokens, version: p.version + 1 } : p;
}
