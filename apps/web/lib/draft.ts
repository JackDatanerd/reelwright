"use client";
// Session 15: the one-click draft, the part that waits for the outside world. Transcribe (unless there already is a transcript),
// then find faces (only for a video wider than 9:16), then hand the editor what it needs to build the draft. The editor applies it
// as ONE undo step (core `applyDraft`). Every step first looks for a result that already exists, so running it again after a closed
// tab or a failure never pays for a second transcription and never repeats finished work. The outside world is passed in, so the
// waiting logic is testable without a server; `liveDraftDeps` is the real one.
import { nothingToCrop, planReframe, type DraftFaces } from "@reelwright/core";
import { api, ApiError, explain, signInState } from "./api";
import { findFaces, liveDeps, type FacesDeps } from "./faces";
import { supabase } from "./supabase";

export interface DraftAsset { id: string; hasAudio: boolean | null; width: number | null; height: number | null }
export interface DraftParams { mainLanguage: string | null; secondaryLanguages: string[] }
export type DraftStage = "transcribing" | "faces";
export type DraftPrep = { ok: true; faces: DraftFaces; note: string } | { ok: false; text: string };

export interface DraftDeps {
  hasTranscript(assetId: string): Promise<boolean>;
  /** Start the transcription job. A job already running is fine. */
  startTranscribe(assetId: string, params: DraftParams): Promise<void>;
  /** The newest transcription job's state, or null when there is none. */
  transcriptJob(assetId: string): Promise<{ status: string; error: string | null } | null>;
  faces: FacesDeps;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export const DRAFT_POLL_MS = 3000;
export const TRANSCRIBE_GIVE_UP_MS = 20 * 60 * 1000;

export const DRAFT_TEXT = {
  noSound: "This clip has no sound, so there is nothing to transcribe and no draft to make.",
  slow: "Transcribing is taking longer than expected. Press “Make a draft” again in a few minutes; nothing is paid for twice.",
  lost: "The transcript could not be found after transcribing. Press “Make a draft” again.",
  facesFailed: "Framing was skipped: ",
} as const;

const codeOf = (e: unknown) => (e instanceof ApiError ? e.code : "network");

async function transcript(asset: DraftAsset, params: DraftParams, d: DraftDeps, stop: { cancelled: boolean }, onStage: (s: DraftStage) => void): Promise<string | null> {
  try {
    if (await d.hasTranscript(asset.id)) return null; // already transcribed: never pay twice
  } catch (e) { return explain(codeOf(e)); }
  onStage("transcribing");
  try { await d.startTranscribe(asset.id, params); } catch (e) {
    const c = codeOf(e);
    if (c !== "already_transcribed") return explain(c);
  }
  const t0 = d.now();
  while (!stop.cancelled) {
    await d.sleep(DRAFT_POLL_MS);
    if (stop.cancelled) break;
    if (d.now() - t0 > TRANSCRIBE_GIVE_UP_MS) return DRAFT_TEXT.slow;
    let s: Awaited<ReturnType<DraftDeps["transcriptJob"]>>;
    try { s = await d.transcriptJob(asset.id); } catch (e) {
      if (codeOf(e) === "unauthorized") return explain("unauthorized");
      continue; // a blip: ask again
    }
    if (!s) continue;
    if (s.status === "failed") return explain(s.error ?? "");
    if (s.status === "done") {
      try { return (await d.hasTranscript(asset.id)) ? null : DRAFT_TEXT.lost; } catch (e) { return explain(codeOf(e)); }
    }
  }
  return "";
}

/**
 * Do everything that needs the network. A transcription problem stops the draft (there is nothing to edit without words). A face
 * problem does not: the draft is still made, with the framing left alone, and `note` says why.
 */
export async function prepareDraft(asset: DraftAsset, params: DraftParams, d: DraftDeps, stop: { cancelled: boolean } = { cancelled: false }, onStage: (s: DraftStage, percent?: number) => void = () => {}): Promise<DraftPrep> {
  if (asset.hasAudio === false) return { ok: false, text: DRAFT_TEXT.noSound };
  const failed = await transcript(asset, params, d, stop, onStage);
  if (stop.cancelled) return { ok: false, text: "" };
  if (failed !== null) return { ok: false, text: failed };

  if (asset.width && asset.height && nothingToCrop(asset.width, asset.height, 1080, 1920)) return { ok: true, faces: { kind: "tall" }, note: "" };
  onStage("faces");
  const r = await findFaces(asset.id, d.faces, stop, false, (percent) => onStage("faces", percent));
  if (stop.cancelled) return { ok: false, text: "" };
  if (!r.ok) return { ok: true, faces: { kind: "unavailable" }, note: DRAFT_TEXT.facesFailed + r.text };
  const path = planReframe(r.track);
  return path ? { ok: true, faces: { kind: "path", path }, note: "" } : { ok: true, faces: { kind: "no_face" }, note: "" };
}

export const liveDraftDeps: DraftDeps = {
  async hasTranscript(assetId) {
    const r = await supabase().from("transcripts").select("asset_id").eq("asset_id", assetId).limit(1);
    if (r.error) {
      // Signed out, the database refuses the question: that is not a connection problem.
      if ((await signInState()).state === "out") throw new ApiError(401, "unauthorized");
      throw new ApiError(0, "network");
    }
    return (r.data ?? []).length > 0;
  },
  async startTranscribe(assetId, params) { await api(`/api/assets/${assetId}/transcribe`, { method: "POST", body: params }); },
  async transcriptJob(assetId) {
    const r = await supabase().from("jobs").select("status,error").eq("asset_id", assetId).eq("kind", "transcribe").order("created_at", { ascending: false }).limit(1);
    const row = (r.data ?? [])[0] as { status: string; error: string | null } | undefined;
    // Signed out, the database answers "no rows": say so rather than wait for a job that cannot be seen.
    if (!row && (await signInState()).state === "out") throw new ApiError(401, "unauthorized");
    return row ?? null;
  },
  faces: liveDeps,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};
