// Session 24 (SPEC 13.10): the hook lab. Three ways to open the same video, built ONLY from the person's own lines and
// footage. Each is a RULE, not a model and not a prediction: it picks one sentence, moves it to the start and may add one
// or two extras the editor already has. Nothing here writes or rewrites a word. The result is a derived project that is
// never stored; the preview, the Use button and the export (in the Worker) all call buildOpening, so they agree.
import { addOverlay, overlaySpans, withOverlays } from "./broll";
import { cutsOf } from "./beat-cuts";
import type { Caption } from "./captions";
import { fxSpans, setClipFx } from "./fx";
import { HOOK_LIMITS, HOOK_MESSAGE, heardBefore, moveLineToStart, sameWords, sentenceMs, sentencesOf, wordKey, type Sentence } from "./hook";
import { hasNumber, normWord } from "./lexicon";
import { addSfx, placeSfx } from "./sfx";
import { createTimeMap, type TimeMap } from "./timemap";
import type { Project } from "./types";

export const OPENING_KINDS = ["command", "result", "object"] as const;
export type OpeningKind = (typeof OPENING_KINDS)[number];
export const OPENING_NAME: Record<OpeningKind, string> = { command: "Command", result: "Result first", object: "Object first" };
export const isOpeningKind = (v: unknown): v is OpeningKind => (OPENING_KINDS as readonly unknown[]).includes(v);

export interface LineRef { clipId: string; firstTokenId: string; lastTokenId: string }
export interface OpeningLine extends LineRef { text: string; srcMs: number; durationMs: number }

export interface OpeningChoice {
  kind: OpeningKind;
  line: LineRef;
  /** Command only: punch in on the line. */
  punch?: boolean;
  /** The sound of this opening: a hit at the start, a riser into the cut, or a whoosh on the cut. */
  sound?: boolean;
  /** Object only: this video shows over the line. */
  brollAssetId?: string;
}

const COMMAND_WORDS: ReadonlySet<string> = new Set([
  "stop", "start", "put", "try", "dont", "never", "always", "do", "go", "take", "get", "make", "use", "watch", "look", "listen",
  "imagine", "remember", "forget", "quit", "learn", "check", "keep", "delete", "turn", "open", "write", "ask", "read", "save", "add", "cut",
]);
/** Skipped before the first word is read: "Just stop." is a command. */
const SOFTENERS: ReadonlySet<string> = new Set(["just", "please", "so", "now", "and", "but"]);
const RESULT_WORDS: ReadonlySet<string> = new Set(["finally", "result", "results", "got", "saved", "doubled", "tripled", "changed", "gained", "lost", "earned", "now"]);
const OBJECT_WORDS: ReadonlySet<string> = new Set(["this", "these", "heres"]);

const textOf = (s: Sentence): string => s.words.map((w) => w.text ?? "").join(" ");
const lineOf = (tm: TimeMap, s: Sentence): OpeningLine => {
  const first = s.words[0]!, last = s.words[s.words.length - 1]!;
  return { clipId: s.clip.id, firstTokenId: first.id, lastTokenId: last.id, text: textOf(s), srcMs: first.start, durationMs: sentenceMs(tm, s) };
};

/** Every sentence that could open the video, in the order they play. */
export const openingLines = (p: Project): OpeningLine[] => {
  if (!p.sequence.length) return [];
  const tm = createTimeMap(p);
  return sentencesOf(p).map((s) => lineOf(tm, s));
};

