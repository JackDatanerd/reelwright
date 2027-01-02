// Text on screen: a hook title or any other words the person writes over the video. A title is placed in the video's
// own time, and drawn by the caption renderer with a style of its own, so everything that can be done to a caption's
// look can be done to it. Core stores the style as it is; templates reads it.
import type { EditResult } from "./caption-edit";
import type { Project, Title } from "./types";

export const TITLE_LIMITS = { max: 20, maxText: 200, minMs: 300, maxMs: 7_200_000, maxStyleChars: 4_000, defaultMs: 3_000 } as const;

export const TITLE_MESSAGE = {
  full: `A video holds at most ${TITLE_LIMITS.max} titles. Remove one first.`,
  unknown: "That title is no longer there.",
} as const;

const whole = (n: number, lo: number, hi: number): number => Math.round(Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo)));
const cleanText = (text: string): string => [...text.replace(/\r\n?/g, "\n")].slice(0, TITLE_LIMITS.maxText).join("");

const withTitles = (p: Project, titles: Title[]): Project => {
  const next: Project = { ...p, titles, version: p.version + 1 };
  if (!titles.length) delete next.titles;
  return next;
};

export function addTitle(p: Project, t: Title): EditResult {
  const titles = p.titles ?? [];
  if (titles.length >= TITLE_LIMITS.max || titles.some((x) => x.id === t.id)) return { project: p, changed: false, reason: TITLE_MESSAGE.full };
  return { project: withTitles(p, [...titles, { id: t.id, text: cleanText(t.text), start: whole(t.start, 0, TITLE_LIMITS.maxMs), duration: whole(t.duration, TITLE_LIMITS.minMs, TITLE_LIMITS.maxMs), style: t.style }]), changed: true };
}

export function updateTitle(p: Project, id: string, change: Partial<Omit<Title, "id">>): EditResult {
  const old = p.titles?.find((x) => x.id === id);
  if (!old) return { project: p, changed: false, reason: TITLE_MESSAGE.unknown };
  const next: Title = {
    id,
    text: change.text === undefined ? old.text : cleanText(change.text),
    start: change.start === undefined ? old.start : whole(change.start, 0, TITLE_LIMITS.maxMs),
    duration: change.duration === undefined ? old.duration : whole(change.duration, TITLE_LIMITS.minMs, TITLE_LIMITS.maxMs),
    style: change.style ?? old.style,
  };
  if (JSON.stringify(next) === JSON.stringify(old)) return { project: p, changed: false, reason: "no change" };
  return { project: withTitles(p, p.titles!.map((x) => (x.id === id ? next : x))), changed: true };
}

export function removeTitle(p: Project, id: string): EditResult {
  if (!p.titles?.some((x) => x.id === id)) return { project: p, changed: false, reason: TITLE_MESSAGE.unknown };
  return { project: withTitles(p, p.titles.filter((x) => x.id !== id)), changed: true };
}

export interface TitleWord { text: string; newLine?: true }

/** The words of a title; a line break the person typed is kept. */
export function titleWords(text: string): TitleWord[] {
  const out: TitleWord[] = [];
  for (const line of text.split("\n")) {
    line.split(/\s+/u).filter(Boolean).forEach((word, i) => out.push({ text: [...word].slice(0, 100).join(""), ...(i === 0 && out.length ? { newLine: true as const } : {}) }));
  }
  return out;
}

export interface TitleSpan { start: number; end: number; words: TitleWord[]; style: Record<string, unknown> }

/** The titles as they show in a video `durationMs` long: cut off at its end, empty ones left out. */
export function titleSpans(titles: readonly Title[] | undefined, durationMs: number): TitleSpan[] {
  return (titles ?? []).flatMap((t) => {
    const words = titleWords(t.text);
    const end = Math.min(durationMs, t.start + t.duration);
    return words.length && t.start < end ? [{ start: t.start, end, words, style: t.style }] : [];
  });
}

/** A title's style with the project's brand on it, as the captions have it. */
export function titleStyle(title: { style: Record<string, unknown> }, captionStyle: Record<string, unknown>): Record<string, unknown> {
  const { brand: _own, ...style } = title.style;
  return captionStyle.brand === undefined ? style : { ...style, brand: captionStyle.brand };
}
