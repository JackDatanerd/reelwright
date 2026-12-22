import { describe, expect, it } from "vitest";
import { LANE_MAX_BLOCKS, MUSIC_DRIFT_MS, MUSIC_TEXT, contentTypeFor, elementVolume, explainMusic, laneGeometry, needsResync } from "../lib/music";

describe("contentTypeFor", () => {
  it("trusts the browser, else goes by the extension, else says video (the old behaviour)", () => {
    expect(contentTypeFor({ name: "a.mp3", type: "audio/mpeg" })).toBe("audio/mpeg");
    expect(contentTypeFor({ name: "a.M4A", type: "" })).toBe("audio/mp4");
    expect(contentTypeFor({ name: "a.ogg", type: "" })).toBe("audio/ogg");
    expect(contentTypeFor({ name: "a.wav", type: "" })).toBe("audio/wav");
    expect(contentTypeFor({ name: "a.mp3", type: "" })).toBe("audio/mpeg");
    expect(contentTypeFor({ name: "clip", type: "" })).toBe("video/mp4");
    expect(contentTypeFor({ name: "clip.mov", type: "video/quicktime" })).toBe("video/quicktime");
  });
});

describe("preview helpers", () => {
  it("moves the audio back into step only when it has drifted past the tolerance", () => {
    expect(needsResync(1000, 1000)).toBe(false);
    expect(needsResync(1000 + MUSIC_DRIFT_MS, 1000)).toBe(false);
    expect(needsResync(1000 + MUSIC_DRIFT_MS + 1, 1000)).toBe(true);
    expect(needsResync(1000 - MUSIC_DRIFT_MS - 1, 1000)).toBe(true);
  });
  it("turns a gain into a volume the element accepts", () => {
    expect(elementVolume(0.25)).toBe(0.25);
    expect(elementVolume(1.7)).toBe(1);
    expect(elementVolume(-0.1)).toBe(0);
    expect(elementVolume(Number.NaN)).toBe(0);
    expect(elementVolume(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe("laneGeometry", () => {
  const blocks = [{ start: 1000, end: 2000 }, { start: 5000, end: 5100 }];
  it("fills the lane for a long track, stops early for a short one, and fills it while the length is unknown", () => {
    expect(laneGeometry(10_000, 60_000, blocks).widthPct).toBe(100);
    expect(laneGeometry(10_000, 4000, blocks).widthPct).toBe(40);
    expect(laneGeometry(10_000, null, blocks).widthPct).toBe(100);
    expect(laneGeometry(0, 4000, []).widthPct).toBe(100);
  });
  it("places each duck block by its share of the video, with a visible minimum", () => {
    const g = laneGeometry(10_000, 60_000, blocks);
    expect(g.ducks[0]).toEqual({ leftPct: 10, widthPct: 10 });
    expect(g.ducks[1]!.leftPct).toBe(50);
    expect(g.ducks[1]!.widthPct).toBe(1);
    expect(laneGeometry(1_000_000, 60_000, [{ start: 0, end: 10 }]).ducks[0]!.widthPct).toBe(0.2);
  });
  it("draws no blocks at all when there are too many to be useful", () => {
    const many = Array.from({ length: LANE_MAX_BLOCKS + 1 }, (_, i) => ({ start: i * 1000, end: i * 1000 + 100 }));
    expect(laneGeometry(10_000_000, 60_000, many).ducks).toEqual([]);
  });
});

describe("explainMusic", () => {
  it("words the codes that mean something different for music, and leaves the rest to the clip wording", () => {
    const other = (c: string) => `other:${c}`;
    expect(explainMusic("unsupported_extension", other)).toBe(MUSIC_TEXT.unsupported);
    expect(explainMusic("unsupported_content_type", other)).toBe(MUSIC_TEXT.unsupported);
    expect(explainMusic("too_large", other)).toBe(MUSIC_TEXT.tooBig);
    expect(explainMusic("too_long", other)).toBe(MUSIC_TEXT.tooLong);
    expect(explainMusic("not_audio", other)).toBe(MUSIC_TEXT.notAudio);
    expect(explainMusic("no_audio_stream", other)).toBe(MUSIC_TEXT.noAudio);
    expect(explainMusic("storage_quota", other)).toBe("other:storage_quota");
  });
});
