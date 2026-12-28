"use client";
// The sound shape the pipeline stores for every video: 50 peaks a second, each 0..255 (media/ffmpeg.ts pcmToPeaks).
// Everything on the web side works in shares of full scale (0..1), so the file is read in exactly one place: here.
import { useEffect, useState } from "react";

export interface Wave { peaksPerSec: number; peaks: number[] }

export function parseWaveform(raw: unknown): Wave | null {
  const j = raw as { peaksPerSec?: unknown; peaks?: unknown } | null;
  if (!j || typeof j.peaksPerSec !== "number" || !(j.peaksPerSec > 0) || !Array.isArray(j.peaks)) return null;
  return { peaksPerSec: j.peaksPerSec, peaks: j.peaks.map((p) => (typeof p === "number" && p > 0 ? Math.min(1, p / 255) : 0)) };
}

export async function fetchWaveform(url: string): Promise<Wave | null> {
  const r = await fetch(url);
  return r.ok ? parseWaveform(await r.json()) : null;
}

/** The sound shapes of these videos, each fetched once. A video without one (or a failed fetch) is simply absent. */
export function useWaveforms(assetIds: string, urlOf: (assetId: string) => Promise<string | null>): ReadonlyMap<string, Wave> {
  const [waves, setWaves] = useState<ReadonlyMap<string, Wave>>(() => new Map());
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const id of assetIds.split(",").filter(Boolean)) {
        if (waves.has(id)) continue;
        try {
          const url = await urlOf(id);
          const wave = url ? await fetchWaveform(url) : null;
          if (live && wave) setWaves((m) => new Map(m).set(id, wave));
        } catch { /* the lane is a picture of the sound, not the sound: without it everything else still works */ }
      }
    })();
    return () => { live = false; };
    // Only when the set of videos changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetIds]);
  return waves;
}
