import { describe, expect, it, vi } from "vitest";
import type { Segment } from "@reelwright/core";
import { PlayerController, type MediaLike } from "../lib/player";

class FakeMedia implements MediaLike {
  currentTime = 0;
  paused = true;
  ended = false;
  playbackRate = 1;
  playCalls = 0;
  rejectPlay = false;
  async play() { this.playCalls++; if (this.rejectPlay) throw new Error("blocked"); this.paused = false; }
  pause() { this.paused = true; }
  /** Let `ms` of sound go by. */
  advance(ms: number) { if (!this.paused) this.currentTime += ms / 1000; }
}

const seg = (clipId: string, assetId: string, srcStart: number, srcEnd: number, tlStart: number): Segment => ({ clipId, assetId, srcStart, srcEnd, tlStart, tlEnd: tlStart + srcEnd - srcStart, lead: 0, tail: 0 });
// clip c1 of asset A has a cut between 1000 and 1500; clip c2 is asset B.
const SEGS = [seg("c1", "A", 0, 1000, 0), seg("c1", "A", 1500, 2000, 1000), seg("c2", "B", 0, 800, 1500)];

function setup(segs: Segment[] = SEGS, loadImpl?: (id: string, m: FakeMedia) => Promise<void>, strict = true) {
  const media = new FakeMedia();
  const loads: string[] = [];
  const errors: string[] = [];
  let latest = "";
  const p = new PlayerController({
    media,
    segments: () => segs,
    // Like the real loader: a load that has been replaced by a newer one gives up without touching the media.
    load: async (id) => { latest = id; loads.push(id); if (loadImpl) await loadImpl(id, media); if (strict && latest !== id) throw new Error("superseded"); if (latest === id) { media.currentTime = 0; media.ended = false; } },
    onError: (c) => errors.push(c),
  });
  /** One animation frame of sound, then a tick. */
  const frame = async (ms = 16) => { media.advance(ms); const f = p.tick(); await Promise.resolve(); await Promise.resolve(); return f; };
  return { media, loads, errors, p, frame };
}

