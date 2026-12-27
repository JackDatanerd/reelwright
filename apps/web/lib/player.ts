// Session 6: the preview player's brain, without React or the DOM, so it can be tested with a fake clock.
//
// The media element's audio is the master clock. Each animation frame, `tick()` reads where the media is
// (source time), asks core's `stepPlayback` which segment that is and what the timeline time is, and moves
// the media when a segment ends. Captions and the highlighted word are looked up from that timeline time,
// so they can never run ahead of or behind the sound.
import { SEEK_TOLERANCE_MS, segmentIndexAt, segmentSource, speedAt, stepPlayback, type Segment } from "@reelwright/core";

export interface MediaLike {
  currentTime: number; // seconds
  readonly paused: boolean;
  readonly ended: boolean;
  playbackRate: number;
  play(): Promise<void>;
  pause(): void;
}

/**
 * Session 9: a second, parked media element that is made ready for the next piece while the current one plays,
 * so a cut is a swap and not a seek (a seek stalls for a moment). The controller reads its clock from `media`,
 * which the hook points at whichever element is playing.
 */
export interface Standby {
  /** Load the asset into the parked element and park it, paused, at `srcMs`. Rejects when that cannot be done. */
  prepare(assetId: string, srcMs: number): Promise<void>;
  /**
   * After `delayMs`, start the parked element, blend over `fadeMs` (sound of the old one down, the new one up),
   * then make it the element `media` points at. Resolves when it has been made the active one. It plays at `rate`.
   */
  swap(delayMs: number, fadeMs: number, rate: number): Promise<void>;
  /** Drop whatever was prepared, and call off a swap that has not finished: the old element stays the one `media` points at. */
  discard(): void;
}

/** Start getting the next piece ready when this much sound (ms) is left in the current one. */
export const PREPARE_AHEAD_MS = 900;
/** Hand over once this little (ms) is left: about one animation frame, so the swap is timed by a timer, not by the frame. */
export const SWAP_WINDOW_MS = 40;

export interface PlayerDeps {
  media: MediaLike;
  standby?: Standby;
  segments: () => readonly Segment[];
  /** Put this asset's video in the media element; resolve when it can be seeked, reject if it cannot be loaded. */
  load: (assetId: string) => Promise<void>;
  onError: (code: "load_failed" | "play_blocked") => void;
}

export interface Frame {
  timelineMs: number;
  srcMs: number;
  segIndex: number;
  clipId: string;
  assetId: string;
  playing: boolean;
}

/** A place to move to: a moment of one piece of a particular list of pieces. */
interface Spot { segs: readonly Segment[]; segIndex: number; assetId: string; srcMs: number; timelineMs: number }

/** The next piece being readied on the parked element. `failed` = not to be tried again for this cut. */
interface Prep { segIndex: number; assetId: string; at: number; clipId: string; ready: boolean; failed: boolean }

export class PlayerController {
  private loaded: string | null = null;
  private segIndex = 0;
  private lastTl = 0;
  private last: Frame | null = null;
  private wantPlay = false;
  private epoch = 0;
  private busy = false;
  private seen: readonly Segment[] | null = null;
  private prep: Prep | null = null;
  private swapping = false;
  /** Goes up when a swap is called off, so its late answer is ignored. */
  private swapSeq = 0;

  /** Session 19: repeat this stretch of the timeline while playing. A move outside it ends the loop. */
  private range: { start: number; end: number } | null = null;

  constructor(private readonly d: PlayerDeps) {}

  /** The preview speed button. A clip's own speed (Session 22) is multiplied on top of it. */
  private base = 1;
  get previewRate(): number { return this.base; }

  /** The element's rate at a moment of a piece, in steps of 0.05 so a ramp does not change it on every frame. */
  private rateFor(seg: Pick<Segment, "speed">, srcMs: number): number {
    return this.base * (Math.round(speedAt(seg.speed, srcMs) * 20) / 20);
  }

  private applyRate(seg: Pick<Segment, "speed">, srcMs: number): void {
    const want = this.rateFor(seg, srcMs);
    if (this.d.media.playbackRate !== want) this.d.media.playbackRate = want;
  }

