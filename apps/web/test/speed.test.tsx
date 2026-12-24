// @vitest-environment jsdom
// Session 22: the Speed section, and the preview playing a clip at its own speed. Invented words only.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClip, createTimeMap, emptyProject, setClipSpeed, type Project, type Segment, type Token } from "@reelwright/core";
import { SpeedPanel, clipSpeedEnds } from "../app/project/speed-panel";
import { PlayerController, type MediaLike } from "../lib/player";

afterEach(cleanup);

const project = (): Project => {
  const tokens: Token[] = [0, 1, 2, 3].map((i) => ({ id: `t${i}`, assetId: "A", kind: "word", start: i * 1000, end: (i + 1) * 1000, text: `w${i}` }));
  return createClip({ ...emptyProject(), tokens }, { id: "c", firstTokenId: "t0", lastTokenId: "t3" });
};

describe("SpeedPanel", () => {
  const show = (p: Project) => {
    const change = vi.fn();
    render(<SpeedPanel project={p} clip={p.sequence[0]!} label="w0 w1" lengthMs={createTimeMap(p).duration} disabled={false} change={change} />);
    return change;
  };

  it("one choice sets a steady speed; the second makes a ramp", () => {
    const change = show(project());
    fireEvent.change(screen.getByLabelText("Speed"), { target: { value: "150" } });
    expect(change).toHaveBeenLastCalledWith("c", 150, 150);
    fireEvent.change(screen.getByLabelText("Ramp to"), { target: { value: "200" } });
    expect(change).toHaveBeenLastCalledWith("c", 100, 200);
  });

  it("shows a ramp's two ends and the new length, and changing the start keeps the end", () => {
    const p = setClipSpeed(project(), "c", 50, 200).project;
    expect(clipSpeedEnds(p, p.sequence[0]!)).toEqual({ from: 50, to: 200 });
    const change = show(p);
    expect(screen.getByTestId("speed-length").textContent).toContain((createTimeMap(p).duration / 1000).toFixed(1));
    fireEvent.change(screen.getByLabelText("Speed"), { target: { value: "75" } });
    expect(change).toHaveBeenLastCalledWith("c", 75, 200);
  });
});

class FakeMedia implements MediaLike {
  currentTime = 0; paused = true; ended = false; playbackRate = 1;
  async play() { this.paused = false; }
  pause() { this.paused = true; }
}

describe("the preview plays a clip at its speed", () => {
  const player = (segs: readonly Segment[]) => {
    const media = new FakeMedia();
    const p = new PlayerController({ media, segments: () => segs, load: async () => { media.playbackRate = 1; /* as a browser does on load */ }, onError: () => {} });
    return { media, p };
  };

  it("seeks to the warped source time and sets the rate, times the preview button", async () => {
    const segs = createTimeMap(setClipSpeed(project(), "c", 200).project).segments;
    const { media, p } = player(segs);
    await p.seek(500);
    expect(media.currentTime).toBeCloseTo(1);
    expect(media.playbackRate).toBe(2);
    p.setRate(0.5);
    expect(media.playbackRate).toBe(1);
  });

  it("follows a ramp while playing, and reports the timeline time of what is heard", async () => {
    const q = setClipSpeed(project(), "c", 50, 200).project;
    const tm = createTimeMap(q);
    const { media, p } = player(tm.segments);
    await p.seek(0);
    await p.play();
    expect(media.playbackRate).toBe(0.5);
    media.currentTime = 4 - 0.01;
    const f = p.tick()!;
    expect(media.playbackRate).toBeCloseTo(2, 5);
    expect(f.timelineMs).toBe(tm.toTimeline("c", 3990));
  });
});
