"use client";
// Session 14: ask for the faces of a clip, wait for the job, read the track. The outside world is passed in, so the
// waiting logic is testable without a server; `liveDeps` is the real one.
import { capRanges, FACES_SEARCH_MAX_MS, parseFaceTrack, rangesLength, searchedRanges, trackCovers, type FaceTrack, type Range } from "@reelwright/core";
import { api, ApiError, signInState } from "./api";
import { supabase } from "./supabase";
import { REFRAME_TEXT, facesError } from "./reframe";

export type FacesOutcome = { ok: true; track: FaceTrack } | { ok: false; text: string };
export interface FacesDeps {
  /** The finished track, or null when none exists yet. */
  fetchTrack(assetId: string): Promise<unknown | null>;
  start(assetId: string, ranges?: Range[]): Promise<void>;
  /** The newest face job's state, or null when there is none. */
  jobState(assetId: string): Promise<{ status: string; error: string | null } | null>;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** How far the running search is, or null when that is not known. */
  percent?(assetId: string): Promise<number | null>;
  /** Stop the running job. */
  cancel?(assetId: string): Promise<void>;
}

export const FACES_POLL_MS = 2500;
export const FACES_GIVE_UP_MS = 75 * 60 * 1000;

const codeOf = (e: unknown) => (e instanceof ApiError ? e.code : "network");

export async function findFaces(assetId: string, d: FacesDeps, stop: { cancelled: boolean; abandon?: boolean } = { cancelled: false }, again = false, onPercent?: (percent: number) => void, need?: Range[], also?: Range[]): Promise<FacesOutcome> {
  // The ranges as one search can take them, or null when they are more than one search covers.
  const fit = (r: Range[]) => { const c = capRanges(r); return rangesLength(c) <= FACES_SEARCH_MAX_MS ? c : null; };
  const wanted = need ? fit(need) : undefined;
  if (wanted === null) return { ok: false, text: REFRAME_TEXT.tooMuch };
  const read = async (): Promise<FacesOutcome> => {
    try {
      const raw = await d.fetchTrack(assetId);
      if (raw === null) return { ok: false, text: facesError("bad_track") };
      const t = parseFaceTrack(raw);
      return t.ok ? { ok: true, track: t.track } : { ok: false, text: facesError("bad_track") };
    } catch (e) { return { ok: false, text: facesError(codeOf(e)) }; }
  };
  let ranges = wanted;
  try {
    const raw = await d.fetchTrack(assetId);
    const t = raw === null ? null : parseFaceTrack(raw);
    if (t?.ok) {
      if (!again && (!need || trackCovers(t.track, need))) return { ok: true, track: t.track }; // already found once: no need to look again
      // Keep the parts searched before, so that other lines do not lose their faces, while that stays within one search.
      if (need) ranges = fit([...searchedRanges(t.track), ...need]) ?? wanted;
    }
  } catch (e) {
    if (!again && codeOf(e) !== "bad_track") return { ok: false, text: facesError(codeOf(e)) };
  }
  // Parts that will be wanted soon are looked at in the same search, when they fit in it.
  if (ranges && also?.length) {
    ranges = fit([...ranges, ...also]) ?? ranges;
  }
  // None yet, or the stored one cannot be read: look (again).
  try { await d.start(assetId, ranges); } catch (e) { return { ok: false, text: facesError(codeOf(e)) }; }
  if (stop.abandon) await d.cancel?.(assetId).catch(() => {});
  const t0 = d.now();
  while (!stop.cancelled) {
    await d.sleep(FACES_POLL_MS);
    if (stop.cancelled) break;
    if (d.now() - t0 > FACES_GIVE_UP_MS) return { ok: false, text: REFRAME_TEXT.slow };
    let s: Awaited<ReturnType<FacesDeps["jobState"]>>;
    try { s = await d.jobState(assetId); } catch (e) {
      if (codeOf(e) === "unauthorized") return { ok: false, text: facesError("unauthorized") };
      continue; // a blip: ask again
    }
    if (!s) continue;
    if (s.status === "done") return read();
    if (s.status === "failed") return { ok: false, text: facesError(s.error ?? "") };
    if (onPercent && d.percent) {
      const percent = await d.percent(assetId).catch(() => null); // only a report
      if (typeof percent === "number" && !stop.cancelled) onPercent(percent);
    }
  }
  return { ok: false, text: "" };
}

export const liveDeps: FacesDeps = {
  async fetchTrack(assetId) {
    try { return await api<unknown>(`/api/assets/${assetId}/faces`); } catch (e) { if (e instanceof ApiError && e.status === 404) return null; throw e; }
  },
  async start(assetId, ranges) { await api(`/api/assets/${assetId}/faces`, { method: "POST", ...(ranges ? { body: { ranges } } : {}) }); },
  async jobState(assetId) {
    const r = await supabase().from("jobs").select("status,error").eq("asset_id", assetId).eq("kind", "faces").order("created_at", { ascending: false }).limit(1);
    const row = (r.data ?? [])[0] as { status: string; error: string | null } | undefined;
    if (!row && (await signInState()).state === "out") throw new ApiError(401, "unauthorized");
    return row ?? null;
  },
  async percent(assetId) { return (await api<{ percent: number | null }>(`/api/assets/${assetId}/progress`)).percent; },
  async cancel(assetId) {
    // 409 = nothing is running (it finished first, or the job does not exist yet): there is nothing left to stop.
    try { await api(`/api/assets/${assetId}/faces/cancel`, { method: "POST" }); } catch (e) { if (!(e instanceof ApiError && e.status === 409)) throw e; }
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};
