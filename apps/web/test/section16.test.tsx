// @vitest-environment jsdom
// Web playback audit (Section 16): one test per fault found.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Segment } from "@reelwright/core";
import { resolveTemplate } from "@reelwright/templates";
import { audioContext, routeThroughGain, setLevel, unlockOnGesture } from "../lib/audio";
import { BrollPreview, type BrollMedia } from "../lib/broll";
import { PlayerController, type Standby } from "../lib/player";
import { useMusicPreview } from "../lib/use-music";
import { usePlayer } from "../lib/use-player";
import { useSfxPreview } from "../lib/use-sfx";

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const wait = (ms = 60) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

/** A media element that follows the HTML rules for ended, paused and play(). */
type State = { t: number; paused: boolean; duration: number; ready: number; restarts: number; loads: number; plays: number; waiting: Array<(e: Error) => void>; volume: number };
const states = new WeakMap<HTMLMediaElement, State>();
const state = (e: HTMLMediaElement): State => states.get(e) ?? (states.set(e, { t: 0, paused: true, duration: 5, ready: 4, restarts: 0, loads: 0, plays: 0, waiting: [], volume: 1 }), states.get(e)!);
let locked = false;

beforeEach(() => {
  locked = false;
  const P = HTMLMediaElement.prototype;
  Object.defineProperty(P, "currentTime", { configurable: true, get() { return state(this).t; }, set(x: number) { const m = state(this); m.t = Math.min(x, m.duration); queueMicrotask(() => this.dispatchEvent(new Event("seeked"))); } });
  Object.defineProperty(P, "paused", { configurable: true, get() { return state(this).paused; } });
  Object.defineProperty(P, "ended", { configurable: true, get() { return state(this).t >= state(this).duration; } });
  Object.defineProperty(P, "duration", { configurable: true, get() { return state(this).duration; } });
  Object.defineProperty(P, "readyState", { configurable: true, get() { return state(this).ready; } });
  Object.defineProperty(P, "volume", { configurable: true, get() { return locked ? 1 : state(this).volume; }, set(v: number) { if (!locked) state(this).volume = v; } });
  P.play = function () {
    const m = state(this);
    if (!this.getAttribute("src")) return new Promise<void>((_, no) => m.waiting.push(no));
    if (m.t >= m.duration) { m.t = 0; m.restarts++; }
    m.paused = false;
    m.plays++;
    return Promise.resolve();
  };
  P.pause = function () { state(this).paused = true; };
  P.load = function () {
    const m = state(this);
    m.paused = true; m.t = 0; m.loads++;
    m.waiting.splice(0).forEach((no) => no(Object.assign(new Error("load"), { name: "AbortError" })));
    if (this.getAttribute("src")) queueMicrotask(() => this.dispatchEvent(new Event("loadedmetadata")));
  };
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const seg = (clipId: string, assetId: string, srcStart: number, srcEnd: number, tlStart: number): Segment => ({ clipId, assetId, srcStart, srcEnd, tlStart, tlEnd: tlStart + srcEnd - srcStart, lead: 8, tail: 7 });
const AB = [seg("c1", "A", 0, 3000, 0), seg("c2", "B", 0, 3000, 3000)];

/** A controller with two elements, the way the hook wires it. */
function rig(first: Segment[] = AB) {
  const els = [{ asset: "", t: 0, paused: true }, { asset: "", t: 0, paused: true }];
  let cur = 0;
  const now = { segs: first };
  const errors: string[] = [];
  const prepared: string[] = [];
  let land: () => void = () => {};
  let calledOff = false;
  const standby: Standby = {
    prepare: async (a, ms) => { prepared.push(`${a}@${ms}`); els[1 - cur]!.asset = a; els[1 - cur]!.t = ms / 1000; },
    swap: () => new Promise<void>((done, fail) => { calledOff = false; land = () => { if (calledOff) return fail(new Error("superseded")); const next = 1 - cur; els[next]!.paused = false; els[cur]!.paused = true; cur = next; done(); }; }),
    discard: () => { calledOff = true; },
  };
  const media = {
    get currentTime() { return els[cur]!.t; }, set currentTime(x: number) { els[cur]!.t = x; },
    get paused() { return els[cur]!.paused; }, ended: false, playbackRate: 1,
    play: async () => { els[cur]!.paused = false; }, pause: () => { els[cur]!.paused = true; },
  };
  const p = new PlayerController({ media, standby, segments: () => now.segs, load: async (a) => { Object.assign(els[cur]!, { asset: a, t: 0, paused: true }); }, onError: (c) => errors.push(c) });
  const step = async (ms?: number) => { if (ms !== undefined) els[cur]!.t = ms / 1000; p.tick(); await tick(); };
  return { p, now, errors, prepared, step, land: async () => { land(); await tick(); }, on: () => els[cur]!.asset, audible: () => els.filter((e) => !e.paused).length, media };
}

/** Playing, with the next piece parked and a swap to it on the way. */
async function midSwap(r = rig()) {
  await r.p.seek(2500);
  await r.p.play();
  await r.step();
  await r.step(2970);
  return r;
}

describe("player", () => {
  it("a pause during a hand-over stops everything", async () => {
    const r = await midSwap();
    r.p.pause();
    await r.land();
    await r.step();
    expect(r.audible()).toBe(0);
    expect(r.p.playing).toBe(false);
  });

  it("a seek during a hand-over stays on the video seeked to", async () => {
    const r = await midSwap();
    await r.p.seek(500);
    await r.land();
    await r.step();
    expect(r.on()).toBe("A");
    expect(r.p.timelineMs).toBe(500);
  });

  it("does not hand over to a piece outside the loop", async () => {
    const r = rig();
    r.p.setLoop({ start: 1000, end: 3000 });
    await r.p.seek(2500);
    await r.p.play();
    await r.step();
    await r.step(2970);
    expect(r.prepared).toEqual([]);
    await r.step(3000);
    expect(r.on()).toBe("A");
    expect(r.p.timelineMs).toBe(1000);
  });

  it("readies the next piece again when an edit moved it", async () => {
    const r = rig();
    await r.p.seek(2200);
    await r.p.play();
    await r.step();
    r.now.segs = [AB[0]!, seg("c2", "B", 1500, 3000, 3000)];
    await r.step();
    await r.step();
    expect(r.prepared.at(-1)).toBe("B@1492");
  });

  it("stops the video when every line is cut", async () => {
    const r = rig();
    await r.p.seek(1000);
    await r.p.play();
    r.now.segs = [];
    await r.step();
    expect(r.audible()).toBe(0);
    expect(r.p.playing).toBe(false);
    expect(r.p.timelineMs).toBe(0);
  });

  it("stays at the same time when an edit lands while a video is loading", async () => {
    const r = rig();
    const going = r.p.seek(4000);
    r.now.segs = [seg("c2", "B", 0, 3000, 0), seg("c1", "A", 0, 3000, 3000)];
    await going;
    expect(r.on()).toBe("A");
    expect(r.p.frame?.clipId).toBe("c1");
  });

  it("is still playing while the next video loads", async () => {
    let finish: () => void = () => {};
    let paused = true;
    const media = { currentTime: 0, get paused() { return paused; }, ended: false, playbackRate: 1, play: async () => { paused = false; }, pause: () => { paused = true; } };
    const p = new PlayerController({ media, segments: () => AB, load: (a) => new Promise<void>((r) => { paused = true; if (a === "A") r(); else finish = r; }), onError: () => {} });
    await p.seek(0);
    await p.play();
    const going = p.seek(4000);
    expect(p.playing).toBe(true);
    expect(p.loading).toBe(true);
    await p.toggle(); // the button says Pause, so it pauses
    finish();
    await going;
    expect(p.playing).toBe(false);
  });

  it("does not call an interrupted play() a refusal", async () => {
    let fail: (e: Error) => void = () => {};
    let n = 0;
    const errors: string[] = [];
    const media = { currentTime: 0, paused: true, ended: false, playbackRate: 1, play: () => (++n === 1 ? new Promise<void>((_, no) => { fail = no; }) : Promise.resolve().then(() => { media.paused = false; })), pause: () => {} };
    const p = new PlayerController({ media, segments: () => AB, load: async () => {}, onError: (c) => errors.push(c) });
    void p.play();
    await tick(); await tick();
    const second = p.seek(4000);
    fail(Object.assign(new Error("interrupted"), { name: "AbortError" }));
    await second;
    expect(errors).toEqual([]);
    expect(p.playing).toBe(true);
  });
});

describe("music", () => {
  const MUSIC = { assetId: "M", gainDb: -12, duck: { on: false, amountDb: 0 } };
  function setup(at: number, delay = 0) {
    const clock = { t: at };
    const out: { el?: HTMLAudioElement; problem?: boolean; asked: number } = { asked: 0 };
    function H({ playing, id = "M" }: { playing: boolean; id?: string }) {
      const r = useMusicPreview({ music: { ...MUSIC, assetId: id }, blocks: [], durationMs: 20000, playing, at: () => clock.t, rate: 1, fetchUrl: async (a) => { out.asked++; await new Promise((z) => setTimeout(z, delay)); return `https://x/${a}.m4a`; } });
      out.problem = r.problem;
      return <audio ref={(e) => { if (e) { out.el = e; (r.audio as { current: HTMLAudioElement }).current = e; } }} />;
    }
    return { H, out, clock };
  }

  it("comes back after the track ended, when the player goes back", async () => {
    const { H, out, clock } = setup(0);
    const v = render(<H playing={false} />); await wait();
    v.rerender(<H playing />); await wait();
    Object.assign(state(out.el!), { t: 5, paused: true });
    clock.t = 6000; await wait();
    clock.t = 1000; await wait();
    expect(out.el!.paused).toBe(false);
    expect(state(out.el!).restarts).toBe(0);
  });

  it("stays quiet past the end of a short track", async () => {
    const { H, out } = setup(12000);
    const v = render(<H playing={false} />); await wait();
    v.rerender(<H playing />); await wait();
    expect(state(out.el!).plays).toBe(0);
  });

  it("plays the new track when the track is changed while playing", async () => {
    const { H, out } = setup(1000, 10);
    const v = render(<H playing={false} />); await wait();
    v.rerender(<H playing />); await wait();
    v.rerender(<H playing id="N" />); await wait(120);
    expect(out.el!.getAttribute("src")).toContain("/N.m4a");
    expect(out.el!.paused).toBe(false);
  });

  it("waits for the link when play is pressed first", async () => {
    const { H, out } = setup(0, 80);
    const v = render(<H playing={false} />);
    v.rerender(<H playing />); await wait(200);
    expect(out.problem).toBe(false);
    expect(out.el!.paused).toBe(false);
  });

  it("asks once for a fresh link when the element errors", async () => {
    const { H, out } = setup(0);
    render(<H playing={false} />); await wait();
    await act(async () => { out.el!.dispatchEvent(new Event("error")); }); await wait();
    expect(out.asked).toBe(2);
    await act(async () => { out.el!.dispatchEvent(new Event("error")); }); await wait();
    expect(out.asked).toBe(2);
    expect(out.problem).toBe(true);
  });
});

it("asks again for a sound effect that failed to download", async () => {
  let fetches = 0;
  vi.stubGlobal("AudioContext", class { currentTime = 0; destination = {}; state = "running"; resume = async () => {}; decodeAudioData = async () => ({ duration: 1 }); });
  vi.stubGlobal("fetch", async () => { fetches++; throw new Error("offline"); });
  const cues = [{ id: "1", key: "upload:Z", atMs: 500, hitMs: 0, gainDb: 0 }];
  function H({ playing }: { playing: boolean }) { useSfxPreview({ cues, playing, at: () => 0, rate: 1, fetchUrl: async () => "u" }); return null; }
  const v = render(<H playing={false} />); await wait();
  v.rerender(<H playing />); await wait();
  expect(fetches).toBe(2);
});

describe("the video elements", () => {
  const ONE = [seg("c1", "A", 0, 4000, 0)];
  async function mount() {
    const out = { asked: 0 } as { api: ReturnType<typeof usePlayer>; asked: number };
    function H() {
      out.api = usePlayer({ segments: ONE, captions: [], fetchUrl: async () => `https://x/A-${++out.asked}.mp4`, activeOf: () => null, template: resolveTemplate({}), renderEpoch: 0, reframeOf: () => null });
      return <><video ref={out.api.video} /><video ref={out.api.video2} /></>;
    }
    const v = render(<H />); await wait();
    await act(async () => { await out.api.seek(0); await out.api.play(); });
    const [first, second] = [...v.container.querySelectorAll("video")] as [HTMLVideoElement, HTMLVideoElement];
    return { out, first, second };
  }

  it("keeps following the video when the parked element errors", async () => {
    const { out, first, second } = await mount();
    await act(async () => { second.dispatchEvent(new Event("error")); });
    state(first).t = 3; await wait(150);
    expect(out.api.timelineMs).toBeGreaterThanOrEqual(3000);
    expect(out.api.problem).toBeNull();
  });

  it("reloads with a fresh link when the video on screen errors, once", async () => {
    const { out, first } = await mount();
    state(first).t = 2; await wait(150);
    await act(async () => { first.dispatchEvent(new Event("error")); }); await wait(150);
    expect(out.asked).toBe(2);
    expect(state(first).t).toBeCloseTo(2, 1);
    expect(first.paused).toBe(false);
    await act(async () => { first.dispatchEvent(new Event("error")); }); await wait(150);
    expect(out.api.problem).toBe("load_failed");
    expect(out.api.playing).toBe(false);
  });

  it("says it is waiting when the video runs out of data", async () => {
    const { out, first } = await mount();
    state(first).ready = 2; await wait(400);
    expect(out.api.buffering).toBe(true);
    expect(out.api.playing).toBe(true);
    state(first).ready = 4; await wait();
    expect(out.api.buffering).toBe(false);
  });

  it("calls off the real swap on a seek, so the parked video never starts", async () => {
    const two = [seg("c1", "A", 0, 3000, 0), seg("c2", "B", 0, 3000, 3000)];
    let api!: ReturnType<typeof usePlayer>;
    function H() {
      api = usePlayer({ segments: two, captions: [], fetchUrl: async (id) => `https://x/${id}.mp4`, activeOf: () => null, template: resolveTemplate({}), renderEpoch: 0, reframeOf: () => null });
      return <><video ref={api.video} /><video ref={api.video2} /></>;
    }
    const v = render(<H />); await wait();
    await act(async () => { await api.seek(2500); await api.play(); });
    const [first, second] = [...v.container.querySelectorAll("video")] as [HTMLVideoElement, HTMLVideoElement];
    await wait(100); // the next piece is parked
    let swapping!: () => void;
    const started = new Promise<void>((r) => { swapping = r; });
    const play = HTMLMediaElement.prototype.play;
    vi.spyOn(second, "play").mockImplementation(function (this: HTMLMediaElement) { const done = play.call(this); swapping(); return done; });
    state(first).t = 2.97;
    await act(async () => { await started; await api.seek(500); });
    await wait(150);
    expect(second.paused).toBe(true);
    expect(second.style.visibility).toBe("hidden");
    expect(first.paused).toBe(false);
    expect(api.timelineMs).toBe(500);
  });

  it("pauses when the page is hidden", async () => {
    const { out, first } = await mount();
    const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(first.paused).toBe(true);
    expect(out.api.playing).toBe(false);
    spy.mockRestore();
  });
});

describe("B-roll", () => {
  const element = () => {
    const e = { src: "", currentTime: 0, paused: true, seeking: false, readyState: 0, duration: NaN, muted: false, playbackRate: 1, error: null as unknown, play() {}, pause() {}, load() { e.error = null; }, style: { visibility: "", objectFit: "" } };
    return e satisfies BrollMedia;
  };
  const spans = [{ assetId: "V", start: 0, end: 60_000, srcStart: 0 }];

  it("does not ask for a failed link every frame", async () => {
    let asked = 0, errors = 0;
    const clock = { t: 0 };
    const b = new BrollPreview(async () => { asked++; throw new Error("429"); }, () => errors++, () => {}, () => clock.t);
    const els = [element(), element()];
    for (let i = 0; i < 100; i++) { b.update(els, spans, 100 + i, true, 1); await tick(); }
    expect([asked, errors]).toEqual([1, 1]);
    clock.t = 6000;
    b.update(els, spans, 300, true, 1); await tick();
    expect(asked).toBe(2);
  });

  it("gets a fresh link when the element errors", async () => {
    let asked = 0;
    const forgotten: string[] = [];
    const b = new BrollPreview(async () => `u${++asked}`, () => {}, (id) => forgotten.push(id));
    const a = element();
    const els = [a, element()];
    b.update(els, spans, 100, true, 1); await tick();
    a.error = { code: 2 };
    b.update(els, spans, 200, true, 1); await tick();
    expect(forgotten).toEqual(["V"]);
    expect(a.src).toBe("u2");
  });
});

describe("iPhone sound", () => {
  class Context {
    static made: Context[] = [];
    state = "suspended";
    destination = {};
    gain = { gain: { value: 1 }, connect() {} };
    resume = vi.fn(async () => { this.state = "running"; });
    createGain = () => this.gain;
    createMediaElementSource = () => ({ connect() {} });
    constructor() { Context.made.push(this); }
  }

  it("sets the level through Web Audio where volume is locked", () => {
    locked = true;
    vi.stubGlobal("AudioContext", Context);
    const el = document.createElement("audio");
    routeThroughGain(el);
    setLevel(el, 0.25);
    expect(el.crossOrigin).toBe("anonymous");
    expect((audioContext() as unknown as Context).gain.gain.value).toBe(0.25);
  });

  it("leaves a normal browser alone", () => {
    vi.stubGlobal("AudioContext", Context);
    const el = document.createElement("audio");
    routeThroughGain(el);
    setLevel(el, 0.25);
    expect(el.crossOrigin).toBeNull();
    expect(el.volume).toBe(0.25);
  });

  it("readies parked elements and the sound on the first tap", () => {
    locked = true;
    vi.stubGlobal("AudioContext", Context);
    const el = document.createElement("video");
    const forget = unlockOnGesture(el);
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(state(el).loads).toBe(1);
    expect((audioContext() as unknown as Context).resume).toHaveBeenCalled();
    forget();
  });
});
