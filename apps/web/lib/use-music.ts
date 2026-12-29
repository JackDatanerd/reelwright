"use client";
// Session 16: play the music along with the preview player. The music file is an <audio> element whose position
// follows the player's timeline and whose volume follows the same ducking curve the export uses (createMusicGain).
import { useEffect, useRef, useState } from "react";
import { createMusicGain, type MusicSettings, type Span } from "@reelwright/core";
import { routeThroughGain, setLevel, unlockOnGesture } from "./audio";
import { elementVolume, needsResync, trackPosition } from "./music";

// Signed URLs last about an hour; fetch a fresh one before using an old one.
const URL_MAX_AGE_MS = 45 * 60_000;

/**
 * `at` = the player's timeline position (ms), read every frame. `rate` = preview speed.
 * Returns the ref to put on an <audio> element, and `problem` when the music cannot be played.
 */
export function useMusicPreview(opts: {
  music: MusicSettings | null; blocks: readonly Span[]; durationMs: number; playing: boolean;
  at: () => number; rate: number; fetchUrl: (assetId: string) => Promise<string>;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [problem, setProblem] = useState(false);
  /** The link now on the element. A new one starts the follow effect again. */
  const [source, setSource] = useState<{ assetId: string; fetchedAt: number } | null>(null);
  /** Goes up to ask for a fresh link. */
  const [attempt, setAttempt] = useState(0);
  const failed = useRef(false);
  const retried = useRef(false);
  const latest = useRef(opts);
  latest.current = opts;
  const assetId = opts.music?.assetId ?? null;

  useEffect(() => { const el = audio.current; return el ? unlockOnGesture(el) : undefined; }, []);

  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    let live = true;
    failed.current = false;
    setProblem(false);
    if (!assetId) { el.pause(); el.removeAttribute("src"); el.load(); setSource(null); return; }
    routeThroughGain(el);
    latest.current.fetchUrl(assetId).then((url) => {
      if (!live) return;
      el.src = url;
      el.load();
      setSource({ assetId, fetchedAt: Date.now() });
    }).catch(() => { if (live) { failed.current = true; setProblem(true); } });
    return () => { live = false; };
  }, [assetId, attempt]);

  // A link that stopped working (expired, a network drop): try once with a fresh one.
  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    const onError = () => {
      if (!el.getAttribute("src")) return;
      if (!retried.current) { retried.current = true; setAttempt((n) => n + 1); return; }
      failed.current = true;
      setProblem(true);
    };
    el.addEventListener("error", onError);
    return () => el.removeEventListener("error", onError);
  }, []);

  // Pressing play again asks again for a link that could not be had.
  useEffect(() => {
    if (opts.playing && failed.current) { failed.current = false; retried.current = false; setAttempt((n) => n + 1); }
  }, [opts.playing]);

  // Follow the player: every frame, set the element to what it should be doing at the timeline position. A track that
  // ended, a loop or a seek back, and a link that arrives late are all the same case: it should be playing and is not.
  useEffect(() => {
    const el = audio.current;
    const { playing, music } = latest.current;
    if (!el) return;
    if (!playing || !music || !source || source.assetId !== music.assetId) { el.pause(); return; }
    if (Date.now() - source.fetchedAt > URL_MAX_AGE_MS) { setAttempt((n) => n + 1); return; }
    let raf = 0;
    let stopped = false;
    let starting = false;
    let refused = false;
    let gain: ((t: number) => number) | null = null;
    let gainKey: unknown[] = [];
    const tick = () => {
      const l = latest.current;
      if (!l.music) return;
      const t = l.at();
      const key = [l.music, l.blocks, l.durationMs];
      if (!gain || key.some((k, i) => k !== gainKey[i])) { gain = createMusicGain(l.blocks, l.music, l.durationMs); gainKey = key; }
      setLevel(el, elementVolume(gain(t)));
      if (el.playbackRate !== l.rate) el.playbackRate = l.rate;
      const trackMs = Number.isFinite(el.duration) ? el.duration * 1000 : Infinity;
      const pos = trackPosition(t, l.music.startMs ?? 0, trackMs, l.music.loop === true);
      el.loop = l.music.loop === true;
      if (t >= l.durationMs || pos === null) {
        if (!el.paused) el.pause(); // the track is over here; play() would start it from 0 again
      } else if (el.paused) {
        if (!starting && !refused) {
          starting = true;
          el.currentTime = pos / 1000;
          el.play().then(() => { starting = false; retried.current = false; if (!stopped) setProblem(false); }, (e: unknown) => {
            starting = false;
            if (stopped || (e as { name?: string } | null)?.name === "AbortError") return;
            refused = true; // until play is pressed again
            setProblem(true);
          });
        }
      } else if (needsResync(el.currentTime * 1000, pos)) el.currentTime = pos / 1000;
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => { stopped = true; cancelAnimationFrame(raf); el.pause(); };
  }, [opts.playing, assetId, source]);

  return { audio, problem };
}