describe("PlayerController", () => {
  it("seeks into the right asset at the right source time", async () => {
    const { p, media, loads } = setup();
    const f = await p.seek(1200); // 200 ms into the second part of c1 = source 1700
    expect(loads).toEqual(["A"]);
    expect(media.currentTime).toBeCloseTo(1.7);
    expect(f).toMatchObject({ timelineMs: 1200, srcMs: 1700, clipId: "c1" });
    await p.seek(1600); // inside c2
    expect(loads).toEqual(["A", "B"]);
    expect(media.currentTime).toBeCloseTo(0.1);
  });

  it("plays through a cut in the same video without reloading it", async () => {
    const { p, media, loads, frame } = setup();
    await p.seek(900);
    await p.play();
    expect(media.paused).toBe(false);
    const seen: number[] = [];
    for (let i = 0; i < 20; i++) { const f = await frame(16); seen.push(f!.timelineMs); }
    // Source passed 1000: the player jumped over the cut to 1500.
    expect(media.currentTime).toBeGreaterThan(1.5);
    expect(loads).toEqual(["A"]);
    // The cut is invisible on the timeline: it only ever moves forward, by about a frame at a time, and no leap.
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]!);
      expect(seen[i]! - seen[i - 1]!).toBeLessThanOrEqual(40);
    }
    expect(seen.at(-1)!).toBeGreaterThan(1150);
    expect(seen.at(-1)!).toBeLessThan(1260);
  });

  it("moves on to the next clip's video and keeps playing", async () => {
    const { p, media, loads, frame } = setup();
    await p.seek(1400); // 100 ms before the end of c1's second part
    await p.play();
    for (let i = 0; i < 40; i++) await frame(16);
    expect(loads).toEqual(["A", "B"]);
    expect(media.paused).toBe(false);
    expect(p.frame!.clipId).toBe("c2");
    expect(p.frame!.timelineMs).toBeGreaterThan(1500);
  });

  it("stops at the end, and play from the end starts again from the top", async () => {
    const { p, media, frame } = setup();
    await p.seek(2200);
    await p.play();
    for (let i = 0; i < 60; i++) await frame(16);
    expect(media.paused).toBe(true);
    expect(p.playing).toBe(false);
    expect(p.timelineMs).toBe(2300);
    await p.play();
    expect(p.frame!.timelineMs).toBe(0);
    expect(media.currentTime).toBe(0);
    expect(media.paused).toBe(false);
  });

  it("treats a video file that ends early as the end of the part", async () => {
    const { p, media, frame } = setup();
    await p.seek(1400); // source 1900 of A, whose last part should run to 2000
    await p.play();
    media.currentTime = 1.95; media.ended = true; media.pause(); // the file ended 50 ms early
    await frame(0);
    await frame(0);
    expect(p.frame!.clipId).toBe("c2");
  });

  it("a newer seek wins over a slow load", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { p, media } = setup(SEGS, async (id) => { if (id === "B") await gate; });
    const slow = p.seek(1600); // needs B, which is slow
    const fast = p.seek(100); // A
    await fast;
    release();
    expect(await slow).toBeNull();
    expect(p.frame!.clipId).toBe("c1");
    expect(media.currentTime).toBeCloseTo(0.1);
  });

  it("holds even when the loader does not give up on a replaced load", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { p, media, loads } = setup(SEGS, async (id) => { if (id === "B") await gate; }, false);
    const slow = p.seek(1600); // B
    await p.seek(100); // A, answered first
    media.currentTime = 0.1;
    release();
    expect(await slow).toBeNull();
    expect(media.currentTime).toBeCloseTo(0.1); // the late B answer did not move the media
    await p.seek(120);
    expect(loads).toEqual(["B", "A"]); // and A is still known to be loaded, so it was not loaded again
  });

  it("of two quick seeks, only the last one counts", async () => {
    const { p, media } = setup();
    await p.seek(100); // A is loaded
    const a = p.seek(300);
    const b = p.seek(500);
    expect(await a).toBeNull();
    expect((await b)!.timelineMs).toBe(500);
    expect(media.currentTime).toBeCloseTo(0.5);
  });

  it("reports a failed load, and loads again next time", async () => {
    let fail = true;
    const { p, errors, loads } = setup(SEGS, async () => { if (fail) throw new Error("expired"); });
    expect(await p.seek(100)).toBeNull();
    expect(errors).toEqual(["load_failed"]);
    fail = false;
    expect(await p.seek(100)).not.toBeNull();
    expect(loads).toEqual(["A", "A"]);
  });

  it("reports blocked autoplay and stays paused", async () => {
    const { p, media, errors } = setup();
    media.rejectPlay = true;
    await p.play();
    expect(errors).toEqual(["play_blocked"]);
    expect(p.playing).toBe(false);
  });

  it("does nothing, safely, when there is nothing to play", async () => {
    const { p } = setup([]);
    await p.play();
    expect(await p.seek(5)).toBeNull();
    expect(p.tick()).toBeNull();
  });

  it("pause stops the clock and the timeline stays put", async () => {
    const { p, media, frame } = setup();
    await p.seek(100);
    await p.play();
    await frame(200);
    p.pause();
    const at = p.timelineMs;
    await frame(500);
    expect(media.paused).toBe(true);
    expect(p.timelineMs).toBe(at);
  });

  it("follows the transcript changing under it", async () => {
    let segs: Segment[] = [seg("c1", "A", 0, 1000, 0)];
    const media = new FakeMedia();
    const p = new PlayerController({ media, segments: () => segs, load: async () => { media.currentTime = 0; }, onError: () => {} });
    await p.seek(500);
    segs = [seg("c1", "A", 0, 1000, 0), seg("c2", "A", 1000, 1500, 1000)];
    expect(p.tick()!.timelineMs).toBe(500);
    expect(vi.isMockFunction(p.tick)).toBe(false);
  });
});

