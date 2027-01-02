"use client";
// When a caption appears and leaves. The words keep their own times; only the caption's showing is moved.
import { movedCaptionWords, resetCaptionTiming, setCaptionEdge, type Caption, type CaptionOptions, type HistoryMerge, type Project } from "@reelwright/core";

const STEP_MS = 100;
const s = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

export function CaptionTimingPanel({ project, captions, options, playheadMs, disabled, apply }: {
  project: Project;
  captions: readonly Caption[];
  options: CaptionOptions;
  playheadMs: number;
  disabled: boolean;
  apply: (next: Project, merge?: HistoryMerge) => void;
}) {
  const c = captions.find((x) => playheadMs >= x.start && playheadMs < x.end);
  const moved = movedCaptionWords(project);
  const nudge = (edge: "start" | "end", by: number) => {
    if (c) apply(setCaptionEdge(project, c.firstTokenId, edge, c[edge] + by, options), { key: `caption-${edge}-${c.firstTokenId}`, at: Date.now() });
  };
  return (
    <div data-testid="caption-timing">
      <p className="muted">{c ? `“${c.text}” shows from ${s(c.start)} to ${s(c.end)}.` : "Move the playhead onto a caption to change when it appears and leaves."}</p>
      {(["start", "end"] as const).map((edge) => (
        <div className="row" role="group" aria-label={edge === "start" ? "Caption start" : "Caption end"} key={edge}>
          <span>{edge === "start" ? "Appears" : "Leaves"}</span>
          <button className="secondary" disabled={disabled || !c} onClick={() => nudge(edge, -STEP_MS)}>Earlier</button>
          <button className="secondary" disabled={disabled || !c} onClick={() => nudge(edge, STEP_MS)}>Later</button>
        </div>
      ))}
      <button className="secondary" disabled={disabled || moved === 0} onClick={() => apply(resetCaptionTiming(project))}>Reset all caption timing</button>
    </div>
  );
}
