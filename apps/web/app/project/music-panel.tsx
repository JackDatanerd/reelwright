"use client";
// Session 13: choose the music under the video, its level, and whether it ducks under speech.
import { MUSIC_BOUNDS, type Project } from "@reelwright/core";
import type { MusicFile } from "../../lib/music";

export interface MusicPanelProps {
  project: Project;
  /** Music files uploaded to this project. */
  files: readonly MusicFile[];
  setTrack: (assetId: string | null) => void;
  setLevels: (change: { gainDb?: number; duckOn?: boolean; duckAmountDb?: number }) => void;
  /** Where the track starts and whether it repeats. */
  setTiming: (change: { startMs?: number; loop?: boolean }) => void;
  /** Beats are still being found, so a change of timing could not save them again yet. */
  timingBusy: boolean;
  /** The preview could not play the track. */
  problem: string;
}

export function MusicPanel({ project, files, setTrack, setLevels, setTiming, timingBusy, problem }: MusicPanelProps) {
  const music = project.music;
  const ready = files.filter((f) => f.status === "ready");
  const current = music ? files.find((f) => f.id === music.assetId) ?? null : null;
  return (
    <>
      <div className="field">
        <label htmlFor="music-track">Track</label>
        <select id="music-track" value={music?.assetId ?? ""} onChange={(e) => setTrack(e.currentTarget.value === "" ? null : e.currentTarget.value)}>
          <option value="">No music</option>
          {music && !ready.some((f) => f.id === music.assetId) && <option value={music.assetId}>{current?.filename ?? "A music file"} (not ready)</option>}
          {ready.map((f) => <option key={f.id} value={f.id}>{f.filename}</option>)}
        </select>
      </div>
      {files.length === 0 && <p className="muted">No music yet. Upload an MP3, M4A, WAV or OGG file in the Media tab. Use music you have the right to use.</p>}
      {music && (
        <>
          {!ready.some((f) => f.id === music.assetId) && <p className="error" role="alert">This music file is not ready or could not be read. Choose another track, or wait for it to finish.</p>}
          <div className="field">
            <label htmlFor="music-level">Music level <span className="muted" data-testid="music-level-text">{music.gainDb} dB</span></label>
            <input id="music-level" type="range" min={MUSIC_BOUNDS.gainDb[0]} max={MUSIC_BOUNDS.gainDb[1]} step={1} value={music.gainDb} onChange={(e) => setLevels({ gainDb: Number(e.currentTarget.value) })} />
          </div>
          <label className="check"><input type="checkbox" checked={music.duck.on} onChange={(e) => setLevels({ duckOn: e.currentTarget.checked })} /> Lower the music while someone speaks</label>
          <div className="field">
            <label htmlFor="music-duck">Lower by <span className="muted" data-testid="music-duck-text">{music.duck.amountDb} dB</span></label>
            <input id="music-duck" type="range" min={MUSIC_BOUNDS.duckAmountDb[0]} max={MUSIC_BOUNDS.duckAmountDb[1]} step={1} value={music.duck.amountDb} disabled={!music.duck.on} onChange={(e) => setLevels({ duckAmountDb: Number(e.currentTarget.value) })} />
          </div>
          <div className="field">
            <label htmlFor="music-start">Start the track at (seconds)</label>
            <input id="music-start" type="number" min={0} step={0.1} key={`${music.assetId}:${music.startMs ?? 0}`} defaultValue={(music.startMs ?? 0) / 1000} disabled={timingBusy}
              onBlur={(e) => {
                const typed = Math.round(Number(e.currentTarget.value) * 1000);
                // Never past the end of the track: at least its last second is left to play.
                const most = current?.durationMs ? Math.max(0, current.durationMs - 1000) : MUSIC_BOUNDS.startMs[1];
                const startMs = Number.isFinite(typed) ? Math.min(most, Math.max(0, typed)) : music.startMs ?? 0;
                e.currentTarget.value = String(startMs / 1000);
                setTiming({ startMs });
              }}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
          </div>
          <label className="check"><input type="checkbox" checked={music.loop === true} disabled={timingBusy} onChange={(e) => setTiming({ loop: e.currentTarget.checked })} /> Repeat the track until the video ends</label>
          {problem && <p className="error" role="alert">{problem}</p>}
          <p className="muted">The music starts with the video and fades out over the last second. It is lowered from the word times, so a word you cut never lowers it. The preview is close; the exported video is exact, and its loudness is set after the music is added.</p>
        </>
      )}
    </>
  );
}
