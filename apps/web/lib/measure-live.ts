"use client";
// The real dependencies of measureHook (see measure.ts): the API, the storage links, the browser.
import { api, ApiError } from "./api";
import { grabFrames } from "./frame-source";
import type { MeasureDeps } from "./measure";
import { fetchWaveform } from "./waveform";

export const liveMeasureDeps: MeasureDeps = {
  async playback(assetId) {
    const r = await api<{ videoUrl: string; waveformUrl?: string | null }>(`/api/assets/${assetId}/playback`);
    return { videoUrl: r.videoUrl, waveformUrl: r.waveformUrl ?? null };
  },
  waveform: fetchWaveform,
  async faces(assetId) {
    try { return await api<unknown>(`/api/assets/${assetId}/faces`); } catch (e) { if (e instanceof ApiError && e.status === 404) return null; throw e; }
  },
  grab: grabFrames,
};
