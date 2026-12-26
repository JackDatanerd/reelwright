"use client";
// Session 18b (SPEC 13.5): paste a transcript or SRT. With a script it fixes spelling (reviewed, one undo step);
// for a clip with no transcription it builds the script from SRT cues.
import { useMemo, useState } from "react";
import { PASTE_MESSAGE, addPastedCues, applySpelling, looksLikeSrt, reviewSpelling, type Project, type SpellingChange } from "@reelwright/core";

export interface PasteTarget { id: string; filename: string; durationMs: number }

export const PASTE_TEXT = {
  tooLong: "That text is too long to compare with this script.",
  nothing: "No changes: every word that matched is already spelled as pasted.",
  noTimes: "This clip has no transcription, so the times must come from an SRT. Paste an SRT, or transcribe the clip first.",
  estimated: "Some word times are estimated from SRT cues, not measured. Listen before you cut.",
} as const;

export interface PastePanelProps {
  project: Project;
  /** Ready clips with no transcript and none on the way. */
  targets: readonly PasteTarget[];
  disabled: boolean;
  apply: (next: Project, note: string) => void;
}

const SHOWN = 30;
const list = (words: string[]) => `${words.slice(0, SHOWN).join(" ")}${words.length > SHOWN ? ` … (${words.length} in all)` : ""}`;

export function PastePanel({ project, targets, disabled, apply }: PastePanelProps) {
  const [text, setText] = useState("");
  const [reviewing, setReviewing] = useState(false);
  // Changes whose box was clicked. A replacement is a guess and starts unticked; everything else starts ticked.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const [target, setTarget] = useState("");
  const [problem, setProblem] = useState("");
  // Worked out from the current project, so an edit or an Undo made during the review cannot leave it stale.
  const review = useMemo(() => (reviewing ? reviewSpelling(project, text) : null), [reviewing, project, text]);
  const free = targets.filter((t) => !project.tokens.some((x) => x.assetId === t.id));
  const chosen = free.find((t) => t.id === target) ?? free[0];
  const hasWords = project.tokens.some((t) => t.kind === "word");
  const srt = useMemo(() => looksLikeSrt(text), [text]);
  const isTicked = (c: SpellingChange) => (c.kind === "replacement") === flipped.has(c.tokenId);
  const ticked = review?.changes.filter(isTicked) ?? [];
  const reset = () => { setReviewing(false); setFlipped(new Set()); setProblem(""); };

  const build = () => {
    if (!chosen) return;
    const r = addPastedCues(project, chosen.id, text, chosen.durationMs);
    if (!r.changed || !r.report) { setProblem(r.problem ? PASTE_MESSAGE[r.problem] : ""); return; }
    const { cues, words, skipped, overlapped, pastEnd } = r.report;
    const also = [skipped && `${skipped} left out`, overlapped && `${overlapped} overlapping start times moved`, pastEnd && `${pastEnd} ran past the end of the video`].filter(Boolean).join(", ");
    apply(r.project, `Added ${words} words from ${cues} ${cues === 1 ? "cue" : "cues"}. Word times are estimated.${also ? ` Cues: ${also}.` : ""} Undo takes it back.`);
    setText(""); reset();
  };
  const fix = () => {
    const r = applySpelling(project, ticked);
    if (!r.changed) return;
    apply(r.project, `Changed ${ticked.length} ${ticked.length === 1 ? "word" : "words"}. No time was moved. Undo takes it back.`);
    setText(""); reset();
  };

  return (
    <details className="paste">
      <summary>Paste a transcript or SRT</summary>
      {project.tokens.some((t) => t.estimated) && <p className="muted">{PASTE_TEXT.estimated}</p>}
      <textarea aria-label="Transcript or SRT" rows={6} value={text} onChange={(e) => { setText(e.currentTarget.value); reset(); }} placeholder="Paste text to fix spelling, or an SRT" />
      <div className="row">
        {hasWords && <button className="secondary" disabled={disabled || !text.trim()} onClick={() => { setProblem(""); setFlipped(new Set()); setReviewing(true); }}>Review spelling changes</button>}
        {chosen && (
          <>
            {free.length > 1 && (
              <select aria-label="Clip for the SRT" value={chosen.id} onChange={(e) => { setTarget(e.currentTarget.value); setProblem(""); }}>
                {free.map((t) => <option key={t.id} value={t.id}>{t.filename}</option>)}
              </select>
            )}
            <button className="secondary" disabled={disabled || !srt} onClick={build}>Use SRT as the script of {chosen.filename}</button>
          </>
        )}
      </div>
      {!hasWords && !chosen && <p className="muted">Upload a clip first.</p>}
      {chosen && !!text.trim() && !srt && <p className="muted">{PASTE_TEXT.noTimes}</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
      {review && (
        <div className="paste-review" aria-label="Spelling changes" role="group">
          {review.problem === "too_long" ? <p className="error" role="alert">{PASTE_TEXT.tooLong}</p> : (
            <>
              <p className="muted">{review.matched} words matched.{review.changes.length === 0 && review.matched > 0 ? ` ${PASTE_TEXT.nothing}` : ""}</p>
              <ul>
                {review.changes.map((c) => (
                  <li key={c.tokenId}>
                    <label>
                      <input type="checkbox" checked={isTicked(c)} onChange={() => setFlipped((u) => { const n = new Set(u); if (!n.delete(c.tokenId)) n.add(c.tokenId); return n; })} />
                      {" "}{c.from} → {c.to}{c.kind === "style" ? <span className="muted"> (capitals or punctuation)</span> : c.kind === "replacement" ? <span className="muted"> (a different word: tick if it is what was said)</span> : null}
                    </label>
                  </li>
                ))}
              </ul>
              {review.changes.some((c) => c.kind === "style") && (
                <button className="secondary" onClick={() => setFlipped(new Set(review.changes.filter((c) => c.kind === "style").map((c) => c.tokenId)))}>Tick spelling changes only</button>
              )}
              {review.extra.length > 0 && <p className="muted">Pasted but not in the recording (not added): {list(review.extra)}</p>}
              {review.missing.length > 0 && <p className="muted">In the recording but not in your paste (not cut): {list(review.missing)}</p>}
              {review.changes.length > 0 && <button disabled={disabled || ticked.length === 0} onClick={fix}>Change {ticked.length} {ticked.length === 1 ? "word" : "words"}</button>}
            </>
          )}
        </div>
      )}
    </details>
  );
}
