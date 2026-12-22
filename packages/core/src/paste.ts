import { addTranscript } from "./transcript-project";
import type { EditResult } from "./caption-edit";
import { DOCUMENT_LIMITS } from "./document";
import { buildTokens, type InputWord } from "./tokens";
import { assertValidProject } from "./validate";
import type { Project, Token } from "./types";

// SPEC 13.5, Session 18b: paste a transcript or SRT.
//   1. Fix spelling: pasted words are aligned to the transcribed words. Only TEXT ever changes.
//   2. No transcription: tokens are built from the SRT cues, word times spread evenly and marked estimated.

export const PASTE_LIMITS = {
  maxChars: 400_000,
  maxWords: 20_000,
  /** Transcribed words x pasted words: the size of the alignment table. */
  maxAlignCells: 30_000_000,
} as const;

export interface SrtCue { start: number; end: number; words: string[] }
export interface SrtRead {
  cues: SrtCue[];
  /** Cues left out: no words, or an end at or before the start. */
  skipped: number;
  /** Cues whose start was moved to the end of the one before, because they overlapped. */
  overlapped: number;
}

const TIMING = /^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})\s*-->\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/;

const ms = (h: string | undefined, m: string, s: string, f: string): number =>
  ((Number(h ?? 0) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(f.padEnd(3, "0"));

/** Does the pasted text carry SRT timing lines? */
export const looksLikeSrt = (text: string): boolean => text.split(/\r\n?|\n/).some((l) => TIMING.test(l));

const splitWords = (text: string): string[] => text.split(/\s+/u).filter((w) => w !== "");

/** Read SRT cues. Markup (<i>, {\an8}) is dropped; the lines of one cue are joined. Cues are put in time order. */
export function parseSrt(text: string): SrtRead {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  const found: SrtCue[] = [];
  let skipped = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = TIMING.exec(lines[i]!);
    if (!m) continue;
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length && lines[j]!.trim() !== "" && !TIMING.test(lines[j]!); j++) body.push(lines[j]!);
    // With no blank line between cues, the last line collected is the next cue's number.
    if (j < lines.length && TIMING.test(lines[j]!) && /^\s*\d+\s*$/.test(body[body.length - 1] ?? "")) body.pop();
    i = j - 1;
    const words = splitWords(body.join(" ").replace(/<\/?[a-zA-Z][^>]*>|\{\\[^}]*\}/g, ""));
    const start = ms(m[1], m[2]!, m[3]!, m[4]!);
    const end = ms(m[5], m[6]!, m[7]!, m[8]!);
    if (words.length === 0 || end <= start) skipped++;
    else found.push({ start, end, words });
  }
  found.sort((a, b) => a.start - b.start);
  const cues: SrtCue[] = [];
  let overlapped = 0;
  let prevEnd = 0;
  for (const c of found) {
    if (c.start < prevEnd) {
      if (c.end <= prevEnd) { skipped++; continue; }
      cues.push({ ...c, start: prevEnd });
      overlapped++;
    } else cues.push(c);
    prevEnd = c.end;
  }
  return { cues, skipped, overlapped };
}

export type PasteProblem = "no_cues" | "too_long" | "word_too_long" | "asset_has_script" | "outside_video";
export const PASTE_MESSAGE: Record<PasteProblem, string> = {
  no_cues: "No usable SRT cues were found. Without a transcription, the times must come from an SRT.",
  too_long: "That text is too long to use.",
  word_too_long: "One of the pasted words is too long. Check that spaces were not lost.",
  asset_has_script: "That clip already has a script.",
  outside_video: "All the cues are after the end of that video. Is this the SRT for this clip?",
};

export interface CueReport {
  cues: number;
  words: number;
  skipped: number;
  overlapped: number;
  /** Cues that ran past the end of the video and were shortened or left out. */
  pastEnd: number;
}
export type CueResult = EditResult & { problem?: PasteProblem; report?: CueReport };

/**
 * Build one clip's script from SRT text, for a video with no transcription. Each cue stays one caption
 * (a forced break before its first word, forbidden breaks inside). Word times are spread evenly inside
 * the cue and marked estimated. The clip starts at the video's start, so timeline times are the cue times.
 */
