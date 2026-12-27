// Session 23: the parts of the sound-effects feature that need no React and no audio device, so they can be tested.
import { SFX_MAX_FILE_MS, type BuiltinSfx } from "@reelwright/core";

export interface SoundFile { id: string; filename: string; status: string; durationMs: number | null }

/** Uploaded audio that is short enough to be a sound effect (an encoder's padding gets some slack, as in the exporter). */
export const isShort = (f: SoundFile): boolean => f.status === "ready" && f.durationMs !== null && f.durationMs <= SFX_MAX_FILE_MS;

export const SFX_NAME: Record<BuiltinSfx, string> = { riser: "Riser", hit: "Hit", whoosh: "Whoosh" };

/** One sound as the preview plays it. */
export interface Cue { id: string; key: string; atMs: number; hitMs: number; gainDb: number }

/** What to start now: `offsetMs` into the sound, `inMs` of timeline time from now. */
export interface Start { cue: Cue; inMs: number; offsetMs: number }

/**
 * The cues that should be started when the playhead is at `t`: those beginning within the next `aheadMs`, and those
 * already sounding (after a seek into the middle of one). `done` holds what was already started in this run.
 */
export function dueCues(cues: readonly Cue[], t: number, aheadMs: number, lengthOf: (key: string) => number | null, done: ReadonlySet<string>): Start[] {
  const out: Start[] = [];
  for (const cue of cues) {
    if (done.has(cue.id)) continue;
    const length = lengthOf(cue.key);
    if (length === null) continue;
    const start = cue.atMs - cue.hitMs;
    if (start > t + aheadMs || start + length <= t) continue;
    out.push({ cue, inMs: Math.max(0, start - t), offsetMs: Math.max(0, t - start) });
  }
  return out;
}

/** A playhead that moved backwards, or further than playing could take it, was moved by a person. */
export const jumped = (before: number, now: number): boolean => now < before - 50 || now > before + 500;

export const SFX_TEXT = {
  playFailed: "A sound effect could not be played in the preview. The export is not affected.",
  readFailed: "That file could not be read here, so its hit point was not found. Set it by hand.",
} as const;
