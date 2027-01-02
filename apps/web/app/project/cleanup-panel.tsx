"use client";
// Session 10: review suggested removals before anything changes, and the sound settings for the export.
import { useMemo, useState } from "react";
import { audioSettings, createTimeMap, declinedSuggestions, heldPauses, keptFillers, pickSuggestion, suggestCleanup, suggestionTicked, timelineOfSource, type AudioSettings, type CleanupSuggestion, type Project } from "@reelwright/core";

const secs = (ms: number) => `${(ms / 1000).toFixed(ms < 1000 ? 2 : 1)}s`;
const describe = (s: CleanupSuggestion) => (s.kind === "filler" ? `Cut “${s.text}”` : `Shorten a pause, ${secs(s.fromMs)} → ${secs(s.toMs)}`);
const at = (ms: number) => `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(1).padStart(4, "0")}`;

export interface CleanupPanelProps {
  project: Project;
  disabled: boolean;
  /** The id of the suggestion being listened to. */
  listening: string | null;
  /** Play one suggestion; `fillers` are the ticked ones a pause was worked out with. */
  listen: (s: CleanupSuggestion | null, fillers?: CleanupSuggestion[]) => void;
  /** Remove what is ticked and remember what was unticked. */
  apply: (chosen: CleanupSuggestion[], declined: CleanupSuggestion[]) => void;
  /** Offer the fillers kept earlier once more. */
  offerAgain: () => void;
}

/** Sound settings for the export (Session 10). They live in the inspector since Session 12b. */
export function AudioPanel({ project, setAudio }: { project: Project; setAudio: (next: AudioSettings) => void }) {
  const audio = audioSettings(project);
  return (
    <>
      <label className="check"><input type="checkbox" checked={audio.loudness} onChange={(e) => setAudio({ ...audio, loudness: e.currentTarget.checked })} /> Even loudness</label>
      <label className="check"><input type="checkbox" checked={audio.denoise} onChange={(e) => setAudio({ ...audio, denoise: e.currentTarget.checked })} /> Reduce background noise</label>
      <p className="muted">Loudness and noise reduction are applied to the exported video only. The preview plays the original sound.</p>
    </>
  );
}

export function CleanupPanel({ project, disabled, listening, listen, apply, offerAgain }: CleanupPanelProps) {
  const [open, setOpen] = useState(false);
  // What the person ticked or unticked by hand. Without that, everything is ticked except cuts at guessed times.
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map());
  const { list, unticked } = useMemo(() => {
    const off = (s: CleanupSuggestion) => !suggestionTicked(picked, s);
    if (!open) return { list: [] as CleanupSuggestion[], unticked: new Set<string>() };
    const found = suggestCleanup(project, new Set(suggestCleanup(project).filter(off).map((s) => s.id)));
    return { list: found, unticked: new Set(found.filter(off).map((s) => s.id)) };
  }, [open, project, picked]);
  const chosen = list.filter((s) => !unticked.has(s.id));
  const declined = declinedSuggestions(picked, list);
  const kept = open ? keptFillers(project) : 0;
  // Where each one is in the video as it plays now, not in the file it was filmed into.
  const tm = useMemo(() => (open ? createTimeMap(project) : null), [open, project]);
  const when = (s: CleanupSuggestion) => at(tm ? timelineOfSource(tm, s.clipId, s.srcMs) : 0);
  const held = useMemo(() => (open ? heldPauses(project) : 0), [open, project]);
  const tick = (s: CleanupSuggestion, on: boolean) => setPicked(pickSuggestion(picked, s, on));
  return (
    <div className="cleanup">
      <div className="row">
        <button className="secondary" disabled={disabled} aria-expanded={open} onClick={() => { listen(null); setOpen(!open); }}>{open ? "Close clean-up" : "Clean up fillers and pauses"}</button>
      </div>
      {open && !disabled && held > 0 && <p className="muted">{held} long {held === 1 ? "pause is" : "pauses are"} held and {held === 1 ? "stays" : "stay"} at full length: you held or unticked {held === 1 ? "it" : "them"}, or a laugh or another sound was heard there. Click a held pause in the script to let it go.</p>}
      {open && !disabled && (list.length === 0 ? <p className="muted">No fillers or long pauses to remove.</p> : (
        <>
          <ul className="list" aria-label="Suggested removals">
            {list.map((s) => (
              <li key={s.id}>
                <label><input type="checkbox" checked={!unticked.has(s.id)} onChange={(e) => tick(s, e.currentTarget.checked)} /> {describe(s)} <span className="muted">at {when(s)}{s.estimated ? ", time estimated: listen first" : ""}</span></label>
                <button className="secondary" aria-label={`${listening === s.id ? "Stop" : "Listen"}: ${describe(s)} at ${when(s)}`} onClick={() => listen(listening === s.id ? null : s, chosen.filter((c) => c.kind === "filler"))}>{listening === s.id ? "Stop" : "Listen"}</button>
              </li>
            ))}
          </ul>
          <div className="row">
            <button disabled={chosen.length === 0 && declined.length === 0} onClick={() => { listen(null); apply(chosen, declined); setOpen(false); setPicked(new Map()); }}>{chosen.length === 0 && declined.length > 0 ? `Keep ${declined.length} unticked` : `Remove ${chosen.length} ticked`}</button>
          </div>
          {declined.length > 0 && <p className="muted">What you untick is kept and not offered again.</p>}
        </>
      ))}
      {open && !disabled && kept > 0 && (
        <div className="row">
          <span className="muted">{kept} {kept === 1 ? "filler is" : "fillers are"} kept.</span>
          <button className="secondary" onClick={() => { setPicked(new Map()); offerAgain(); }}>Offer {kept === 1 ? "it" : "them"} again</button>
        </div>
      )}
    </div>
  );
}
