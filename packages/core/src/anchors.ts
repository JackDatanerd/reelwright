// Two things hang on a cut by the last word heard before it: a nudge (Clip.cutAt) and a sound effect. An edit can
// change which word that is while the cut itself stays, or take the cut away altogether. This keeps both true:
// a sound moves to the new word of its cut, and a nudge whose cut is gone is dropped, so it cannot sit unseen and
// later move a split or a trim. Every edit passes through here (history.commit and the commands). Pure.
import { clipSpans, cutMark } from "./timemap";
import type { Clip, Project, Sfx } from "./types";

/** The end of one piece of a clip: token positions of its last word and of the next word heard in the clip. */
interface PieceEnd { word: string; lo: number; /** Infinity for the clip's last piece. */ hi: number }

const indexOf = (p: Project): Map<string, number> => new Map(p.tokens.map((t, i) => [t.id, i]));

function pieceEnds(p: Project, clip: Clip, index: ReadonlyMap<string, number>): Map<string, PieceEnd> {
  const cut = new Set(clip.removed);
  const words = p.tokens.slice(index.get(clip.firstTokenId), index.get(clip.lastTokenId)! + 1).filter((t) => t.kind === "word" && !cut.has(t.id));
  // Where the pieces end BEFORE any nudge: a nudge only moves an end through silence.
  const { cutAt: _nudges, ...plain } = clip;
  const out = new Map<string, PieceEnd>();
  let j = -1;
  const spans = clipSpans(p, plain);
  spans.forEach(([start, end], n) => {
    while (j + 1 < words.length && words[j + 1]!.start < end) j++;
    const word = words[j];
    // A piece with no word of its own is named by its pause.
    const mark = word && word.end > start ? word : cutMark(p, clip.id, start, end);
    if (!mark) return;
    const lo = index.get(mark.id)!;
    const next = words.find((w) => index.get(w.id)! > lo);
    out.set(mark.id, { word: mark.id, lo, hi: next ? index.get(next.id)! : n === spans.length - 1 ? Infinity : p.tokens.length });
  });
  return out;
}

/** The last word of the sound that runs straight into `clip` from the line before, when the clip's first piece holds none. */
function carriedWord(p: Project, clip: Clip, index: ReadonlyMap<string, number>): string | null {
  const prev = p.sequence[p.sequence.indexOf(clip) - 1];
  if (!prev || prev.assetId !== clip.assetId) return null;
  const first = clipSpans(p, clip)[0];
  const spans = clipSpans(p, prev);
  const last = spans[spans.length - 1];
  if (!first || !last || last[1] !== first[0]) return null;
  const wordIn = (c: Clip, [from, to]: [number, number]) =>
    p.tokens.slice(index.get(c.firstTokenId), index.get(c.lastTokenId)! + 1).filter((t) => t.kind === "word" && !c.removed.includes(t.id) && t.start < to && t.end > from).pop()?.id ?? null;
  if (wordIn(clip, first) !== null) return null;
  return wordIn(prev, last) ?? (spans.length === 1 ? carriedWord(p, prev, index) : null);
}

/** Piece ends as a sound names them: a first piece with no word of its own goes by the word carried into it. */
function soundEnds(p: Project, clip: Clip, index: ReadonlyMap<string, number>): Map<string, PieceEnd> {
  const ends = pieceEnds(p, clip, index);
  const carried = carriedWord(p, clip, index);
  if (carried === null) return ends;
  const lo = index.get(carried)!;
  const own = [...ends.values()].map((e) => e.lo);
  const first = p.tokens.slice(index.get(clip.firstTokenId), index.get(clip.lastTokenId)! + 1).find((t) => t.kind === "word" && !clip.removed.includes(t.id));
  return new Map([[carried, { word: carried, lo, hi: own.length && first ? index.get(first.id)! : Infinity }], ...ends]);
}

const withNudges = (clip: Clip, entries: Array<[string, number]>): Clip => {
  const { cutAt: _old, ...rest } = clip;
  return entries.length ? { ...rest, cutAt: Object.fromEntries(entries) } : rest;
};

