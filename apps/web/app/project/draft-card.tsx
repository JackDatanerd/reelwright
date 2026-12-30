"use client";
// Session 15: what the one-click draft did, and the opening-line suggestion to accept or reject.
import { HOOK_MESSAGE, type DraftReport, type HookCandidate } from "@reelwright/core";

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const FRAMING_TEXT: Record<DraftReport["framing"], string> = {
  followed: "Framing: the crop follows the main face (Framing in the inspector).",
  kept: "Framing: you had already set it, so it was left alone.",
  tall: "Framing: the video is already tall, so nothing was cropped.",
  no_face: "Framing: no face was found, so the whole picture is shown.",
  unavailable: "Framing: skipped, the whole picture is shown.",
  full: "Framing: the project is too large to hold more crop positions, so not every line was framed.",
};

export interface DraftCardProps {
  report: DraftReport;
  /** Why the face step was skipped, when it was. */
  note: string;
  /** The one opening line to offer now, or null when there are none (left). */
  hook: HookCandidate | null;
  /** True when the draft is still the newest edit, so one Undo takes all of it back. */
  canUndoDraft: boolean;
  disabled: boolean;
  hookProblem: keyof typeof HOOK_MESSAGE | null;
  onUndoDraft: () => void;
  onAcceptHook: (c: HookCandidate) => void;
  onRejectHook: (c: HookCandidate) => void;
  onDismiss: () => void;
}

export function DraftCard({ report, note, hook, canUndoDraft, disabled, hookProblem, onUndoDraft, onAcceptHook, onRejectHook, onDismiss }: DraftCardProps) {
  const nothing = report.fillersCut === 0 && report.pausesShortened === 0;
  return (
    <section className="draft" aria-label="Draft" data-testid="draft-card">
      <h3>Your draft is ready</h3>
      <ul>
        <li data-testid="draft-cleanup">{nothing ? "Clean-up: no fillers or long pauses to remove." : `Clean-up: cut ${plural(report.fillersCut, "filler", "fillers")}, shortened ${plural(report.pausesShortened, "pause", "pauses")}, took out ${secs(report.savedMs)}.`}</li>
        <li data-testid="draft-framing">{FRAMING_TEXT[report.framing]}</li>
      </ul>
      {note && <p className="muted" role="status">{note}</p>}
      <div className="row">
        <button className="secondary" disabled={disabled || !canUndoDraft} onClick={onUndoDraft} title={canUndoDraft ? "Back to the plain transcript, in one step" : "You have edited since. Use Undo to step back."}>Undo draft</button>
        <button className="secondary" onClick={onDismiss}>Hide this</button>
      </div>
      <p className="muted">Nothing is final. “Bring all cuts back” restores the clean-up, “Whole picture” restores the framing, and Undo steps back through every change.</p>
      <div data-testid="draft-hook">
        {hook ? (
          <>
            <h3>Try this as the opening</h3>
            <p className="hook-line">“{hook.text}”</p>
            <p className="muted">{hook.why} This is a rule over your own words, not a prediction of how it will perform.</p>
            <div className="row">
              <button disabled={disabled} onClick={() => onAcceptHook(hook)}>Use as the opening</button>
              <button className="secondary" onClick={() => onRejectHook(hook)}>Not this one</button>
            </div>
            {hookProblem && <p className="error" role="alert">{HOOK_MESSAGE[hookProblem]}</p>}
          </>
        ) : <p className="muted">No more opening lines to suggest.</p>}
      </div>
    </section>
  );
}
