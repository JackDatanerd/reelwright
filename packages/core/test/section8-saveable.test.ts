// The promise a saved project rests on: whatever a person does in the editor, the result can be saved and reads back as
// it was. Random runs of the real edit functions, with Undo and Redo between them; fast-check shrinks a failure.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as C from "../src";

const VOC = ["um", "so", "this", "is.", "the", "best", "trick!", "watch", "uh", "now?", "like", "free"];
const words = fc.array(fc.record({ text: fc.constantFrom(...VOC), gap: fc.constantFrom(0, 40, 700, 1600), ms: fc.integer({ min: 40, max: 440 }) }), { minLength: 4, maxLength: 20 });
const tokens = (assetId: string, list: { text: string; gap: number; ms: number }[]) => {
  let t = 0;
  const timed = list.map((w) => { const startMs = t + w.gap; t = startMs + w.ms; return { text: w.text, startMs, endMs: t }; });
  return C.transcriptTokens({ assetId, words: timed, durationMs: t + 500 });
};

type Step = { op: number; line: number; a: number; b: number };
const step = fc.record({ op: fc.nat(), line: fc.nat(), a: fc.nat(), b: fc.nat() });

function edit(p: C.Project, s: Step, n: number): C.Project {
  const c = p.sequence[s.line % p.sequence.length]!;
  const first = p.tokens.findIndex((t) => t.id === c.firstTokenId), last = p.tokens.findIndex((t) => t.id === c.lastTokenId);
  const range = p.tokens.slice(first, last + 1);
  const said = range.filter((t) => t.kind === "word"), pauses = range.filter((t) => t.kind === "gap");
  const word = said[s.a % Math.max(1, said.length)] ?? range[0]!, other = said[s.b % Math.max(1, said.length)] ?? word;
  const pause = pauses[s.a % Math.max(1, pauses.length)];
  const any = p.tokens.filter((t) => t.assetId === c.assetId), edge = any[s.a % any.length]!;
  const ops: (() => C.Project)[] = [
    () => C.removeTokens(p, c.id, [word.id]),
    () => C.restoreTokens(p, c.id, c.removed.slice(0, 1)),
    () => C.reorderClip(p, c.id, s.a % p.sequence.length).project,
    () => C.rippleDeleteClip(p, c.id).project,
    () => C.splitClip(p, c.id, word.id, `${c.assetId}-s${n}`).project,
    () => C.joinClips(p, c.id).project,
    () => C.reuseClip(p, c.id, `r${n}`).project,
    () => C.trimClip(p, c.id, s.b % 2 ? "start" : "end", edge.id).project,
    () => C.setClipSpeed(p, c.id, 50 + (s.a % 151), 50 + (s.b % 151)).project,
    () => C.tryEditWord(p, word.id, ["x", "a".repeat(50), "👨‍👩‍👧", "  y  "][s.a % 4]!).project,
    () => C.insertWord(p, c.id, { id: C.newWordId(p, c.assetId), afterTokenId: word.id, text: "new" }).project,
    () => C.setCaptionHidden(p, [word.id], s.b % 2 === 0).project,
    () => C.splitAtWord(p, c.id, word.id).project,
    () => C.mergeAtWord(p, c.id, word.id).project,
    () => C.applyCleanup(p, C.suggestCleanup(p)),
    () => (pause ? C.tightenPauses(p, c.id, [pause.id]) : p),
    () => (pause ? C.setHold(p, pause.id, s.b % 2 === 0) : p),
    () => C.setClipFx(p, c.id, { punch: s.a % 2 === 0, shake: s.b % 2 ? "beat" : null }),
    () => C.addOverlay(p, { id: `o${n}`, clipId: c.id, firstTokenId: word.id, lastTokenId: other.id, assetId: "v", srcStartMs: s.a % 900 }).project,
    () => C.addSfx(p, { builtin: "hit" }, [{ on: "cut", clipId: c.id, wordId: word.id }]).project,
    () => C.setPublish(p, { title: "😀".repeat(s.a % 90), cover: { clipId: c.id, assetId: c.assetId, srcMs: word.start } }),
    () => C.setReframeKey(p, c.id, s.a % 20_000, s.b % 10_001, s.a % 2 ? "9:16" : "4:5").project,
    () => { const lines = C.openingLines(p); return lines.length ? C.moveLineToStart(p, lines[s.a % lines.length]!).project : p; },
    () => C.removeTranscript(p, s.a % 2 ? "a" : "b").project,
  ];
  return ops[s.op % ops.length]!();
}

/** Refusals an edit is allowed to give by throwing. Anything else, "invalid_project" above all, is a fault. */
const REFUSALS = new Set(["no_room", "bad_range", "not_a_word"]);

describe("after any run of edits", () => {
  it("the project can be saved and reads back as it was", () => {
    fc.assert(fc.property(words, words, fc.array(step, { maxLength: 40 }), (first, second, steps) => {
      let h = C.createHistory(C.addTranscript(C.addTranscript(C.emptyProject(), "a", tokens("a", first)).project, "b", tokens("b", second)).project);
      steps.forEach((s, n) => {
        if (s.op % 11 === 0) h = s.a % 2 ? C.undo(h) : C.redo(h);
        else if (h.present.sequence.length) {
          try { h = C.commit(h, edit(h.present, s, n)); }
          catch (e) { if (!(e instanceof C.CoreError && REFUSALS.has(e.code))) throw e; }
        }
        expect(C.saveProblem(h.present)).toBeNull();
      });
      const back = C.parseDocument(JSON.parse(JSON.stringify(C.serializeDocument(h.present))));
      expect(back.ok && back.project).toEqual(h.present);
    }), { numRuns: 300, seed: 8 });
  }, 60_000);
});
