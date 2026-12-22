"use client";
// Session 13: plays the music under the preview. A second, separate <audio> element follows the player's clock:
// started and stopped with it, moved back into step if it drifts, and turned up and down by the SAME gain curve the
// exporter uses (core's createMusicGain). It is an approximation (browser timers, the browser's own volume steps);
// the export is the exact one, and the panel says so.
import { useEffect, useRef, useState } from "react";
import { createMusicGain, type MusicSettings, type Span } from "@reelwright/core";
import { elementVolume, needsResync } from "./music";

const URL_MAX_AGE_MS = 45 * 60 * 1000;

interface Options {
  music: MusicSettings | null;
  blocks: readonly Span[];
  durationMs: number;
  playing: boolean;
  /** The player's clock, in timeline ms. */
  at: () => number;
  rate: number;
  fetchUrl: (assetId: string) => Promise<string>;
}

export function useMusicPreview({ music, blocks, durationMs, playing, at, rate, fetchUrl }: Options) {
  const audio = useRef<HTMLAudioElement>(null);
  const [problem, setProblem] = useState(false);
  const live = useRef({ music, blocks, durationMs, at, rate, fetchUrl });
  live.current = { music, blocks, durationMs, at, rate, fetchUrl };
  const loaded = useRef<{ assetId: string; url: string; at: number } | null>(null);
  const assetId = music?.assetId ?? null;

  // Load (or drop) the track when the choice changes.
  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    setProblem(false);
    if (assetId === null) { el.pause(); el.removeAttribute("src"); el.load(); loaded.current = null; return; }
    let live2 = true;
    void live.current.fetchUrl(assetId).then((url) => {
      if (!live2) return;
      loaded.current = { assetId, url, at: Date.now() };
      el.src = url;
      el.load();
    }).catch(() => { if (live2) setProblem(true); });
    return () => { live2 = false; };
  }, [assetId]);

  // Follow the player.
  useEffect(() => {
    const el = audio.current;
    if (!el || assetId === null) return;
    if (!playing) { el.pause(); return; }
    let raf = 0;
    let stopped = false;
    const start = async () => {
      const l = live.current;
      // A link lasts an hour: ask for a fresh one when the page has been open a long time.
      if (loaded.current && Date.now() - loaded.current.at > URL_MAX_AGE_MS) {
        try { const url = await l.fetchUrl(assetId); loaded.current = { assetId, url, at: Date.now() }; el.src = url; el.load(); } catch { setProblem(true); return; }
      }
      if (stopped) return;
      el.playbackRate = l.rate;
      el.currentTime = l.at() / 1000;
      try { await el.play(); setProblem(false); } catch { if (!stopped) setProblem(true); }
    };
    void start();
    let gain: ((t: number) => number) | null = null;
    let gainFor: unknown = null;
    const tick = () => {
      const l = live.current;
      if (l.music) {
        // Rebuild the curve only when its inputs changed (an edit while playing).
        const key = [l.music, l.blocks, l.durationMs];
        if (!gain || gainFor === null || (gainFor as unknown[]).some((v, i) => v !== key[i])) { gain = createMusicGain(l.blocks, l.music, l.durationMs); gainFor = key; }
        const t = l.at();
        el.volume = elementVolume(gain(t));
        if (el.playbackRate !== l.rate) el.playbackRate = l.rate;
        if (!el.paused && needsResync(el.currentTime * 1000, t) && t < l.durationMs) el.currentTime = t / 1000;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { stopped = true; cancelAnimationFrame(raf); el.pause(); };
  }, [playing, assetId]);

  return { audio, problem };
}