describe("PlayerController: gapless cuts with a parked element (Session 9)", () => {
  // A cut between 1000 and 1500 with the crossfade ends: the first piece reaches 7 ms into the cut, the second starts 8 ms early.
  const GAP = [
    { ...seg("c1", "A", 0, 1000, 0), tail: 7 },
    { ...seg("c1", "A", 1500, 2000, 1000), lead: 8 },
  ];

  class FakeStandby {
    prepared: Array<[string, number]> = [];
    swaps: Array<[number, number]> = [];
    discards = 0;
    failPrepare = false;
    /** When set, prepare does not finish until this is called. */
    hold: (() => void) | null = null;
    /** Extra ms before a swap lands: a slow browser. */
    lag = 0;
    private ready: [string, number] | null = null;
    constructor(private readonly media: CountingMedia) {}
    async prepare(assetId: string, srcMs: number) {
      if (this.failPrepare) throw new Error("no");
      this.prepared.push([assetId, srcMs]);
      if (this.hold !== undefined && this.holdOn) await new Promise<void>((r) => { this.hold = r; });
      this.ready = [assetId, srcMs];
    }
    holdOn = false;
    private pending: { left: number; resolve: () => void } | null = null;
    swap(delayMs: number, fadeMs: number) {
      this.swaps.push([delayMs, fadeMs]);
      return new Promise<void>((resolve) => { this.pending = { left: delayMs + this.lag, resolve }; });
    }
    /** Time passes on the clock: a swap lands when its delay is over, and the new element is then `-left` ms in. */
    pump(ms: number) {
      if (!this.pending) return;
      this.pending.left -= ms;
      if (this.pending.left > 0) return;
      this.media.currentTime = (this.ready![1] - this.pending.left) / 1000;
      this.media.sets++;
      this.pending.resolve();
      this.pending = null;
    }
    discard() { this.discards++; this.ready = null; }
  }
  class CountingMedia extends FakeMedia {
    sets = 0;
    standby: FakeStandby | null = null;
    override advance(ms: number) { if (!this.paused) { this.currentTime += ms / 1000; this.standby?.pump(ms); } }
  }

  function build(segs: Segment[] = GAP) {
    const raw = new CountingMedia();
    const standby = new FakeStandby(raw);
    raw.standby = standby;
    // What the controller itself writes to the media clock (a seek), as opposed to the standby swapping elements.
    const writes: number[] = [];
    const media = new Proxy(raw, { set(t, k, v) { if (k === "currentTime") writes.push(v as number); (t as unknown as Record<string | symbol, unknown>)[k] = v; return true; } });
    const loads: string[] = [];
    const p = new PlayerController({
      media, standby, segments: () => segs,
      load: async (id) => { loads.push(id); media.currentTime = 0; },
      onError: () => {},
    });
    const frame = async (ms = 16) => { raw.advance(ms); const f = p.tick(); await Promise.resolve(); await Promise.resolve(); return f; };
    return { media: raw, standby, loads, p, frame, writes };
  }

  it("readies the next piece early and swaps at the cut instead of seeking", async () => {
    const { p, media, standby, frame } = build();
    await p.seek(500);
    const seeks = media.sets;
    await p.play();
    const seen: number[] = [];
    for (let i = 0; i < 60; i++) seen.push((await frame(16))!.timelineMs);
    expect(standby.prepared).toEqual([["A", 1492]]); // 8 ms before the second piece
    expect(standby.swaps.length).toBe(1);
    const [delay, fade] = standby.swaps[0]!;
    expect(fade).toBe(15); // lead 8 + tail 7
    expect(delay).toBeGreaterThanOrEqual(0);
    expect(delay).toBeLessThan(40);
    // The only time the media was moved by hand was the swap itself, none by the controller's own seek.
    expect(media.sets - seeks).toBe(1);
    expect(p.frame!.segIndex).toBe(1);
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]!);
      expect(seen[i]! - seen[i - 1]!).toBeLessThanOrEqual(40);
    }
  });

  it("starts preparing no earlier than the look-ahead, and not at all for a piece that plays straight on", async () => {
    const { p, standby, frame } = build([{ ...seg("c1", "A", 0, 3000, 0), tail: 7 }, { ...seg("c1", "A", 3500, 4000, 3000), lead: 8 }]);
    await p.seek(0);
    await p.play();
    for (let i = 0; i < 40; i++) await frame(16); // 640 ms played, 2360 ms still to go: more than the look-ahead
    expect(standby.prepared).toEqual([]);
    const straight = build([seg("c1", "A", 0, 1000, 0), seg("c2", "A", 1000, 2000, 1000)]);
    await straight.p.seek(500);
    await straight.p.play();
    for (let i = 0; i < 60; i++) await straight.frame(16);
    expect(straight.standby.prepared).toEqual([]);
    expect(straight.standby.swaps).toEqual([]);
  });

  it("falls back to a plain seek when the next piece cannot be prepared", async () => {
    const { p, media, standby, frame } = build();
    standby.failPrepare = true;
    await p.seek(500);
    await p.play();
    for (let i = 0; i < 60; i++) await frame(16);
    expect(standby.swaps).toEqual([]);
    expect(media.currentTime).toBeGreaterThan(1.5); // it still got over the cut
    expect(p.frame!.segIndex).toBe(1);
  });

  it("does not swap before the next piece is ready: it seeks at the cut instead", async () => {
    const { p, media, standby, frame, writes } = build();
    standby.holdOn = true; // prepare never finishes
    await p.seek(500);
    await p.play();
    writes.length = 0;
    for (let i = 0; i < 60; i++) await frame(16);
    expect(standby.swaps).toEqual([]);
    expect(writes.length).toBeGreaterThan(0); // the controller's own seek got it over the cut
    expect(media.currentTime).toBeGreaterThan(1.5);
  });

  it("while a swap is on its way the old element running past its piece is not mistaken for a cut to seek over", async () => {
    const { p, standby, frame, writes } = build();
    standby.lag = 40; // the swap lands 40 ms late, after the old element passed the end of its piece
    await p.seek(500);
    await p.play();
    writes.length = 0;
    for (let i = 0; i < 100; i++) await frame(8);
    expect(standby.swaps.length).toBe(1);
    expect(writes).toEqual([]);
    expect(p.frame!.segIndex).toBe(1);
  });

  it("a seek or a pause drops what was prepared", async () => {
    const { p, standby, frame } = build();
    await p.seek(0);
    await p.play();
    for (let i = 0; i < 30; i++) await frame(16); // inside the look-ahead: prepared
    expect(standby.prepared.length).toBe(1);
    const before = standby.discards;
    p.pause();
    expect(standby.discards).toBeGreaterThan(before);
    await p.seek(100);
    expect(standby.discards).toBeGreaterThan(before + 1);
  });
});