  get loop(): { start: number; end: number } | null { return this.range; }
  setLoop(range: { start: number; end: number } | null): void { this.range = range; }

  get frame(): Frame | null { return this.last; }
  get timelineMs(): number { return this.lastTl; }
  /** Playing as the person means it: a video still loading for the next piece does not count as paused. */
  get playing(): boolean { return this.wantPlay && (this.busy || this.swapping || !this.d.media.paused); }
  /** A video is being loaded or started. */
  get loading(): boolean { return this.busy; }
  /** The piece readied on the parked element, so it can be framed as itself before it shows. */
  get upcoming(): { clipId: string; srcMs: number } | null {
    return this.prep?.ready ? { clipId: this.prep.clipId, srcMs: this.prep.at } : null;
  }

  private duration(): number { const s = this.d.segments(); return s.length ? s[s.length - 1]!.tlEnd : 0; }

  private frameAt(segs: readonly Segment[], segIndex: number, timelineMs: number, srcMs: number): Frame {
    const seg = segs[segIndex]!;
    return { timelineMs, srcMs, segIndex, clipId: seg.clipId, assetId: seg.assetId, playing: this.playing };
  }

  private loadSeq = 0;

  private async ensure(assetId: string): Promise<void> {
    if (this.loaded === assetId) return;
    this.loaded = null;
    const mine = ++this.loadSeq;
    await this.d.load(assetId);
    // A newer load has started since: the media element belongs to that one, so this one must not claim it.
    if (mine !== this.loadSeq) throw new Error("superseded");
    this.loaded = assetId;
  }

  /** Where a timeline time is in the pieces as they are now; null when there are none. At or after the end is the end. */
  private spotAt(timelineMs: number, segs: readonly Segment[] = this.d.segments()): Spot | null {
    const i = segmentIndexAt(segs, timelineMs);
    if (i < 0) return null;
    const seg = segs[i]!;
    const total = segs[segs.length - 1]!.tlEnd;
    if (timelineMs >= total) return { segs, segIndex: i, assetId: seg.assetId, srcMs: seg.srcEnd, timelineMs: total };
    const tl = Math.min(Math.max(timelineMs, seg.tlStart), Math.max(seg.tlStart, seg.tlEnd - 1));
    return { segs, segIndex: i, assetId: seg.assetId, srcMs: segmentSource(seg, tl), timelineMs: tl };
  }

  /** Forget the parked piece and call off a swap on its way. */
  private drop(): void {
    this.swapSeq++;
    this.swapping = false;
    this.prep = null;
    this.d.standby?.discard();
  }

  /** The one way the media is moved: load what is needed, put the element there, and go on playing if wanted. */
  private async go(spot: Spot): Promise<Frame | null> {
    this.drop();
    const my = ++this.epoch;
    this.busy = true;
    try {
      let at = spot;
      for (;;) {
        await this.ensure(at.assetId);
        if (my !== this.epoch) return null;
        if (this.d.segments() === at.segs) break;
        // Edited while the video was loading: find the same timeline time again.
        const again = this.spotAt(at.timelineMs);
        if (!again) return null;
        at = again;
      }
      this.d.media.currentTime = at.srcMs / 1000;
      this.applyRate(at.segs[at.segIndex]!, at.srcMs); // after the load: loading a video resets its rate
      this.segIndex = at.segIndex;
      this.lastTl = at.timelineMs;
      this.seen = at.segs;
      this.last = this.frameAt(at.segs, at.segIndex, at.timelineMs, at.srcMs);
      if (this.wantPlay) await this.startMedia();
      return this.last;
    } catch {
      if (my === this.epoch) { this.wantPlay = false; this.d.onError("load_failed"); }
      return null;
    } finally {
      if (my === this.epoch) this.busy = false;
    }
  }

  /** Move the playhead. Resolves with the new frame, or null when nothing can be shown or a newer move replaced this one. */
  async seek(timelineMs: number): Promise<Frame | null> {
    const segs = this.d.segments();
    const total = segs.length ? segs[segs.length - 1]!.tlEnd : 0;
    const spot = this.spotAt(Math.min(timelineMs, Math.max(0, total - 1)), segs);
    if (!spot) return null;
    if (this.range && (timelineMs < this.range.start || timelineMs >= this.range.end)) this.range = null;
    return this.go(spot);
  }

