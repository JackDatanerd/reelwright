"use client";
// Session 23: plays the sound effects under the preview, with Web Audio so each starts at its own sample. The built-in
// sounds are the very samples the exporter mixes. It is still an approximation: the clock is read once a frame, and a
// preview speed other than 1x changes the pitch.
import { useEffect, useRef, useState } from "react";
import { BUILTIN_SFX, SFX_EDGE_FADE_MS, SFX_RATE, builtinSound, sfxGain, type BuiltinSfx } from "@reelwright/core";
import { audioContext } from "./audio";
import { dueCues, jumped, type Cue } from "./sfx";

const AHEAD_MS = 250;

interface Options {
  cues: readonly Cue[];
  playing: boolean;
  at: () => number;
  rate: number;
  fetchUrl: (assetId: string) => Promise<string>;
}

export function useSfxPreview({ cues, playing, at, rate, fetchUrl }: Options) {
  const [problem, setProblem] = useState(false);
  const buffers = useRef(new Map<string, AudioBuffer>());
  const loading = useRef(new Set<string>());
  const live = useRef({ cues, at, rate, fetchUrl });
  live.current = { cues, at, rate, fetchUrl };
  const wanted = [...new Set(cues.map((c) => c.key))].sort().join(" ");

  // Get the samples of every sound in use. A download that failed is asked for again when play is pressed.
  const load = () => {
    if (!wanted) return;
    const ctx = audioContext();
    if (!ctx) return;
    for (const key of wanted.split(" ")) {
      if (buffers.current.has(key) || loading.current.has(key)) continue;
      const name = key.slice(key.indexOf(":") + 1);
      if (key.startsWith("builtin:")) {
        if (!(BUILTIN_SFX as readonly string[]).includes(name)) continue;
        const x = builtinSound(name as BuiltinSfx);
        const b = ctx.createBuffer(1, x.length, SFX_RATE);
        b.getChannelData(0).set(x);
        buffers.current.set(key, b);
        continue;
      }
      loading.current.add(key);
      void live.current.fetchUrl(name)
        .then(async (url) => {
          const r = await fetch(url);
          if (!r.ok) throw new Error("fetch_failed");
          buffers.current.set(key, await ctx.decodeAudioData(await r.arrayBuffer()));
          setProblem(false);
        })
        .catch(() => setProblem(true))
        .finally(() => loading.current.delete(key));
    }
  };

  // Ahead of playing.
  useEffect(load, [wanted]);

  useEffect(() => {
    if (!playing || !wanted) return;
    const ctx = audioContext();
    if (!ctx) return;
    load();
    void ctx.resume().catch(() => setProblem(true));
    const sounding = new Set<AudioBufferSourceNode>();
    const done = new Set<string>();
    const stopAll = () => { for (const s of sounding) { try { s.stop(); } catch { /* already over */ } } sounding.clear(); done.clear(); };
    let raf = 0;
    let before = live.current.at();
    let cuesWere = live.current.cues;
    let rateWas = live.current.rate;
    const tick = () => {
      const l = live.current;
      const t = l.at();
      // A seek, a loop, an edit or another speed: what was scheduled is no longer right.
      if (jumped(before, t) || cuesWere !== l.cues || rateWas !== l.rate) { stopAll(); cuesWere = l.cues; rateWas = l.rate; }
      before = t;
      for (const s of dueCues(l.cues, t, AHEAD_MS * l.rate, (key) => { const b = buffers.current.get(key); return b ? b.duration * 1000 : null; }, done)) {
        const source = ctx.createBufferSource();
        source.buffer = buffers.current.get(s.cue.key)!;
        source.playbackRate.value = l.rate;
        const gain = ctx.createGain();
        gain.gain.value = sfxGain(s.cue.gainDb);
        source.connect(gain).connect(ctx.destination);
        const when = ctx.currentTime + s.inMs / l.rate / 1000;
        // It begins before the video does, and this is that beginning.
        const early = s.cue.hitMs - s.cue.atMs;
        if (early > 0 && s.offsetMs < early + 50 && gain.gain.linearRampToValueAtTime) {
          gain.gain.setValueAtTime(0, when);
          gain.gain.linearRampToValueAtTime(sfxGain(s.cue.gainDb), when + SFX_EDGE_FADE_MS / 1000);
        }
        source.start(when, s.offsetMs / 1000);
        source.onended = () => sounding.delete(source);
        sounding.add(source);
        done.add(s.cue.id);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); stopAll(); };
  }, [playing, wanted]);

  useEffect(() => () => { buffers.current.clear(); }, []);
  return { problem };
}