export function addPastedCues(p: Project, assetId: string, srt: string, durationMs: number): CueResult {
  const no = (problem: PasteProblem): CueResult => ({ project: p, changed: false, problem, reason: PASTE_MESSAGE[problem] });
  if (p.tokens.some((t) => t.assetId === assetId)) return no("asset_has_script");
  if (srt.length > PASTE_LIMITS.maxChars) return no("too_long");
  const read = parseSrt(srt);
  if (read.cues.length === 0) return no("no_cues");
  const total = Math.round(durationMs);

  const words: InputWord[] = [];
  const firsts: boolean[] = [];
  let pastEnd = 0;
  let skipped = read.skipped;
  let cues = 0;
  for (const c of read.cues) {
    if (c.end > total) pastEnd++;
    const end = Math.min(c.end, total);
    const n = c.words.length;
    if (end - c.start < n) { if (c.start < total) skipped++; continue; } // less than 1 ms a word
    cues++;
    c.words.forEach((text, i) => {
      words.push({ text, startMs: c.start + Math.round(((end - c.start) * i) / n), endMs: c.start + Math.round(((end - c.start) * (i + 1)) / n) });
      firsts.push(i === 0);
    });
  }
  if (words.length === 0) return no(pastEnd > 0 ? "outside_video" : "no_cues");
  if (words.length > PASTE_LIMITS.maxWords) return no("too_long");
  if (words.some((w) => [...w.text].length > DOCUMENT_LIMITS.maxWordChars)) return no("word_too_long");

  let w = 0;
  const tokens: Token[] = buildTokens({ assetId, words, durationMs: total }).map((t) =>
    t.kind === "word" ? { ...t, estimated: true, break: firsts[w++] ? "force" : "forbid" } : t,
  );
  if (p.tokens.length + tokens.length > DOCUMENT_LIMITS.maxTokens) return no("too_long");

  const added = addTranscript(p, assetId, tokens);
  // Silence too short to be a pause token is still part of the video. (Only before the first word: a clip
  // cannot reach past its last token, and what follows the last cue moves no time.)
  const first = tokens[0]!;
  const project: Project = first.start > 0
    ? { ...added.project, sequence: added.project.sequence.map((c) => (c.assetId === assetId ? { ...c, spanStart: 0 } : c)) }
    : added.project;
  assertValidProject(project);
  return { project, changed: true, report: { cues, words: words.length, skipped, overlapped: read.overlapped, pastEnd } };
}

export interface SpellingChange {
  tokenId: string;
  from: string;
  to: string;
  /** "style": only capitals or punctuation differ. "spelling": the letters differ. */
  kind: "style" | "spelling";
}
export interface SpellingReview {
  changes: SpellingChange[];
  /** Words matched to a pasted word, changed or not. */
  matched: number;
  /** Pasted words with no transcribed partner. They are NOT added. */
  extra: string[];
  /** Transcribed words, inside the stretch the paste covers, with no pasted partner. They are NOT cut. */
  missing: string[];
  problem?: "no_words" | "too_long";
}

const bare = (s: string): string => s.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

const EXACT = 4;
const NEAR = 2;
const COST = -1;

/** How alike two bare words are. Words of one or two letters must be identical; numbers too. */
function score(a: string, b: string): number {
  if (a === b) return EXACT;
  const len = Math.max(a.length, b.length);
  if (Math.min(a.length, b.length) < 3 || /\p{N}/u.test(a + b)) return COST;
  const allowed = len <= 5 ? 1 : Math.floor(len / 3);
  if (Math.abs(a.length - b.length) > allowed) return COST;
  return editDistance(a, b) <= allowed ? NEAR : COST;
}

interface Alignment { score: number; pairs: Array<[number, number]> }

/** Order-preserving alignment. Transcribed words before and after the pasted stretch cost nothing. */
function align(a: readonly string[], b: readonly string[]): Alignment {
  const n = a.length;
  const m = b.length;
  const W = m + 1;
  const step = new Uint8Array((n + 1) * W); // 1 = pair, 2 = skip a transcribed word, 3 = skip a pasted word
  let prev = Int32Array.from({ length: W }, (_, j) => j * COST);
  for (let j = 1; j <= m; j++) step[j] = 3;
  let best = prev[m]!;
  let bestI = 0;
  const memo = new Map<string, number>();
  for (let i = 1; i <= n; i++) {
    const row = new Int32Array(W);
    for (let j = 1; j <= m; j++) {
      const key = `${a[i - 1]} ${b[j - 1]}`;
      let s = memo.get(key);
      if (s === undefined) memo.set(key, (s = score(a[i - 1]!, b[j - 1]!)));
      const pair = s > 0 ? prev[j - 1]! + s : -1e9;
      const up = prev[j]! + COST;
      const left = row[j - 1]! + COST;
      const v = Math.max(pair, up, left);
      row[j] = v;
      step[i * W + j] = v === pair ? 1 : v === up ? 2 : 3;
    }
    if (row[m]! > best) { best = row[m]!; bestI = i; }
    prev = row;
  }
  const pairs: Array<[number, number]> = [];
  for (let i = bestI, j = m; j > 0; ) {
    const d = i === 0 ? 3 : step[i * W + j]!;
    if (d === 1) { pairs.push([i - 1, j - 1]); i--; j--; } else if (d === 2) i--; else j--;
  }
  return { score: best, pairs: pairs.reverse() };
}