/** The clip without nudges that no piece of it ends with (saved by an older version, or about to be split or trimmed). */
export function dropStaleNudges(p: Project, clip: Clip): Clip {
  if (!clip.cutAt) return clip;
  const ends = pieceEnds(p, clip, indexOf(p));
  const all = Object.entries(clip.cutAt);
  const kept = all.filter(([word]) => ends.has(word));
  return kept.length === all.length ? clip : withNudges(clip, kept);
}

const soundOf = (s: Sfx): string => s.builtin ?? s.assetId ?? "";

/** `after` is `before` with one edit made. Returns `after` itself when nothing hung on a cut needs to change. */
export function reconcileCuts(before: Project, after: Project): Project {
  // Another timeline came on screen: nothing was edited, so there is nothing to carry over.
  if (before === after || before.saved?.open !== after.saved?.open) return after;
  if (!after.sfx?.some((s) => s.anchor.on === "cut") && !after.sequence.some((c) => c.cutAt)) return after;
  const reader = (p: Project, read: typeof pieceEnds = pieceEnds) => {
    const index = indexOf(p);
    const seen = new Map<Clip, Map<string, PieceEnd>>();
    return (clip: Clip) => {
      let ends = seen.get(clip);
      if (!ends) { ends = read(p, clip, index); seen.set(clip, ends); }
      return ends;
    };
  };
  const was = reader(before), is = reader(after);
  const soundsWas = reader(before, soundEnds), soundsIs = reader(after, soundEnds);

  let nudged = false;
  const sequence = after.sequence.map((clip) => {
    if (!clip.cutAt) return clip;
    const all = Object.entries(clip.cutAt);
    const kept = all.filter(([word]) => {
      if (!is(clip).has(word)) return false;
      // A nudge that was already there must have belonged to a cut before this edit too: otherwise an edit that makes
      // that word the end of a piece would bring back a nudge nobody can see.
      const same = before.sequence.filter((c) => c.assetId === clip.assetId);
      return !same.some((c) => c.cutAt?.[word] !== undefined) || same.some((c) => was(c).has(word));
    });
    if (kept.length === all.length) return clip;
    nudged = true;
    return withNudges(clip, kept);
  });

  let moved = false;
  const sfx: Sfx[] = [];
  const taken = new Set((after.sfx ?? []).flatMap((s) => (s.anchor.on === "cut" ? [`${s.anchor.clipId} ${s.anchor.wordId} ${soundOf(s)}`] : [])));
  for (const s of after.sfx ?? []) {
    const a = s.anchor;
    const clip = a.on === "cut" ? after.sequence.find((c) => c.id === a.clipId) : undefined;
    const old = a.on === "cut" ? before.sequence.find((c) => c.id === a.clipId) : undefined;
    const from = a.on === "cut" && clip && old && !soundsIs(clip).has(a.wordId) ? soundsWas(old).get(a.wordId) : undefined;
    // The same cut: at the end of the clip still, or removing something of what it removed before.
    const to = from && [...soundsIs(clip!).values()].find((n) => (from.hi === Infinity ? n.hi === Infinity : n.hi !== Infinity && Math.max(from.lo, n.lo) < Math.min(from.hi, n.hi)));
    if (a.on === "cut" && from && !to) {
      // The sound was named by a word of the line before (see carriedWord), and the line no longer runs on from it:
      // it goes to the cut that now ends that line.
      const at = after.sequence.indexOf(clip!);
      const prev = after.sequence[at - 1];
      const order = indexOf(after);
      const end = prev && order.get(a.wordId)! < order.get(clip!.firstTokenId)! && [...is(prev).values()].find((n) => n.hi === Infinity);
      if (end) {
        moved = true;
        const key = `${prev.id} ${end.word} ${soundOf(s)}`;
        if (!taken.has(key)) { taken.add(key); sfx.push({ ...s, anchor: { ...a, clipId: prev.id, wordId: end.word } }); }
        continue;
      }
    }
    if (a.on !== "cut" || !to) { sfx.push(s); continue; }
    moved = true;
    const key = `${a.clipId} ${to.word} ${soundOf(s)}`;
    if (taken.has(key)) continue; // two cuts became one that already has this sound
    taken.add(key);
    sfx.push({ ...s, anchor: { ...a, wordId: to.word } });
  }

  if (!nudged && !moved) return after;
  const next: Project = { ...after, sequence: nudged ? sequence : after.sequence };
  if (moved) { if (sfx.length) next.sfx = sfx; else delete next.sfx; }
  return next;
}
