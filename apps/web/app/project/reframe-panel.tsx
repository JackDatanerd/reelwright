"use client";
import { useState } from "react";
import { framingKeys, framingSource, pathAt, pathYAt, hasY, type Clip, type FaceChoice, type Ratio } from "@reelwright/core";
import { REFRAME_TEXT, heightShareOf, keyText, percentOf, shareOf } from "../../lib/reframe";

// Session 14: the Framing section of the inspector. "Whole picture" (Fit, the letterbox) or Fill (a 9:16 window that moves along keys),
// Auto-reframe, a position control that sets a key at the playhead, and the list of keys.

const LISTED = 40;

/** A face is named by where it is in the picture, counted the way the list is ordered. */
function faceName(f: FaceChoice, i: number, of: number): string {
  if (of === 1) return "The person";
  const x = f.box.x + f.box.w / 2, y = f.box.y + f.box.h / 2;
  const across = x < 333 ? "left" : x > 667 ? "right" : "middle";
  const down = y < 333 ? "top " : y > 667 ? "bottom " : "";
  return `Person ${i + 1} (${down}${across})`;
}

export interface AutoState { kind: "idle" | "working" | "problem" | "done"; text: string; percent?: number }
export interface ReframePanelProps {
  clip: Clip | null;
  label: string;
  /** The playhead as a source time of this clip, or null when it is outside the clip. */
  srcMs: number | null;
  source: { w: number; h: number } | null;
  auto: AutoState;
  disabled: boolean;
  onFit: () => void;
  onFill: () => void;
  onAuto: () => void;
  onSetPercent: (pct: number) => void;
  onRemoveKey: (t: number) => void;
  onGoKey: (t: number) => void;
  /** Session 17: the output shape being edited. */
  ratio?: Ratio;
  /** Move the window up or down at the playhead. */
  onSetHeight?: (pct: number) => void;
  /** 4:5 and 1:1 only: drop this shape's own framing. */
  onFollow?: () => void;
  /** Stop looking for faces. */
  onCancel?: () => void;
  /** Auto-reframe every clip that has no crop here yet. */
  onAutoAll?: () => void;
  /** Throw away what was found and look for faces again. */
  onRescan?: () => void;
  /** The line reaches past what Auto-reframe followed. */
  short?: boolean;
  /** The faces found at the playhead; null when they have not been read yet. */
  faces?: readonly FaceChoice[] | null;
  /** Show this face (null = the whole picture) from the playhead to the next cut. */
  onShowFace?: (face: FaceChoice | null) => void;
}