describe("Loop beat (Session 19)", () => {
  it("goes back to the start of the loop at its end, also across a cut, and keeps playing", async () => {
    const { media, p, frame } = setup();
    await p.seek(900);
    p.setLoop({ start: 900, end: 1200 }); // spans the cut at 1000
    await p.play();
    for (let i = 0; i < 80; i++) await frame(16);
    expect(p.loop).not.toBeNull();
    expect(p.playing).toBe(true);
    expect(p.timelineMs).toBeGreaterThanOrEqual(900);
    expect(p.timelineMs).toBeLessThan(1216);
    expect(media.paused).toBe(false);
  });

  it("repeats a loop that ends at the end of the video instead of stopping", async () => {
    const { p, frame } = setup();
    await p.seek(2000);
    p.setLoop({ start: 2000, end: 2300 });
    await p.play();
    for (let i = 0; i < 60; i++) await frame(16);
    expect(p.playing).toBe(true);
    expect(p.timelineMs).toBeGreaterThanOrEqual(2000);
  });

  it("ends when the person moves outside it", async () => {
    const { p } = setup();
    p.setLoop({ start: 100, end: 600 });
    await p.seek(300);
    expect(p.loop).not.toBeNull();
    await p.seek(1800);
    expect(p.loop).toBeNull();
  });
});

describe("PlayerController after an edit", () => {
  /** The controller notices a change by getting a new list. */
  function editable(first: Segment[]) {
    let now = first;
    const media = new FakeMedia();
    const loads: string[] = [];
    const p = new PlayerController({ media, segments: () => now, load: async (id) => { loads.push(id); media.currentTime = 0; }, onError: () => {} });
    return { p, media, loads, set: (n: Segment[]) => { now = n; } };
  }
  const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

  it("follows the line being shown when it moves", async () => {
    const { p, media, loads, set } = editable(SEGS);
    await p.seek(200);
    set([seg("c2", "B", 0, 800, 0), seg("c1", "A", 0, 1000, 800)]);
    expect(p.tick()).toMatchObject({ clipId: "c1", timelineMs: 1000 });
    expect(loads).toEqual(["A"]);
    expect(media.currentTime).toBeCloseTo(0.2);
  });

  it("loads the video that is now at the playhead when the line being shown is gone", async () => {
    const { p, media, loads, set } = editable(SEGS);
    await p.seek(200);
    set([seg("c2", "B", 0, 800, 0)]);
    p.tick();
    await settle();
    expect(loads).toEqual(["A", "B"]);
    expect(media.currentTime).toBeCloseTo(0.2);
    expect(p.tick()).toMatchObject({ clipId: "c2", assetId: "B", timelineMs: 200 });
  });

  it("shows the same timeline time when the sound there is now a different part of the same video", async () => {
    const { p, media, loads, set } = editable(SEGS);
    await p.seek(200);
    set([seg("c1", "A", 1500, 2000, 0)]);
    p.tick();
    await settle();
    expect(loads).toEqual(["A"]);
    expect(media.currentTime).toBeCloseTo(1.7);
  });

  it("leaves the media alone when the edit did not touch what is showing", async () => {
    const { p, media, loads, set } = editable(SEGS);
    await p.seek(200);
    set([SEGS[0]!, SEGS[1]!]);
    p.tick();
    await settle();
    expect(loads).toEqual(["A"]);
    expect(media.currentTime).toBeCloseTo(0.2);
  });
});
