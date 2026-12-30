// Session 21: B-roll in the preview. Two muted video elements lie over the voice's picture: one shows the B-roll of
// this moment, the other is made ready for the next one. Which B-roll shows when comes from core's `brollAt`, the
// same answer the exporter gets; how closely the browser follows it is approximate. No React, so it is tested alone.
import { brollAt, type BrollSpan } from "@reelwright/core";

export interface BrollFile { id: string; filename: string; status: string; durationMs: number | null; /** The picture's size, once it is known. */ width?: number | null; height?: number | null }

export interface BrollMedia {
  src: string;
  currentTime: number;
  readonly paused: boolean;
  readonly seeking: boolean;
  readonly readyState: number;
  readonly duration: number;
  /** Set by the browser when the file could not be loaded or stopped loading. */
  readonly error?: unknown;
  muted: boolean;
  playbackRate: number;
  play(): Promise<void> | void;
  pause(): void;
  load(): void;
  style: { visibility: string; objectFit: string };
}

/** Start loading the next piece this long before it shows. */
export const BROLL_AHEAD_MS = 2000;
/** While playing, move the B-roll only when it is this far off (a seek shows as a stutter). */
const DRIFT_S = 0.15;
/** While parked, about half a frame. */
const PARKED_S = 0.016;
/** After a second failure, wait this long before asking again: update() runs every frame. */
const RETRY_MS = 5000;

const keyOf = (s: BrollSpan) => `${s.assetId}:${s.start}:${s.srcStart}`;
interface Slot { key: string; assetId: string; loaded: boolean; failedAt?: number }

export class BrollPreview {
  private slots = new WeakMap<BrollMedia, Slot>();
  private brokeAt = new WeakMap<BrollMedia, number>();

  constructor(
    private readonly urlOf: (assetId: string) => Promise<string>,
    private readonly onError: () => void = () => {},
    /** Drop a cached link that stopped working. */
    private readonly forget: (assetId: string) => void = () => {},
    private readonly now: () => number = () => Date.now(),
  ) {}

  private take(el: BrollMedia, s: BrollSpan): Slot {
    let old = this.slots.get(el);
    if (old?.loaded && el.error) {
      // Most likely an expired link: a fresh one at once, but not over and over.
      this.forget(old.assetId);
      const t = this.now();
      const again = t - (this.brokeAt.get(el) ?? -Infinity) < RETRY_MS;
      this.brokeAt.set(el, t);
      if (again) { old.loaded = false; old.failedAt = t; this.onError(); } else old = undefined;
    }
    if (old?.failedAt !== undefined && this.now() - old.failedAt >= RETRY_MS) old = undefined;
    if (old && old.assetId === s.assetId) {
      if (old.key !== keyOf(s)) { old.key = keyOf(s); if (old.loaded) el.currentTime = s.srcStart / 1000; }
      return old;
    }
    const slot: Slot = { key: keyOf(s), assetId: s.assetId, loaded: false };
    this.slots.set(el, slot);
    el.muted = true;
    el.pause();
    this.urlOf(s.assetId).then(
      (url) => {
        if (this.slots.get(el) !== slot) return; // it was given something else meanwhile
        el.src = url;
        el.load();
        slot.loaded = true;
      },
      () => { if (this.slots.get(el) === slot) { slot.failedAt = this.now(); this.onError(); } },
    );
    return slot;
  }

  /** Call every animation frame. Returns the element now showing B-roll, or null when the voice's picture shows. */
  update(els: readonly BrollMedia[], spans: readonly BrollSpan[], t: number, playing: boolean, rate: number): BrollMedia | null {
    const cur = brollAt(spans, t);
    const next = spans.find((s) => s.start > t && s.start - t <= BROLL_AHEAD_MS);
    const holds = (el: BrollMedia, s: BrollSpan | null | undefined) => !!s && this.slots.get(el)?.key === keyOf(s);
    const curEl = cur ? els.find((e) => holds(e, cur)) ?? els.find((e) => !holds(e, next)) ?? els[0] : undefined;
    const nextEl = next ? els.find((e) => e !== curEl && holds(e, next)) ?? els.find((e) => e !== curEl) : undefined;
    let showing: BrollMedia | null = null;
    for (const el of els) {
      if (cur && el === curEl) {
        const slot = this.take(el, cur);
        const want = (cur.srcStart + (t - cur.start)) / 1000;
        const ready = slot.loaded && el.readyState >= 1;
        const over = ready && want >= el.duration; // the video ran out: the voice's picture comes back
        if (ready && !over) {
          el.playbackRate = rate;
          if (!el.seeking && Math.abs(el.currentTime - want) > (playing ? DRIFT_S : PARKED_S)) el.currentTime = want;
          if (playing && el.paused) void el.play()?.catch(() => { /* a muted video is rarely refused; it stays parked */ });
        }
        if ((!playing || over) && !el.paused) el.pause();
        const visible = ready && !over && el.readyState >= 2;
        el.style.objectFit = cur.fit ? "contain" : "cover";
        el.style.visibility = visible ? "visible" : "hidden";
        if (visible) showing = el;
        continue;
      }
      if (next && el === nextEl) {
        const slot = this.take(el, next);
        if (slot.loaded && el.readyState >= 1 && !el.seeking && Math.abs(el.currentTime - next.srcStart / 1000) > PARKED_S) el.currentTime = next.srcStart / 1000;
      }
      if (!el.paused) el.pause();
      el.style.visibility = "hidden";
    }
    return showing;
  }
}
