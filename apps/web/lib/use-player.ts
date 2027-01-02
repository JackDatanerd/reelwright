"use client";
// Session 6: React wrapper around PlayerController. One <video> (its audio is the clock) with a canvas
// laid over it; captions are drawn on the canvas by @reelwright/renderer.
import { useCallback, useEffect, useRef, useState } from "react";
import { captionAt, fxAt, RATIO_SIZE, type BrollSpan, type Caption, type FxSpan, type Ratio, type ReframeKey, type Segment } from "@reelwright/core";
import { drawCaption, drawTitles, paintKey, titlesKey, type Ctx2D, type RenderTitle } from "@reelwright/renderer";
import type { Template } from "@reelwright/templates";
import { unlockOnGesture } from "./audio";
import { BrollPreview } from "./broll";
import { PlayerController, type Frame } from "./player";
import { stageFraming } from "./reframe";
import { boxKey } from "./caption-box";

export type PlayerProblem = "load_failed" | "play_blocked" | null;

interface Options {
  segments: readonly Segment[];
  captions: readonly Caption[];
  /** A fresh signed playback URL for an asset. */
  fetchUrl: (assetId: string) => Promise<string>;
  /** The key of the word being spoken at a frame, for highlighting; null when none. */
  activeOf: (f: Frame) => string | null;
  /** How captions look (Session 7). */
  template: Template;
  /** Goes up when something the drawing depends on, such as the template's font, became ready: forces a redraw. */
  renderEpoch: number;
  /** Text on screen, drawn over the captions. */
  titles?: readonly RenderTitle[];
  /** Session 14: the crop keys of a clip, or null for Fit. Applied to the picture at every frame. */
  reframeOf: (clipId: string) => readonly ReframeKey[] | null;
  /** Session 17: the output shape shown. */
  ratio?: Ratio;
  /** Session 20: the effects, exactly as the export plan will carry them. */
  fx?: readonly FxSpan[];
  /** Session 21: B-roll on the timeline. */
  broll?: readonly BrollSpan[];
}

const URL_MAX_AGE_MS = 45 * 60 * 1000; // links last 1 hour
const LOAD_TIMEOUT_MS = 30_000;
/** A wait shorter than this (most cuts) is not worth showing, or stopping the music for. */
const BUFFER_AFTER_MS = 250;
/** A second error this soon after a reload means reloading does not help. */
const RECOVER_GAP_MS = 10_000;
const NO_SPANS: readonly FxSpan[] = [];
const NO_BROLL: readonly BrollSpan[] = [];

const NO_TITLES: readonly RenderTitle[] = [];