  /** Forget the loaded video (it failed or its link expired); the next seek or play loads it again. */
  invalidate(): void { this.loaded = null; }

  /** The video element failed (a link that expired, a network drop): load it again and carry on where it was. */
  async recover(): Promise<void> {
    if (this.busy) return; // the load in progress reports its own failure
    this.loaded = null;
    const spot = this.spotAt(this.lastTl);
    if (spot) await this.go(spot);
  }

  /** The parked element failed: get the piece ready again. */
  standbyFailed(): void { if (!this.swapping) this.prep = null; }

  private async startMedia(): Promise<void> {
    const my = this.epoch;
    try { await this.d.media.play(); } catch (e) {
      // A pause, a newer move or a new load interrupts play(): that is not the browser refusing.
      if (!this.wantPlay || my !== this.epoch || (e as { name?: string } | null)?.name === "AbortError") return;
      this.wantPlay = false;
      this.d.onError("play_blocked");
    }
  }

  async play(): Promise<void> {
    const total = this.duration();
    if (total === 0) return;
    this.wantPlay = true;
    if (this.lastTl >= total - 1) { await this.seek(0); return; } // at the end: start again from the top
    if (this.loaded === null || this.last === null) { await this.seek(this.lastTl); return; } // loads, then starts because wantPlay is set
    await this.startMedia();
  }

  pause(): void {
    this.wantPlay = false;
    this.drop();
    this.d.media.pause();
    if (this.last) this.last = { ...this.last, playing: false };
  }

  toggle(): Promise<void> { return this.playing ? Promise.resolve(void this.pause()) : this.play(); }

  setRate(rate: number): void {
    this.base = rate;
    const seg = this.d.segments()[this.segIndex];
    if (seg) this.applyRate(seg, this.last?.srcMs ?? seg.srcStart);
    else this.d.media.playbackRate = rate;
  }

  /** Nothing is left to show (every line was cut): stop, so the video does not play on past the empty timeline. */
  private stop(): void {
    this.drop();
    this.epoch++;
    this.busy = false;
    this.wantPlay = false;
    this.d.media.pause();
    this.segIndex = 0;
    this.lastTl = 0;
  }

  /**
   * After an edit, find the piece the media element is showing: stay at the same timeline time if the loaded video is
   * there at this moment, else follow the line being shown to wherever it went. When neither holds (another video, or
   * that sound was cut), move the media to the same timeline time; true means that move is under way.
   */
  private resync(segs: readonly Segment[]): boolean {
    this.drop(); // what was readied for the old list of pieces may not be the next one now
    if (segs.length === 0) { this.stop(); return true; }
    if (this.loaded === null) {
      this.segIndex = Math.max(0, segmentIndexAt(segs, this.lastTl));
      return false;
    }
    const srcMs = Math.round(this.d.media.currentTime * 1000);
    const shows = (s: Segment | undefined) => !!s && s.assetId === this.loaded && srcMs >= s.srcStart && srcMs <= s.srcEnd;
    const tl = Math.min(this.lastTl, this.duration() - 1);
    let i = segmentIndexAt(segs, tl);
    if (!shows(segs[i])) i = segs.findIndex((s) => s.clipId === this.last!.clipId && shows(s));
    if (i >= 0) { this.segIndex = i; return false; }
    void this.seek(tl);
    return true;
  }

