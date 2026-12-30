"use client";
// Session 20 (SPEC 13.7): the effects of one clip (the selected one, else the one under the playhead). Every number
// shown is the fixed one that preview and export use.
import { FX, type Clip, type FxSpan, type Project } from "@reelwright/core";
import type { BeatState } from "../../lib/beats";

export interface FxChange { punch?: boolean; punchOn?: "beat" | "hit" | null; whip?: boolean; shake?: "beat" | "hit" | null; flash?: "beat" | "hit" | null }

export interface EffectsPanelProps {
  project: Project;
  clip: Clip | null;
  label: string;
  /** This clip's span, as preview and export will use it. */
  span: FxSpan | null;
  beats: BeatState;
  missing: boolean;
  disabled: boolean;
  /** The clip is what the video opens on (an emptied line before it does not count). */
  atStart?: boolean;
  change: (clipId: string, change: FxChange) => void;
  useTrackTimes: () => void;
}

export function EffectsPanel({ project, clip, label, span, beats, missing, disabled, atStart, change, useTrackTimes }: EffectsPanelProps) {
  if (!clip) return <p className="muted">Select a clip on the timeline.</p>;
  const first = atStart ?? project.sequence[0]?.id === clip.id;
  const answered = beats.kind === "ready" || beats.kind === "none";
  const when = (kind: "punchOn" | "shake" | "flash", name: string) => {
    const value = clip.fx?.[kind] ?? "";
    const fires = span?.[kind === "punchOn" ? "punches" : kind]?.length ?? 0;
    return (
      <div className="field">
        <label htmlFor={`fx-${kind}`}>{name}</label>
        <select id={`fx-${kind}`} value={value} disabled={disabled || (!project.music && value === "")} onChange={(e) => change(clip.id, { [kind]: e.currentTarget.value === "" ? null : (e.currentTarget.value as "beat" | "hit") })}>
          <option value="">Off</option>
          <option value="beat" disabled={!project.music || !answered || beats.kind === "none"}>On the music's beats</option>
          <option value="hit" disabled={!project.music || !answered}>On hits in the music</option>
        </select>
        {value !== "" && !missing && <span className="muted" data-testid={`fx-${kind}-count`}>Fires {fires} {fires === 1 ? "time" : "times"} in this clip.</span>}
      </div>
    );
  };
  return (
    <div data-testid="effects">
      <p className="muted">{label}</p>
      <label className="check"><input type="checkbox" checked={clip.fx?.punch === true} disabled={disabled} onChange={(e) => change(clip.id, { punch: e.currentTarget.checked })} /> Punch in ({Math.round((FX.punchZoom - 1) * 100)}% closer)</label>
      <label className="check"><input type="checkbox" checked={clip.fx?.whip === true && !first} disabled={disabled || first} onChange={(e) => change(clip.id, { whip: e.currentTarget.checked })} /> Whip-pan into this clip</label>
      {first && <p className="muted">The first clip has nothing to whip from.</p>}
      {when("punchOn", "Zoom pulse")}
      {when("shake", "Shake")}
      {when("flash", "Glow flash")}
      {!project.music && <p className="muted">Add music to fire effects on its beats or hits.</p>}
      {project.music && beats.kind === "working" && <p className="muted" role="status">Listening to the track…</p>}
      {project.music && beats.kind === "error" && <p className="muted">The track could not be read, so it has no beats or hits.</p>}
      {project.music && missing && (
        <>
          <p className="warn" role="status">The music changed, so effects on its beats and hits have no times yet.</p>
          <button className="secondary" disabled={disabled || !answered} onClick={useTrackTimes}>Use this track's beats and hits</button>
        </>
      )}
      <p className="muted">Flashes are kept at least {FX.flashGapMs} ms apart (no more than three a second). Captions are not moved or flashed.</p>
    </div>
  );
}