/** The pasted words: the cue text of an SRT, else the text itself. */
export function pastedWords(text: string): string[] {
  return looksLikeSrt(text) ? parseSrt(text).cues.flatMap((c) => c.words) : splitWords(text);
}

/**
 * What a pasted transcript would change. Nothing is applied here. The paste is compared with the words in
 * recording order and, if lines were moved, in script order too; the order that fits better is used.
 */
export function reviewSpelling(p: Project, text: string): SpellingReview {
  const empty: SpellingReview = { changes: [], matched: 0, extra: [], missing: [] };
  if (text.length > PASTE_LIMITS.maxChars) return { ...empty, problem: "too_long" };
  const pasted = pastedWords(text).filter((w) => bare(w) !== ""); // a lone dash is not a word
  const recorded = p.tokens.filter((t) => t.kind === "word");
  if (pasted.length === 0 || recorded.length === 0) return { ...empty, problem: "no_words" };
  if (pasted.length > PASTE_LIMITS.maxWords || pasted.length * recorded.length > PASTE_LIMITS.maxAlignCells) return { ...empty, problem: "too_long" };

  const index = new Map(p.tokens.map((t, i) => [t.id, i]));
  const seen = new Set<string>();
  const scripted: Token[] = [];
  for (const c of p.sequence) {
    for (const t of p.tokens.slice(index.get(c.firstTokenId), index.get(c.lastTokenId)! + 1)) {
      if (t.kind === "word" && !seen.has(t.id)) { seen.add(t.id); scripted.push(t); }
    }
  }
  scripted.push(...recorded.filter((t) => !seen.has(t.id)));

  const b = pasted.map(bare);
  const run = (list: Token[]) => ({ list, ...align(list.map((t) => bare(t.text!)), b) });
  let best = run(recorded);
  if (scripted.some((t, i) => t !== recorded[i])) {
    const other = run(scripted);
    if (other.score > best.score) best = other;
  }

  const changes: SpellingChange[] = [];
  const usedPasted = new Set<number>();
  const usedWords = new Set<number>();
  for (const [i, j] of best.pairs) {
    usedWords.add(i);
    usedPasted.add(j);
    const t = best.list[i]!;
    const to = pasted[j]!;
    if (to === t.text || [...to].length > DOCUMENT_LIMITS.maxWordChars) continue;
    changes.push({ tokenId: t.id, from: t.text!, to, kind: bare(t.text!) === bare(to) ? "style" : "spelling" });
  }
  const lo = best.pairs[0]?.[0] ?? 0;
  const hi = best.pairs[best.pairs.length - 1]?.[0] ?? -1;
  return {
    changes,
    matched: best.pairs.length,
    extra: pasted.filter((_, j) => !usedPasted.has(j)),
    missing: best.list.slice(lo, hi + 1).filter((_, i) => !usedWords.has(lo + i)).map((t) => t.text!),
  };
}

/** Apply the ticked changes as ONE edit. Text only. A word whose text changed since the review is left alone. */
export function applySpelling(p: Project, changes: readonly SpellingChange[]): EditResult {
  const wanted = new Map(changes.map((c) => [c.tokenId, c]));
  let changed = false;
  const tokens = p.tokens.map((t) => {
    const c = wanted.get(t.id);
    if (!c || t.kind !== "word" || t.text !== c.from || c.to === c.from || c.to === "" || /\s/u.test(c.to)) return t;
    changed = true;
    return { ...t, text: c.to };
  });
  return changed ? { project: { ...p, tokens, version: p.version + 1 }, changed: true } : { project: p, changed: false, reason: "nothing to change" };
}
