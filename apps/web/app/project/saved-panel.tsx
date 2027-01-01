"use client";
// Saved clips: the short videos kept in this project. Each has its own lines, B-roll, sound effects and post text;
// the words, caption style, brand and music are shared. One is on the timeline at a time, and every editing tool
// works on it.
import { useMemo, useState } from "react";
import { SAVED_LIMITS, closeSaved, openSaved, removeSaved, renameSaved, saveCurrent, savedDurationMs, type EditResult, type Project, type Ratio } from "@reelwright/core";
import { ApiError, api } from "../../lib/api";
import { clipKind, explainExport, isListed, isLive, statusText, type ExportView } from "../../lib/exports";
import type { useSavedExports } from "../../lib/use-saved-exports";

export const SAVED_TEXT = {
  what: "Each clip keeps its own cuts, framing, B-roll, sound effects and post text. Caption style, brand, music and word spellings are shared by all of them.",
  whole: "The whole video is on the timeline.",
  removeAsk: (name: string) => `Remove “${name}”? Videos already exported from it are kept. Undo brings the clip back.`,
} as const;

/** Ids are never reused: exports are told apart by them, also after a clip was removed. */
export const newClipId = (): string => crypto.randomUUID().replace(/-/g, "").slice(0, 20);

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export function SavedPanel({ project, disabled, ready, ratio, savedVersion, apply, exports }: {
  project: Project;
  /** Nothing may change the timeline now (a preview is showing). */
  disabled: boolean;
  /** Everything is saved, so an export would be of what is on screen. */
  ready: boolean;
  ratio: Ratio;
  savedVersion: () => number | null;
  /** One Undo step. `moved` = another timeline came on. */
  apply: (next: Project, note: string, moved: boolean) => void;
  exports: ReturnType<typeof useSavedExports>;
}) {
  const clips = project.saved?.clips ?? [];
  const open = project.saved?.open;
  const durations = useMemo(() => new Map(clips.map((c) => [c.id, savedDurationMs(project, c.id)])), [clips, project]);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [problem, setProblem] = useState("");

  const run = (r: EditResult, note: string, moved = false) => {
    if (r.changed) { setProblem(""); apply(r.project, note, moved); } else setProblem(r.reason ?? "");
  };
  const finishRename = () => {
    if (!renaming) return;
    const r = renameSaved(project, renaming.id, renaming.name);
    setRenaming(null);
    if (r.changed) apply(r.project, "Renamed.", false);
  };
  const exportsOf = (id: string) => exports.list.filter((e) => e.opening === clipKind(id) && (e.ratio ?? "9:16") === ratio);

  if (!clips.length && !project.sequence.length) return null;
  const exportable = clips.filter((c) => durations.get(c.id)! > 0).map((c) => c.id);
  return (
    <div className="saved-clips" aria-label="Saved clips" role="region">
      <div className="row">
        <strong>Saved clips{clips.length ? ` (${clips.length})` : ""}</strong>
        {open === undefined && (
          <button className="secondary" disabled={disabled || !project.sequence.length || clips.length >= SAVED_LIMITS.max}
            onClick={() => run(saveCurrent(project, newClipId(), `Clip ${clips.length + 1}`), "Saved the timeline as a clip.")}>Save timeline as a clip</button>
        )}
        {open !== undefined && <button className="secondary" disabled={disabled} onClick={() => run(closeSaved(project), "The whole video is back on the timeline.", true)}>Back to the whole video</button>}
        {exportable.length > 1 && (
          <button disabled={!ready || exports.running} onClick={() => void exports.run(exportable, savedVersion, ratio)}>{exports.running ? "Exporting…" : `Export all (${ratio})`}</button>
        )}
      </div>
      {clips.length > 0 && (
        <>
          <p className="muted">{open === undefined ? `${SAVED_TEXT.whole} ` : ""}{SAVED_TEXT.what}</p>
          {exports.running && <p className="muted" role="status">Keep this page open: videos are made one at a time.</p>}
          <ul className="list">
            {clips.map((c) => (
              <li key={c.id}>
                <div className="moment">
                  {renaming?.id === c.id ? (
                    <form className="row" onSubmit={(e) => { e.preventDefault(); finishRename(); }}>
                      <input autoFocus aria-label="Clip name" value={renaming.name} maxLength={SAVED_LIMITS.maxName} onChange={(e) => setRenaming({ id: c.id, name: e.currentTarget.value })}
                        onKeyDown={(e) => { if (e.key === "Escape") setRenaming(null); }} />
                      <button type="submit">Save name</button>
                    </form>
                  ) : <strong>{c.name}</strong>}
                  <span className="muted">{durations.get(c.id) ? `${clock(durations.get(c.id)!)} long` : "Its words are no longer in the script."}{open === c.id ? ". On the timeline now." : ""}</span>
                  <div className="row">
                    {open !== c.id && <button disabled={disabled || !durations.get(c.id)} aria-label={`Edit ${c.name}`} onClick={() => run(openSaved(project, c.id), `Editing “${c.name}”.`, true)}>Edit</button>}
                    <button className="secondary" disabled={!ready || exports.running || !durations.get(c.id)} aria-label={`Export ${c.name}`} onClick={() => void exports.run([c.id], savedVersion, ratio)}>Export</button>
                    <button className="secondary" disabled={disabled} aria-label={`Rename ${c.name}`} onClick={() => setRenaming({ id: c.id, name: c.name })}>Rename</button>
                    <button className="secondary" disabled={disabled} aria-label={`Remove ${c.name}`} onClick={() => { if (window.confirm(SAVED_TEXT.removeAsk(c.name))) run(removeSaved(project, c.id), `Removed “${c.name}”. Undo brings it back.`, open === c.id); }}>Remove</button>
                  </div>
                  <ClipExport name={c.name} list={exportsOf(c.id)} queued={exports.ratio === ratio ? exports.queue[clipKind(c.id)] : undefined} />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {(problem || exports.problem) && <p className="error" role="alert">{problem || exports.problem}</p>}
    </div>
  );
}

/** Where one clip's video stands, and its files. Links are asked for when wanted, so they are never stale. */
function ClipExport({ name, list, queued }: { name: string; list: ExportView[]; queued?: { state: string; text?: string } | undefined }) {
  const latest = list.find(isListed);
  const done = list.find((e) => e.status === "done" && !e.expired);
  const [links, setLinks] = useState<{ id: string; videoUrl: string; srtUrl: string; vttUrl: string } | null>(null);
  const [problem, setProblem] = useState("");
  const get = async (id: string) => {
    setProblem("");
    try { setLinks({ id, ...(await api<{ videoUrl: string; srtUrl: string; vttUrl: string }>(`/api/exports/${id}/downloads`)) }); }
    catch (e) { setProblem(explainExport(e instanceof ApiError ? e.code : "network")); }
  };
  const waiting = queued && (queued.state === "waiting" || queued.state === "rendering") && !isLive(latest);
  const refused = queued && (queued.state === "failed" || queued.state === "not_started") ? queued.text : "";
  return (
    <>
      {waiting && <span className="muted" role="status">{queued.text ?? (queued.state === "waiting" ? "Waiting its turn…" : "Starting…")}</span>}
      {refused && <span className="error">{refused}</span>}
      {!waiting && !refused && latest && <span className={latest.status === "failed" ? "error" : "muted"}>{statusText(latest)}</span>}
      {done && (
        <div className="row">
          {links?.id === done.id ? (
            <>
              <a href={links.videoUrl} download>Video (MP4)</a>
              <a href={links.srtUrl} download>SRT</a>
              <a href={links.vttUrl} download>VTT</a>
              <button className="secondary" aria-label={`Refresh the links of ${name}`} onClick={() => void get(done.id)}>Refresh links</button>
            </>
          ) : <button className="secondary" aria-label={`Download ${name}`} onClick={() => void get(done.id)}>Download</button>}
        </div>
      )}
      {done && <span className="muted">The video is as the clip was when it was exported.</span>}
      {problem && <span className="error" role="alert">{problem}</span>}
    </>
  );
}