export function ReframePanel({ clip, label, srcMs, source, auto, disabled, onFit, onFill, onAuto, onSetPercent, onRemoveKey, onGoKey, ratio = "9:16", onSetHeight, onFollow, onCancel, onAutoAll, onRescan, short = false, faces = null, onShowFace }: ReframePanelProps) {
  const [drag, setDrag] = useState<number | null>(null);
  const [dragY, setDragY] = useState<number | null>(null);
  if (!clip) return <p className="muted">Select a clip, or move the playhead into one, to set its framing.</p>;
  const keys = framingKeys(clip, ratio) ?? [];
  const from = framingSource(clip, ratio);
  const other = ratio !== "9:16";
  const fill = keys.length > 0;
  const here = fill && srcMs !== null ? percentOf(pathAt(keys, srcMs)) : 50;
  const shown = drag ?? here;
  const nothingToPan = fill && source !== null && shareOf(source.w, source.h, ratio) >= 0.99; // as core's nothingToCrop decides
  // A video taller than the output loses its top and bottom, at 9:16 too.
  const canMoveDown = fill && source !== null && heightShareOf(source.w, source.h, ratio) < 0.99;
  const hereY = canMoveDown && srcMs !== null && hasY(keys) ? percentOf(pathYAt(keys, srcMs)) : 50;
  const shownY = dragY ?? hereY;
  const commitY = () => { if (dragY !== null) { onSetHeight?.(dragY); setDragY(null); } };
  const commit = () => { if (drag !== null) { onSetPercent(drag); setDrag(null); } };
  const busy = auto.kind === "working";
  // A long video has thousands of positions: the list shows those around the playhead.
  const nearest = srcMs === null ? 0 : Math.max(0, keys.findIndex((k) => k.t >= srcMs));
  const from0 = Math.max(0, Math.min(nearest - LISTED / 2, keys.length - LISTED));
  const listed = keys.slice(from0, from0 + LISTED);
  return (
    <div className="reframe" data-testid="reframe-panel">
      <p className="muted reframe-clip">For: {label}{other ? ` · ${ratio}` : ""}</p>
      {other && (
        <div className="row">
          <p className="muted" data-testid="framing-source">{from === "follows" ? REFRAME_TEXT.follows(ratio) : REFRAME_TEXT.ownFraming(ratio)}</p>
          {from !== "follows" && <button className="secondary" disabled={disabled} onClick={onFollow}>Same as 9:16</button>}
        </div>
      )}
      <div className="seg" role="group" aria-label="Framing">
        <button aria-pressed={!fill} disabled={disabled || (!fill && !(other ? from === "follows" : !clip.wholePicture))} onClick={onFit} title={REFRAME_TEXT.fitHelp}>Whole picture</button>
        <button aria-pressed={fill} disabled={disabled || fill} onClick={onFill} title={REFRAME_TEXT.fillHelp}>Fill the frame</button>
      </div>
      <p className="muted">{fill ? (other ? REFRAME_TEXT.fillWindow : REFRAME_TEXT.fillHelp) : REFRAME_TEXT.fitHelp}</p>
      <button className="secondary" disabled={disabled || busy} onClick={onAuto} title="Finds the faces and keeps whoever is talking in the frame">{busy ? `Looking for faces…${auto.percent === undefined ? "" : ` ${auto.percent}%`}` : "Auto-reframe (follows who is talking)"}</button>
      {onAutoAll && <button className="secondary" disabled={disabled || busy} onClick={onAutoAll} title="Clips without crop positions of their own, and lines lengthened since they were followed">Reframe every clip</button>}
      {short && <p className="muted" data-testid="reframe-short">{REFRAME_TEXT.short}</p>}
      {onRescan && <button className="secondary" disabled={disabled || busy} onClick={onRescan} title="Uses one of today's face searches">Find faces again</button>}
      {busy && onCancel && <button className="secondary" onClick={onCancel}>Stop looking</button>}
      <p className={auto.kind === "problem" ? "error" : "muted"} role={auto.kind === "problem" ? "alert" : "status"} data-testid="reframe-status">{auto.kind === "working" ? REFRAME_TEXT.working : auto.text}</p>
      {faces && onShowFace && srcMs !== null && (
        <div className="field" data-testid="face-choices">
          <label>Who is on screen from here to the next cut</label>
          <div className="row">
            {faces.map((f, i) => (
              <button key={`${f.box.x}-${f.box.y}`} className="secondary" disabled={disabled} onClick={() => onShowFace(f)}>{faceName(f, i, faces.length)}</button>
            ))}
            <button className="secondary" disabled={disabled} onClick={() => onShowFace(null)}>Everyone</button>
          </div>
          {faces.length === 0 && <p className="muted">No face was found at this moment.</p>}
        </div>
      )}
      {fill && (
        <>
          <div className="field">
            <label htmlFor="reframe-pos">Crop position at the playhead</label>
            <input id="reframe-pos" type="range" min={0} max={100} step={1} value={shown} disabled={disabled || srcMs === null || nothingToPan}
              aria-valuetext={`${shown}% across`}
              onChange={(e) => setDrag(Number(e.currentTarget.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
            <div className="row">
              <button className="secondary" disabled={disabled || srcMs === null || nothingToPan} onClick={() => onSetPercent(Math.max(0, here - 2))} aria-label="Move the crop 2% left at the playhead">◀ 2%</button>
              <span className="muted">{shown}% across</span>
              <button className="secondary" disabled={disabled || srcMs === null || nothingToPan} onClick={() => onSetPercent(Math.min(100, here + 2))} aria-label="Move the crop 2% right at the playhead">2% ▶</button>
            </div>
            {srcMs === null && <p className="muted">Move the playhead into this clip to set a position.</p>}
          </div>
          {canMoveDown && (
            <div className="field">
              <label htmlFor="reframe-height">Height of the crop at the playhead</label>
              <input id="reframe-height" type="range" min={0} max={100} step={1} value={shownY} disabled={disabled || srcMs === null}
                aria-valuetext={`${shownY}% down`}
                onChange={(e) => setDragY(Number(e.currentTarget.value))} onPointerUp={commitY} onKeyUp={commitY} onBlur={commitY} />
              <div className="row">
                <button className="secondary" disabled={disabled || srcMs === null} onClick={() => onSetHeight?.(Math.max(0, hereY - 2))} aria-label="Move the crop 2% up at the playhead">▲ 2%</button>
                <span className="muted">{shownY}% down</span>
                <button className="secondary" disabled={disabled || srcMs === null} onClick={() => onSetHeight?.(Math.min(100, hereY + 2))} aria-label="Move the crop 2% down at the playhead">2% ▼</button>
              </div>
            </div>
          )}
          {nothingToPan && !canMoveDown ? <p className="muted">{other ? REFRAME_TEXT.alreadyShaped : REFRAME_TEXT.already}</p> : !nothingToPan && <p className="muted">{REFRAME_TEXT.softer}</p>}
          {keys.length > LISTED && <p className="muted">Showing {listed.length} of {keys.length} positions, around the playhead.</p>}
          <ul className="reframe-keys" aria-label="Crop positions">
            {listed.map((k) => (
              <li key={k.t}>
                <span>{keyText(k)}</span>
                <button className="secondary" onClick={() => onGoKey(k.t)} aria-label={`Go to the crop position at ${keyText(k)}`}>Go</button>
                <button className="secondary" disabled={disabled} onClick={() => onRemoveKey(k.t)} aria-label={`Remove the crop position at ${keyText(k)}`}>Remove</button>
              </li>
            ))}
          </ul>
          <p className="muted">Moving the slider adds a position at the playhead; the crop glides in a straight line between positions. Removing the last one goes back to Fit.</p>
        </>
      )}
    </div>
  );
}

