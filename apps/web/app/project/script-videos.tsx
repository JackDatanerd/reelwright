"use client";
// Which videos' words are in the script. Removing one is the only way to make room in a full project, and "Add to script"
// puts it in again from its transcript.
import type { Project } from "@reelwright/core";

export const SCRIPT_VIDEOS_TEXT = {
  removed: "Removed from the script. Undo brings it back with your changes; Add to script starts again from the transcript.",
  added: "Added to the end of the script.",
  near: (percent: number) => `This project is ${percent}% full. Remove a video's script before adding much more.`,
  full: "This project is full. Remove a video's script (or undo your last change) so that it can be saved.",
} as const;
/** From here on the person is told how full the project is. */
export const NEAR_FULL = 80;

export function ScriptVideos({ project, videos, transcribed, fullPercent, disabled, remove, add }: {
  project: Project;
  videos: readonly { id: string; filename: string }[];
  transcribed: readonly string[];
  /** How much of the room is used; null until it is worked out. */
  fullPercent: number | null;
  disabled: boolean;
  remove: (assetId: string) => void;
  add: (assetId: string) => void;
}) {
  const words = new Map<string, number>();
  for (const t of project.tokens) words.set(t.assetId, (words.get(t.assetId) ?? 0) + (t.kind === "word" ? 1 : 0));
  // In the script now, or has a transcript that could be.
  const ids = [...new Set([...words.keys(), ...transcribed])];
  if (ids.length === 0) return null;
  const nameOf = (id: string) => videos.find((v) => v.id === id)?.filename ?? "A deleted video";
  const near = fullPercent !== null && fullPercent >= NEAR_FULL;
  return (
    <>
      {near && <p className={fullPercent > 100 ? "error" : "warn"} role="status">{fullPercent > 100 ? SCRIPT_VIDEOS_TEXT.full : SCRIPT_VIDEOS_TEXT.near(fullPercent)}</p>}
      <details className="script-videos" open={near || undefined}>
        <summary>Videos in this script ({words.size})</summary>
        <ul className="list" aria-label="Videos in this script">
          {ids.map((id) => {
            const n = words.get(id);
            return (
              <li key={id}>
                <span>{nameOf(id)} <span className="muted">{n === undefined ? "Not in the script" : `${n} ${n === 1 ? "word" : "words"}`}</span></span>
                {n === undefined
                  ? <button className="secondary" disabled={disabled} aria-label={`Add ${nameOf(id)} to the script`} onClick={() => add(id)}>Add to script</button>
                  : <button className="secondary" disabled={disabled} aria-label={`Remove the script of ${nameOf(id)}`} onClick={() => remove(id)}>Remove script</button>}
              </li>
            );
          })}
        </ul>
      </details>
    </>
  );
}
