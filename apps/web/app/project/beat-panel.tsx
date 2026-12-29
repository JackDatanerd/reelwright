"use client";
// Session 19 (SPEC 13.6): beat sync, nudge to beat, auto-cut to beat (reviewed before anything changes) and Loop beat.
import { useMemo, useState } from "react";
import { BEAT_TOLERANCE_MS, beatSync, createTimeMap, cutsOf, nearestBeat, onBeat, suggestBeatCuts, type Cut, type LoopUnit, type Project, type TempoChoice } from "@reelwright/core";
import { BEAT_TEXT, type BeatState } from "../../lib/beats";

const at = (ms: number) => `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(2).padStart(5, "0")}`;
const off = (from: number, to: number) => `${Math.abs(to - from)} ms ${to > from ? "later" : "earlier"}`;
const SHOWN = 20;

export interface BeatPanelProps {
  project: Project;
  state: BeatState;
  disabled: boolean;
  retry: () => void;
  /** Count the beats at half or double speed, or as heard (null). */
  setTempo: (tempo: TempoChoice | null) => void;
  nudge: (cut: Cut) => void;
  apply: (next: Project, moved: number) => void;
  goTo: (ms: number) => void;
  loop: LoopUnit | null;
  setLoop: (unit: LoopUnit | null) => void;
  /** The beat nearest the playhead starts a bar. */
  setBar: () => void;
}

export function BeatPanel({ project, state, disabled, retry, setTempo, nudge, apply, goTo, loop, setLoop, setBar }: BeatPanelProps) {
  const [open, setOpen] = useState(false);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const beats = state.kind === "ready" ? state.grid.beats : null;
  const cuts = useMemo(() => (beats ? cutsOf(createTimeMap(project), project) : []), [project, beats]);
  const plan = useMemo(() => (open && beats ? suggestBeatCuts(project, beats, unticked) : null), [open, project, beats, unticked]);

  if (state.kind === "working") return <p className="muted" role="status">{BEAT_TEXT.working}</p>;
  if (state.kind === "none") return <p className="muted" role="status">{BEAT_TEXT.none}</p>;
  if (state.kind === "error") return (<><p className="error" role="alert">{BEAT_TEXT.error}</p><button className="secondary" onClick={retry}>Try again</button></>);
  if (!beats || state.kind !== "ready") return null;

  const sync = beatSync(cuts.map((c) => c.at), beats);
  const late = cuts.filter((c) => !onBeat(beats, c.at));
  const chosen = plan?.suggestions.filter((s) => s.chosen) ?? [];
  const tick = (id: string, on: boolean) => {
    const next = new Set(unticked);
    if (on) next.delete(id); else next.add(id);
    setUnticked(next);
  };
  return (
    <div data-testid="beats">
      <p data-testid="bpm">{Math.round(state.grid.bpm)} BPM <span className="muted">{project.music?.tempo ? "as you set it" : "measured from the track"}</span></p>
      <div className="field"><label htmlFor="beat-tempo">Tempo sounds wrong?</label>
        <select id="beat-tempo" value={project.music?.tempo ?? ""} disabled={disabled} onChange={(e) => setTempo((e.currentTarget.value || null) as TempoChoice | null)}>
          <option value="">As measured</option>
          <option value="half">Half as fast</option>
          <option value="half_off">Half as fast, on the other beats</option>
          <option value="double">Twice as fast</option>
        </select></div>
      <p role="status" data-testid="beat-sync">
        {sync.percent === null ? "Beat sync: there are no cuts yet." : `Beat sync: ${Math.round(sync.percent)}% (${sync.onBeat} of ${sync.cuts} ${sync.cuts === 1 ? "cut" : "cuts"} within ${BEAT_TOLERANCE_MS} ms of a beat).`}
      </p>
      {late.length > 0 && (
        <ul className="list" aria-label="Cuts off the beat">
          {late.slice(0, SHOWN).map((c) => {
            const beat = nearestBeat(beats, c.at)!;
            return (
              <li key={`${c.clipId}:${c.srcEnd}`}>
                <button className="secondary" aria-label={`Go to the cut at ${at(c.at)}`} onClick={() => goTo(c.at)}>{at(c.at)}</button>
                <span className="muted">beat {off(c.at, beat)}</span>
                <button className="secondary" aria-label={`Nudge to beat: cut at ${at(c.at)}`} disabled={disabled} onClick={() => nudge(c)}>Nudge to beat</button>
              </li>
            );
          })}
        </ul>
      )}
      {late.length > SHOWN && <p className="muted">And {late.length - SHOWN} more.</p>}
      <div className="row">
        <button className="secondary" disabled={disabled || late.length === 0} aria-expanded={open} onClick={() => { setOpen(!open); setUnticked(new Set()); }}>{open ? "Close auto-cut" : "Auto-cut to beat"}</button>
      </div>
      {plan && !disabled && (plan.suggestions.length === 0 ? <p className="muted" data-testid="beat-none">No cut can be moved in a way that puts more cuts on a beat without going into a word.</p> : (
        <div data-testid="beat-review">
          <ul className="list" aria-label="Suggested cut moves">
            {plan.suggestions.map((s) => (
              <li key={s.id}>
                <label><input type="checkbox" checked={s.chosen} onChange={(e) => tick(s.id, e.currentTarget.checked)} /> {s.word ? `Cut after “${s.word}”` : "Cut after a pause"} at {at(s.fromMs)}: {off(s.fromMs, s.toMs)}</label>
              </li>
            ))}
          </ul>
          <p className="muted" data-testid="beat-preview">On a beat now: {plan.before.onBeat} of {plan.before.cuts}. With the ticked moves: {plan.after.onBeat} of {plan.after.cuts}. Each move also shifts every later cut.</p>
          <div className="row">
            <button disabled={chosen.length === 0} onClick={() => { apply(plan.project, chosen.length); setOpen(false); setUnticked(new Set()); }}>Move {chosen.length} {chosen.length === 1 ? "cut" : "cuts"}</button>
          </div>
        </div>
      ))}
      <div className="row" role="group" aria-label="Loop beat">
        <button className="secondary" aria-pressed={loop === "beat"} onClick={() => setLoop(loop === "beat" ? null : "beat")}>Loop beat</button>
        <button className="secondary" aria-pressed={loop === "four"} onClick={() => setLoop(loop === "four" ? null : "four")}>Loop 4 beats</button>
        <button className="secondary" disabled={disabled} onClick={setBar}>A bar starts here</button>
      </div>
      <p className="muted">Nudge only moves a cut inside the silence beside it. Loop repeats the preview around the playhead and changes nothing. The detector finds beats, not bars: move to a first beat and press “A bar starts here” so Loop 4 beats lines up.</p>
    </div>
  );
}