/** How well a sentence fits a rule: a smaller number is better; null = it does not. */
function rank(kind: OpeningKind, s: Sentence): { rank: number; why: string } | null {
  const words = s.words.map((w) => wordKey(w.text ?? ""));
  const spoken = (i: number) => normWord(s.words[i]!.text ?? ""); // with its apostrophe, for the reason shown
  if (kind === "command") {
    if (/\?["'”’)\]]*$/.test(textOf(s))) return null;
    let i = 0;
    while (i < words.length - 1 && SOFTENERS.has(words[i]!)) i++;
    return COMMAND_WORDS.has(words[i]!) ? { rank: 0, why: `It starts with “${spoken(i)}”.` } : null;
  }
  if (kind === "result") {
    if (s.clip.label?.toLowerCase() === "payoff") return { rank: 0, why: "It is in your Payoff line." };
    if (s.words.some((w) => hasNumber(w.text ?? ""))) return { rank: 1, why: "It has a number." };
    const word = words.findIndex((w) => RESULT_WORDS.has(w));
    return word < 0 ? null : { rank: 2, why: `It says “${spoken(word)}”, a word a result often has.` };
  }
  const at = words.findIndex((w) => OBJECT_WORDS.has(w));
  return at < 0 ? null : { rank: at === 0 ? 0 : 1, why: `It points at something (“${spoken(at)}”).` };
}

export interface OpeningSuggestion { line: OpeningLine; why: string }

/**
 * The line each rule would pick, or null when none fits (usual outside English: SPEC 6 says Swahili word lists come from
 * real recordings only). The sentence that already opens the video is never suggested, and the three rules take
 * different sentences where they can.
 */
export function suggestOpenings(p: Project): Record<OpeningKind, OpeningSuggestion | null> {
  const out: Record<OpeningKind, OpeningSuggestion | null> = { command: null, result: null, object: null };
  if (!p.sequence.length) return out;
  const tm = createTimeMap(p);
  const sentences = sentencesOf(p);
  const taken = new Set<Sentence>();
  for (const kind of ["result", "command", "object"] as const) {
    const minWords = kind === "command" ? 2 : HOOK_LIMITS.minWords;
    const found = sentences.flatMap((s, order) => {
      if (!s.whole || sameWords(s, sentences[0]!) || s.words.length < minWords || s.words.length > HOOK_LIMITS.maxWords) return [];
      if (sentenceMs(tm, s) > HOOK_LIMITS.maxMs) return [];
      const r = rank(kind, s);
      return r ? [{ s, order, ...r }] : [];
    });
    found.sort((a, b) => Number(taken.has(a.s)) - Number(taken.has(b.s)) || a.rank - b.rank || a.order - b.order);
    const best = found.find((f) => moveLineToStart(p, lineOf(tm, f.s)).changed);
    if (best) { out[kind] = { line: lineOf(tm, best.s), why: best.why }; taken.add(best.s); }
  }
  return out;
}

export type OpeningResult =
  | { ok: true; project: Project; hookClipId: string; /** False = the video already opens like this. */ changed: boolean; /** What it does, in words. */ changes: string[]; /** What it could not do, or what it costs. */ warnings: string[] }
  | { ok: false; reason: string };

function freeId(used: ReadonlySet<string>): string {
  let n = 1;
  while (used.has(`br-${n}`)) n++;
  return `br-${n}`;
}

/** Build one opening. The given project is not touched. */
export function buildOpening(p: Project, choice: OpeningChoice): OpeningResult {
  const moved = moveLineToStart(p, choice.line);
  if (!moved.hookClipId) return { ok: false, reason: HOOK_MESSAGE[moved.note ?? "no_change"] };
  const hookClipId = moved.hookClipId;
  let cur = moved.project;
  const changes: string[] = [];
  const warnings: string[] = [];
  const at = p.sequence.findIndex((c) => c.id === choice.line.clipId);
  if (at > 0 || heardBefore(p, p.sequence[at]!, choice.line.firstTokenId)) changes.push("Moves the line to 0:00.");
  if (moved.shortened) changes.push("Shortens the silence that moved with the line.");

  if (choice.kind === "command" && choice.punch) {
    const next = setClipFx(cur, hookClipId, { punch: true });
    if (next !== cur) { cur = next; changes.push("Punches in on the line."); }
  }

  if (choice.kind === "object" && choice.brollAssetId) {
    const clip = cur.sequence.find((c) => c.id === hookClipId)!;
    const cleared = withOverlays(cur, (cur.overlays ?? []).filter((o) => o.clipId !== hookClipId));
    const r = addOverlay(cleared, {
      id: freeId(new Set((cleared.overlays ?? []).map((o) => o.id))), clipId: hookClipId,
      firstTokenId: clip.firstTokenId, lastTokenId: clip.lastTokenId, assetId: choice.brollAssetId,
    });
    // The very B-roll that is there already, under another id, is no change.
    const onLine = (q: Project) => JSON.stringify((q.overlays ?? []).filter((o) => o.clipId === hookClipId).map(({ id: _i, ...o }) => o));
    if (r.changed && onLine(r.project) === onLine(cur)) { /* nothing to do */ }
    else if (r.changed) {
      if ((cur.overlays?.length ?? 0) > (cleared.overlays?.length ?? 0)) warnings.push("This replaces the B-roll already on the line.");
      cur = r.project; changes.push("Shows your other video over the line.");
    }
    else warnings.push("The B-roll could not be added: this project already holds as many pieces as it can.");
  }

  if (choice.sound) {
    let anchor: Parameters<typeof addSfx>[2][number] | null = { on: "start" };
    if (choice.kind !== "command") {
      // Only the cut where the line ENDS will do: a cut inside it (a removed filler) is not "after the line".
      const tm = createTimeMap(cur);
      const end = tm.clipEnd(hookClipId);
      const cut = cutsOf(tm, cur).find((c) => c.clipId === hookClipId && c.at === end && c.wordId !== null);
      anchor = cut ? { on: "cut", clipId: hookClipId, wordId: cut.wordId! } : null;
    }
    const builtin = choice.kind === "command" ? "hit" : choice.kind === "result" ? "riser" : "whoosh";
    const words = { hit: "Adds a hit at 0:00.", riser: "Adds a riser that peaks as the line ends.", whoosh: "Adds a whoosh on the cut after the line." }[builtin];
    if (!anchor) warnings.push(`No ${builtin}: there is no cut after the line.`);
    else {
      const r = addSfx(cur, { builtin }, [anchor]);
      if (r.changed) { cur = r.project; changes.push(words); }
      else if (r.note !== "taken") warnings.push(`No ${builtin}: this project already holds as many sound effects as it can.`);
    }
  }

  const silent = new Set(placeSfx(p).lost.map((s) => s.id));
  const lost = placeSfx(cur).lost.filter((s) => !silent.has(s.id)).length;
  if (lost) warnings.push(`${lost} sound ${lost === 1 ? "effect" : "effects"} you placed would no longer play, because ${lost === 1 ? "its cut is" : "their cuts are"} gone.`);

  // A split alone (the line already opens the video and nothing was added) changes nothing anyone can see.
  const changed = changes.length > 0;
  // However many operations it took, it is one edit.
  return { ok: true, project: changed ? { ...cur, version: p.version + 1 } : p, hookClipId, changed, changes, warnings };
}

/** A choice that came over the network. Null = not one. */
export function parseOpeningChoice(raw: unknown): OpeningChoice | null {
  const rec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const id = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 100;
  if (!rec(raw) || !isOpeningKind(raw.kind) || !rec(raw.line)) return null;
  const { clipId, firstTokenId, lastTokenId } = raw.line;
  if (!id(clipId) || !id(firstTokenId) || !id(lastTokenId)) return null;
  const flag = (v: unknown) => v === undefined || typeof v === "boolean";
  if (!flag(raw.punch) || !flag(raw.sound) || (raw.brollAssetId !== undefined && !id(raw.brollAssetId))) return null;
  return {
    kind: raw.kind, line: { clipId, firstTokenId, lastTokenId },
    ...(raw.punch ? { punch: true } : {}), ...(raw.sound ? { sound: true } : {}), ...(raw.brollAssetId ? { brollAssetId: raw.brollAssetId as string } : {}),
  };
}

export interface OpeningEvent { atMs: number; text: string }
export const OPENING_WINDOW_MS = 3000;

/** What happens in the first 3 s of a project, read from the project itself. */
export function openingEvents(p: Project, captions: readonly Caption[]): OpeningEvent[] {
  if (!p.sequence.length) return [];
  const tm = createTimeMap(p);
  const out: OpeningEvent[] = [];
  const first = captions[0];
  if (first) out.push({ atMs: first.start, text: `Caption: “${first.words.map((w) => w.text).join(" ")}”` });
  let punched = false;
  for (const s of fxSpans(p, tm)) {
    if (s.end <= s.start) continue;
    // A punch-in that carries on from the piece before is one punch-in.
    if (s.punch && !punched) out.push({ atMs: s.start, text: "Punched in" });
    punched = s.punch === true;
    if (s.whip) out.push({ atMs: s.start, text: "Whip-pan" });
    for (const [times, text] of [[s.punches, "Punch-in"], [s.shake, "Shake"], [s.flash, "Flash"]] as const) {
      for (const atMs of times ?? []) out.push({ atMs, text });
    }
  }
  for (const c of cutsOf(tm, p)) out.push({ atMs: c.at, text: "Cut" });
  for (const x of placeSfx(p, tm).placed) {
    const name = x.sfx.builtin ?? "your sound";
    out.push({ atMs: x.atMs, text: x.sfx.builtin === "riser" ? "Riser peaks" : `Sound: ${name}` });
  }
  for (const s of overlaySpans(p, tm)) out.push({ atMs: s.start, text: "B-roll starts" });
  return out.filter((e) => e.atMs < OPENING_WINDOW_MS).sort((a, b) => a.atMs - b.atMs);
}