  /** Call every animation frame. Returns the current frame, or null before anything has been shown. */
  tick(): Frame | null {
    const segs = this.d.segments();
    if (segs !== this.seen && this.last && !this.busy) {
      // The project changed under us.
      this.seen = segs;
      if (this.resync(segs)) return this.last;
    }
    if (this.busy || this.loaded === null || this.last === null || segs.length === 0) return this.last;
    const m = this.d.media;
    const seg = segs[this.segIndex];
    if (!seg) return this.last;
    // A video file can end a few ms before the last word's end; treat that as reaching the segment's end.
    const srcMs = m.ended && this.wantPlay ? Math.max(Math.round(m.currentTime * 1000), seg.srcEnd) : Math.round(m.currentTime * 1000);
    const step = stepPlayback(segs, this.segIndex, srcMs);
    // A hand-over to the parked element is on its way: until it lands, the old element may run a few ms past its piece.
    if (this.swapping && step.kind !== "play") return this.last;
    if (this.range && this.wantPlay && (step.kind === "end" || step.timelineMs >= this.range.end)) {
      void this.seek(this.range.start);
      return this.last;
    }
    if (step.kind === "play") {
      this.segIndex = step.segIndex;
      this.lastTl = step.timelineMs;
      this.last = this.frameAt(segs, step.segIndex, step.timelineMs, step.srcMs);
      if (!this.swapping) this.applyRate(segs[step.segIndex]!, step.srcMs);
      this.handOver(segs, step.segIndex, step.srcMs);
    } else if (step.kind === "jump") {
      void this.go({ segs, segIndex: step.segIndex, assetId: step.assetId, srcMs: step.srcMs, timelineMs: step.timelineMs });
    } else {
      this.wantPlay = false;
      m.pause();
      const lastIdx = segs.length - 1;
      this.segIndex = lastIdx;
      this.lastTl = this.duration();
      this.last = this.frameAt(segs, lastIdx, this.lastTl, segs[lastIdx]!.srcEnd);
    }
    return this.last;
  }

  /** Gapless cuts: ready the next piece early, then swap to it at the end of this one. Anything unusual falls back to a seek. */
  private handOver(segs: readonly Segment[], i: number, srcMs: number): void {
    const sb = this.d.standby;
    const m = this.d.media;
    if (!sb || !this.wantPlay || m.paused || this.swapping) return;
    const seg = segs[i]!;
    const next = segs[i + 1];
    if (!next) return;
    // The loop goes back before the next piece would show: nothing to hand over to.
    if (this.range && next.tlStart >= this.range.end) return;
    // No gap in the source: the element just carries on (a change of speed there only changes its rate).
    if (next.assetId === seg.assetId && next.srcStart === seg.srcEnd) return;
    const rate = m.playbackRate > 0 ? m.playbackRate : 1;
    // The crossfade starts `lead` ms of source before the cut: that is when the new piece's early sound begins.
    const remainingMs = (seg.srcEnd - srcMs) / rate;
    if (remainingMs > PREPARE_AHEAD_MS) return;
    const target = i + 1;
    const at = Math.max(0, next.srcStart - Math.round(next.lead * speedAt(next.speed, next.srcStart)));
    const prep = this.prep;
    if (!prep || prep.segIndex !== target || prep.assetId !== next.assetId || prep.at !== at) {
      const mine: Prep = { segIndex: target, assetId: next.assetId, at, clipId: next.clipId, ready: false, failed: false };
      this.prep = mine;
      sb.prepare(next.assetId, at).then(
        () => { if (this.prep === mine) mine.ready = true; },
        () => { if (this.prep === mine) mine.failed = true; },
      );
      return;
    }
    if (prep.failed || !prep.ready || remainingMs > SWAP_WINDOW_MS) return;
    // `lead` and `tail` are output ms: only the preview button changes how long they take.
    const leadMs = next.lead / this.base;
    const fadeMs = (next.lead + seg.tail) / this.base;
    this.swapping = true;
    const my = ++this.swapSeq;
    sb.swap(Math.max(0, remainingMs - leadMs), fadeMs, this.rateFor(next, next.srcStart)).then(
      () => {
        if (my !== this.swapSeq) return;
        this.swapping = false;
        this.prep = null;
        this.loaded = next.assetId; // `media` now points at the element that holds it
        this.segIndex = target; // the next tick reads the new element's clock and puts the timeline where it really is
      },
      () => {
        if (my !== this.swapSeq) return;
        this.swapping = false; // the old element is still the one playing: the next tick seeks
        prep.failed = true;
        prep.ready = false;
      },
    );
  }
}