export function usePlayer({ segments, captions, fetchUrl, activeOf, template, renderEpoch, reframeOf, ratio = "9:16", fx = NO_SPANS, broll = NO_BROLL, titles = NO_TITLES }: Options) {
  const size = RATIO_SIZE[ratio];
  const video = useRef<HTMLVideoElement>(null);
  const video2 = useRef<HTMLVideoElement>(null);
  /** Session 21: the two B-roll elements; on the page only while the project has B-roll. */
  const broll1 = useRef<HTMLVideoElement>(null);
  const broll2 = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ctl = useRef<PlayerController | null>(null);
  /** Session 20: the white sheet of a flash, and the blur of a whip-pan. */
  const flash = useRef<HTMLDivElement>(null);
  const blur = useRef<SVGFEGaussianBlurElement>(null);
  const live = useRef({ segments, captions, fetchUrl, activeOf, template, renderEpoch, reframeOf, fx, broll, titles });
  live.current = { segments, captions, fetchUrl, activeOf, template, renderEpoch, reframeOf, fx, broll, titles };
  const [source, setSource] = useState<{ w: number; h: number } | null>(null);
  /** The last caption block drawn (frame pixels). Kept while no caption is on screen, so the caption box can still be shown. */
  const [block, setBlock] = useState<{ left: number; top: number; right: number; bottom: number; key: string } | null>(null);

  const [playing, setPlaying] = useState(false);
  /** The video is loading or has run out of data while playing: sound that goes with it should wait. */
  const [buffering, setBuffering] = useState(false);
  const [timelineMs, setTimelineMs] = useState(0);
  const [active, setActive] = useState<string | null>(null);
  const [problem, setProblem] = useState<PlayerProblem>(null);
  const [rate, setRateState] = useState(1);
  const [loop, setLoopState] = useState<{ start: number; end: number } | null>(null);
  const drawn = useRef("");

  useEffect(() => {
    const first = video.current;
    if (!first) return;
    // Session 9: a second element, parked on the next piece, so a cut is a swap and not a stalling seek. Without it
    // (an old browser, a test page with one element) everything works as before, with a seek at each cut.
    const second = video2.current;
    const both = second ? [first, second] : [first];
    let current = first;
    const other = (): HTMLVideoElement | null => (second ? (current === first ? second : first) : null);
    const urls = new Map<string, { url: string; at: number }>();
    let loadToken = 0;
    /** Which file each element was last given, so a broken link can be dropped from the cache. */
    const held = new Map<HTMLVideoElement, string>();

    const urlOf = async (assetId: string): Promise<string> => {
      let hit = urls.get(assetId);
      if (!hit || Date.now() - hit.at > URL_MAX_AGE_MS) {
        hit = { url: await live.current.fetchUrl(assetId), at: Date.now() };
        urls.set(assetId, hit);
      }
      return hit.url;
    };

    /** Wait for one event on an element; reject on a media error or after a time. */
    const once = (el: HTMLVideoElement, ok: string, ms: number, onBad?: () => void): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        const done = (err?: Error) => { clearTimeout(timer); el.removeEventListener(ok, good); el.removeEventListener("error", bad); err ? reject(err) : resolve(); };
        const good = () => done();
        const bad = () => { onBad?.(); done(new Error("media_error")); };
        const timer = setTimeout(() => done(new Error("timeout")), ms);
        el.addEventListener(ok, good);
        el.addEventListener("error", bad);
      });

    const load = async (assetId: string): Promise<void> => {
      const token = ++loadToken;
      const url = await urlOf(assetId);
      if (token !== loadToken) throw new Error("superseded");
      const el = current;
      held.set(el, assetId);
      const ready = once(el, "loadedmetadata", LOAD_TIMEOUT_MS, () => urls.delete(assetId));
      el.src = url;
      el.load();
      await ready;
      if (token !== loadToken) throw new Error("superseded");
    };

    // What the controller sees: always the element that is playing.
    const media = {
      get currentTime() { return current.currentTime; },
      set currentTime(x: number) { current.currentTime = x; },
      get paused() { return current.paused; },
      get ended() { return current.ended; },
      get playbackRate() { return current.playbackRate; },
      set playbackRate(r: number) { both.forEach((e) => { e.playbackRate = r; }); },
      play: () => current.play(),
      pause: () => current.pause(),
    };

    let prepareToken = 0;
    let swapToken = 0;
    /** The element a swap under way is bringing up. */
    let incoming: HTMLVideoElement | null = null;
    const standby = second
      ? {
          async prepare(assetId: string, srcMs: number): Promise<void> {
            const el = other()!;
            const token = ++prepareToken;
            const url = await urlOf(assetId);
            if (token !== prepareToken) throw new Error("superseded");
            el.pause();
            el.volume = 0;
            held.set(el, assetId);
            if (el.src !== url || el.error) {
              const ready = once(el, "loadedmetadata", LOAD_TIMEOUT_MS, () => urls.delete(assetId));
              el.src = url;
              el.load();
              await ready;
            }
            if (token !== prepareToken) throw new Error("superseded");
            const parked = once(el, "seeked", 5000);
            el.currentTime = srcMs / 1000;
            await parked;
            if (token !== prepareToken) throw new Error("superseded");
          },
          async swap(delayMs: number, fadeMs: number, rate: number): Promise<void> {
            const next = other()!;
            const old = current;
            const token = ++swapToken;
            const stillWanted = () => { if (token !== swapToken) throw new Error("superseded"); };
            incoming = next;
            await new Promise<void>((r) => setTimeout(r, delayMs));
            stillWanted();
            next.playbackRate = rate;
            await next.play(); // may be refused by a browser that wants a tap for this element: the controller then falls back to a seek
            stillWanted();
            next.style.visibility = "visible";
            // A short blend: the old sound down while the new comes up. Timers, not sample-exact: the export is the exact one.
            const steps = Math.max(1, Math.round(fadeMs / 4));
            for (let i = 1; i <= steps; i++) {
              await new Promise<void>((r) => setTimeout(r, fadeMs / steps));
              stillWanted();
              next.volume = Math.min(1, i / steps);
              old.volume = Math.max(0, 1 - i / steps);
            }
            old.pause();
            old.style.visibility = "hidden";
            old.volume = 1;
            next.volume = 1;
            current = next;
            incoming = null;
          },
          discard(): void {
            prepareToken++;
            swapToken++;
            if (!incoming) return;
            incoming.pause();
            incoming.style.visibility = "hidden";
            incoming = null;
            current.volume = 1;
          },
        }
      : undefined;

    const c = new PlayerController({
      media,
      ...(standby ? { standby } : {}),
      segments: () => live.current.segments,
      load,
      onError: (code) => setProblem(code),
    });
    ctl.current = c;
    let recoveredAt = -Infinity;
    const onMediaError = (e: Event) => {
      const el = e.currentTarget as HTMLVideoElement;
      const asset = held.get(el);
      if (asset) urls.delete(asset);
      if (el !== current) { c.standbyFailed(); return; } // the video on screen is fine
      if (c.loading) return; // the load under way reports it
      if (performance.now() - recoveredAt < RECOVER_GAP_MS) { c.invalidate(); c.pause(); setProblem("load_failed"); return; }
      recoveredAt = performance.now();
      void c.recover();
    };
    both.forEach((e) => e.addEventListener("error", onMediaError));
    if (second) second.style.visibility = "hidden";
    const forgetUnlock = both.map(unlockOnGesture);

    const brollPreview = new BrollPreview(urlOf, () => setProblem("load_failed"), (id) => urls.delete(id));
    const brollEls = (): HTMLVideoElement[] => [broll1.current, broll2.current].filter((e): e is HTMLVideoElement => e !== null);

    let raf = 0;
    let lastBucket = -1;
    let lastPlaying = false;
    // The frame loop sends a value only when it changes. Setting the same one again is not free: while React has a
    // deferred update waiting (the editor's caption checks) it becomes a real render, and one a frame never lets that
    // update finish.
    let lastWaits = false;
    let lastSize = "";
    let lastActive: unknown;
    let lastLoop: unknown;
    let stalledSince: number | null = null;
    // Cuts, the loop, ducking and effects all run once a frame, and a hidden tab gets no frames: the video would play
    // straight through removed words. So hiding the page pauses.
    const onHidden = () => {
      if (document.visibilityState !== "hidden" || !c.playing) return;
      c.pause();
      brollEls().forEach((e) => e.pause());
      lastPlaying = false;
      stalledSince = null;
      setPlaying(false);
      lastWaits = false;
      setBuffering(false);
    };
    document.addEventListener("visibilitychange", onHidden);
    let placed = "";
    const framed = new Map<Element, string>();
    const ctx = canvas.current?.getContext("2d") ?? null;
    const frame = () => {
      const f = c.tick();
      const isOn = c.playing;
      if (isOn !== lastPlaying) { lastPlaying = isOn; setPlaying(isOn); }
      const stalled = isOn && (c.loading || (current.readyState >= 1 && current.readyState < 3 && !current.ended));
      stalledSince = stalled ? stalledSince ?? performance.now() : null;
      const waits = stalledSince !== null && performance.now() - stalledSince >= BUFFER_AFTER_MS;
      if (waits !== lastWaits) { lastWaits = waits; setBuffering(waits); }
      if (f) {
        // The shape is read from the canvas itself, so framing and drawing always match what is on the page.
        const shape = canvas.current ? { width: canvas.current.width, height: canvas.current.height } : RATIO_SIZE["9:16"];
        // Reframe (Session 14): each element is positioned from the clip's crop path at this moment, using its own picture size.
        // The parked element is framed as the piece it holds, so it does not show with this clip's crop when swapped in.
        const parked = c.upcoming;
        for (const el of both) {
          const as = el !== current && parked ? parked : f;
          const fr = stageFraming(live.current.reframeOf(as.clipId), as.srcMs, el.videoWidth, el.videoHeight, shape);
          if (el.style.objectFit !== fr.fit) el.style.objectFit = fr.fit;
          if (el.style.objectPosition !== fr.position) el.style.objectPosition = fr.position;
          framed.set(el, fr.transform ?? "");
        }
        // Effects (Session 20): the same function of time the exporter samples.
        const now = fxAt(live.current.fx, f.timelineMs);
        const transform = now.zoom === 1 && now.dx === 0 && now.dy === 0 ? "" : `translate(${now.dx * 100}%, ${now.dy * 100}%) scale(${now.zoom})`;
        const filter = now.blur > 0 ? "url(#rw-whip)" : "";
        // B-roll (Session 21) lies over the voice's picture, and the effects act on it too.
        const over = brollEls();
        if (over.length) brollPreview.update(over, live.current.broll, f.timelineMs, isOn && !waits, c.previewRate); // B-roll is always at normal speed
        for (const el of [...both, ...over]) {
          // The effect acts on the finished frame, so it comes first; the reframe's own zoom is applied to the picture inside it.
          const both2 = [transform, framed.get(el) ?? ""].filter(Boolean).join(" ");
          if (el.style.transform !== both2) el.style.transform = both2;
          if (el.style.filter !== filter) el.style.filter = filter;
        }
        // The filter works before the zoom, the export's blur after it: divide so both are as wide on screen.
        if (now.blur > 0) blur.current?.setAttribute("stdDeviation", `${(now.blur * current.clientWidth) / now.zoom} 0`);
        if (flash.current) flash.current.style.opacity = String(now.flash);
        const vw = current.videoWidth; const vh = current.videoHeight;
        if (vw > 0 && vh > 0 && `${vw}x${vh}` !== lastSize) { lastSize = `${vw}x${vh}`; setSource({ w: vw, h: vh }); }
        const { captions: caps, activeOf: of, template: tpl, renderEpoch: epoch } = live.current;
        const cap = captionAt(caps, f.timelineMs);
        // Redraw only when what is on screen changes: other words, another template, a new spoken word, a frame of
        // the pop-in, or the font becoming ready.
        // Paused, the caption is shown settled: parking on its first instant must not show an empty picture.
        const opts = { settled: !f.playing };
        const shownTitles = live.current.titles;
        const key = `${paintKey(cap, tpl, f.timelineMs, opts)}~${titlesKey(shownTitles, f.timelineMs, opts)}#${epoch}#${shape.height}`;
        if (ctx && key !== drawn.current) {
          // A block measured in another shape says nothing about this one.
          // Nor does one laid out for another template or caption box.
          const place = `${tpl.id}|${tpl.position.centerXRatio}|${tpl.position.centerYRatio}|${tpl.position.maxWidthRatio}`;
          if (!drawn.current.endsWith(`#${shape.height}`) || place !== placed) setBlock(null);
          placed = place;
          drawn.current = key;
          const laid = drawCaption(ctx as unknown as Ctx2D, cap, shape, tpl, f.timelineMs, opts);
          drawTitles(ctx as unknown as Ctx2D, shownTitles, shape, f.timelineMs, opts);
          canvas.current!.dataset.titles = shownTitles.filter((t) => f.timelineMs >= t.start && f.timelineMs < t.end).map((t) => t.words.map((w) => w.text).join(" ")).join(" | ");
          if (laid.lines.length > 0) { const b = laid.block; const at = boxKey(tpl); setBlock((o) => (o && o.key === at && o.left === b.left && o.top === b.top && o.right === b.right && o.bottom === b.bottom ? o : { ...b, key: at })); }
          canvas.current!.dataset.caption = cap?.text ?? ""; // the words on screen, readable by browser tests
          canvas.current!.dataset.template = tpl.id;
        }
        const on = of(f);
        if (on !== lastActive) { lastActive = on; setActive(on); }
        if (c.loop !== lastLoop) { lastLoop = c.loop; setLoopState(c.loop); }
        const bucket = Math.floor(f.timelineMs / 100);
        if (bucket !== lastBucket) { lastBucket = bucket; setTimelineMs(f.timelineMs); }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); document.removeEventListener("visibilitychange", onHidden); forgetUnlock.forEach((f) => f()); brollEls().forEach((e) => e.pause()); both.forEach((e) => e.removeEventListener("error", onMediaError)); c.pause(); ctl.current = null; };
  }, []);

  /** True once anything has moved the playhead, set at the moment of asking, before the video has loaded. */
  const moved = useRef(false);
  const hasMoved = useCallback(() => moved.current, []);
  const seek = useCallback(async (ms: number) => { moved.current = true; setProblem(null); const f = await ctl.current?.seek(ms); if (f) setTimelineMs(f.timelineMs); return f ?? null; }, []);
  const play = useCallback(async () => { setProblem(null); await ctl.current?.play(); }, []);
  const pause = useCallback(() => { ctl.current?.pause(); }, []); // the chosen speed stays for the next Play
  const toggle = useCallback(() => (ctl.current?.playing ? pause() : void play()), [pause, play]);
  const setRate = useCallback((r: number) => { ctl.current?.setRate(r); setRateState(r); }, []);
  const setLoop = useCallback((r: { start: number; end: number } | null) => { ctl.current?.setLoop(r); setLoopState(r); }, []);
  const at = useCallback(() => ctl.current?.timelineMs ?? 0, []);
  /** The controller's own answer, for key handling: the `playing` state above lags by a frame. */
  const isPlaying = useCallback(() => ctl.current?.playing ?? false, []);

  return { video, video2, broll1, broll2, canvas, flash, blur, playing, buffering, timelineMs, active, problem, rate, seek, play, pause, toggle, setRate, at, isPlaying, loop, setLoop, hasMoved, source, block, size };
}
