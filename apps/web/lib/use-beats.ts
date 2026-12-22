"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { decodeMono, detectInWorker, findBeats, type BeatState } from "./beats";

const storage = (): Storage | null => { try { return window.localStorage; } catch { return null; } };

/** The beat grid of the chosen track. `retry` asks again after a failure. */
export function useBeats(assetId: string | null, fetchUrl: (assetId: string) => Promise<string>): { beats: BeatState; retry: () => void } {
  const [answer, setAnswer] = useState<{ assetId: string; state: BeatState } | null>(null);
  const [tries, setTries] = useState(0);
  const fetcher = useRef(fetchUrl);
  fetcher.current = fetchUrl;
  useEffect(() => {
    if (assetId === null) return;
    let live = true;
    setAnswer({ assetId, state: { kind: "working" } });
    void findBeats(assetId, { fetchUrl: (id) => fetcher.current(id), decode: decodeMono, detect: detectInWorker, store: storage() })
      .then((state) => { if (live) setAnswer({ assetId, state }); });
    return () => { live = false; };
  }, [assetId, tries]);
  const retry = useCallback(() => setTries((n) => n + 1), []);
  // Never show another track's beats, not even for the one render after the choice changed.
  const beats: BeatState = assetId === null ? { kind: "off" } : answer?.assetId === assetId ? answer.state : { kind: "working" };
  return { beats, retry };
}
