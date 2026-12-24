"use client";
// Session 22: how fast one clip plays (the selected one, else the one under the playhead). One choice for a steady speed;
// a second one turns it into a ramp that runs evenly across the line.
import { SPEED, clipSourceRange, speedAt, type Clip, type Project } from "@reelwright/core";

const CHOICES = [50, 75, 100, 125, 150, 175, 200];
export const speedText = (pct: number): string => `${pct / 100}×`;

/** A clip's speed where it starts and where it ends, in percent. Both 100 for a clip with none. */
export function clipSpeedEnds(project: Project, clip: Clip): { from: number; to: number } {
  const range = clipSourceRange(project, clip);
  if (!range || !clip.speed) return { from: 100, to: 100 };
  return { from: Math.round(speedAt(clip.speed, range.start) * 100), to: Math.round(speedAt(clip.speed, range.end) * 100) };
}

export interface SpeedPanelProps {
  project: Project;
  clip: Clip | null;
  label: string;
  /** How long the clip lasts on the timeline now (ms). */
  lengthMs: number;
  disabled: boolean;
  change: (clipId: string, from: number, to: number) => void;
}

export function SpeedPanel({ project, clip, label, lengthMs, disabled, change }: SpeedPanelProps) {
  if (!clip) return <p className="muted">Select a clip on the timeline.</p>;
  const { from, to } = clipSpeedEnds(project, clip);
  // Half of a split ramp starts or ends between the usual choices, so its own value is offered too.
  const options = (now: number) => [...new Set([...CHOICES, now])].filter((v) => v >= SPEED.minPct && v <= SPEED.maxPct).sort((a, b) => a - b);
  const pick = (id: string, name: string, value: number, set: (v: number) => void) => (
    <div className="field">
      <label htmlFor={id}>{name}</label>
      <select id={id} value={value} disabled={disabled} onChange={(e) => set(Number(e.currentTarget.value))}>
        {options(value).map((v) => <option key={v} value={v}>{speedText(v)}</option>)}
      </select>
    </div>
  );
  return (
    <div data-testid="speed">
      <p className="muted">{label}</p>
      {/* Changing the start of a steady speed keeps it steady; a ramp keeps its end. */}
      {pick("speed-from", "Speed", from, (v) => change(clip.id, v, from === to ? v : to))}
      {pick("speed-to", "Ramp to", to, (v) => change(clip.id, from, v))}
      <p className="muted" role="status" data-testid="speed-length">This clip now lasts {(lengthMs / 1000).toFixed(1)} s. Voices keep their pitch.</p>
      <p className="muted">To speed up part of a line, split the clip first (S). B-roll and music stay at normal speed.</p>
    </div>
  );
}
