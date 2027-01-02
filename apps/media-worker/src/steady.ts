import { rm } from "node:fs/promises";
import { flatFromZeroArgs, flatSoundArgs, soundSteadyArgs, type SoundPick } from "@reelwright/media";
import { run } from "./exec";

/** `source` is what to read the sound from: the file itself, or the plain copy of it (then with no pick at all). */
export type SteadySound =
  | { ok: true; source: string; pick: SoundPick; stderr: string }
  | { ok: false; error: "timeout" | "ffmpeg_failed"; code: number | null; stderr: string };

const failed = (r: { timedOut: boolean; code: number | null; stderr: string }): SteadySound =>
  ({ ok: false, error: r.timedOut ? "timeout" : "ffmpeg_failed", code: r.code, stderr: r.stderr });

/** Make the plain copy of a track whose format changes (see `flatSoundArgs`). */
export async function flattenSound(input: string, pick: SoundPick, timeoutMs: number): Promise<SteadySound> {
  const times = `${input}.sound-${pick.audioIndex ?? 0}.nut`;
  const flat = `${input}.sound-${pick.audioIndex ?? 0}.wav`;
  try {
    const first = await run("ffmpeg", flatSoundArgs(input, times, pick), { timeoutMs });
    if (first.timedOut || first.code !== 0) return failed(first);
    const second = await run("ffmpeg", flatFromZeroArgs(times, flat), { timeoutMs });
    if (second.timedOut || second.code !== 0) return failed(second);
    // The first pass is the one that read the upload, so its complaints are the ones that tell of bad data.
    return { ok: true, source: flat, pick: {}, stderr: first.stderr };
  } finally {
    await rm(times, { force: true });
  }
}

/** For a sound file (music or an effect): the file as it is, unless its format changes on the way. */
export async function steadySound(input: string, pick: SoundPick, timeoutMs: number): Promise<SteadySound> {
  const check = await run("ffmpeg", soundSteadyArgs(input, pick), { timeoutMs });
  if (check.timedOut || check.code === null || check.code === -1) return failed(check);
  return check.code === 0 ? { ok: true, source: input, pick, stderr: "" } : flattenSound(input, pick, timeoutMs);
}
