/** R2 object keys. Every key starts with the owner id, so a prefix check is an ownership check. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string): boolean => UUID.test(s);

export function assetPrefix(userId: string, projectId: string, assetId: string): string {
  for (const id of [userId, projectId, assetId]) if (!isUuid(id)) throw new Error("bad_id");
  return `u/${userId}/${projectId}/${assetId}/`;
}

/** Where one export's files live. Deleting the export row (also by deleting its project) queues this prefix for removal. */
export function exportPrefix(userId: string, projectId: string, exportId: string): string {
  for (const id of [userId, projectId, exportId]) if (!isUuid(id)) throw new Error("bad_id");
  return `u/${userId}/${projectId}/exports/${exportId}/`;
}

export const keys = {
  /** An uploaded font: its own folder, so removing it is removing the folder. */
  fontPrefix: (owner: string, id: string) => `u/${owner}/fonts/${id}/`,
  font: (owner: string, id: string) => `u/${owner}/fonts/${id}/font`,
  original: (p: string, ext: string) => `${p}original.${ext}`,
  proxy: (p: string) => `${p}proxy.mp4`,
  audio: (p: string) => `${p}audio.m4a`,
  waveform: (p: string) => `${p}waveform.json`,
  /** How far the processing of an upload is, written by the container as it goes. */
  mediaProgress: (p: string) => `${p}progress.json`,
  /** Session 14: where faces were found over time (core's FaceTrack). Written by the container, read back by the Worker for the browser. */
  faces: (p: string) => `${p}faces.json`,
  /**
   * The transcription provider's response, kept as received (SPEC 9). Written by the Worker, never by the container.
   * One file for each paid call: `choice` names the languages asked for and `call` the job that paid, so that no later
   * call overwrites it.
   */
  transcriptRaw: (p: string, choice: string, call: string) => `${p}transcript.${choice}.${call}.raw.json`,
  /** The parsed answer and the languages asked for, so that the same question is never paid for twice. */
  transcriptResult: (p: string, choice?: string) => `${p}transcript${choice ? `.${choice}` : ""}.result.json`,
  /** A reply that could not be read, kept as it came: it may have been paid for. */
  transcriptRejected: (p: string, choice: string, call: string) => `${p}transcript.${choice}.${call}.rejected.txt`,
  /** Session 8, under an export prefix. The plan, SRT and VTT are written by the Worker; only the video by the container. */
  exportPlan: (p: string) => `${p}plan.json`,
  exportVideo: (p: string) => `${p}export.mp4`,
  /** How far the render is, written by the container as it goes. */
  exportProgress: (p: string) => `${p}progress.json`,
  /** Session 16: what the finished file measures (loudness, true peak). Written by the container; read by the Worker. */
  exportLoudness: (p: string) => `${p}loudness.json`,
  exportSrt: (p: string) => `${p}captions.srt`,
  exportVtt: (p: string) => `${p}captions.vtt`,
};

/** A container may only touch keys under its own job prefix. */
export function keyAllowed(prefix: string, key: string): boolean {
  return (
    prefix.startsWith("u/") &&
    prefix.endsWith("/") &&
    key.startsWith(prefix) &&
    !key.includes("..") &&
    !key.includes("//") &&
    !key.includes("\\") &&
    key.length <= 300
  );
}
