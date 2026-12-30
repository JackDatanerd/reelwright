import { describe, expect, it } from "vitest";
import { audioTracks, claimedMediaMs, foldDown, handleFacesGate, keys, proxyArgs, type BucketLike } from "../src";

describe("choosing and folding sound", () => {
  it("leaves mono and stereo alone, mixes known layouts, and mixes the rest by hand", () => {
    expect(foldDown({ channels: 2, layout: "stereo" })).toBeNull();
    expect(foldDown({ channels: 6, layout: "5.1" })).toBe("aformat=channel_layouts=stereo");
    expect(foldDown({ channels: 3, layout: null })).toBe("pan=stereo|c0<c0+c2|c1<c1");
    expect(foldDown({ channels: 10, layout: "5.1.4" })).toContain("pan=stereo|c0<c0+c2+c4+c6+c8|");
  });

  it("numbers audio tracks among themselves and maps the one asked for", () => {
    const probed = { streams: [{ codec_type: "video" }, { codec_type: "audio", codec_name: "aac", channels: 2 }, { codec_type: "audio", codec_name: "aac", channels: 1 }] };
    expect(audioTracks(probed).map((t) => [t.index, t.channels])).toEqual([[0, 2], [1, 1]]);
    expect(proxyArgs("i", "o", { audioIndex: 1 })).toContain("0:a:1?");
  });

  it("takes the claimed length from picture and sound, not from anything else in the file", () => {
    const json = { format: { start_time: "10" }, streams: [{ codec_type: "video", tags: { DURATION: "00:00:30.000000000" } }, { codec_type: "subtitle", tags: { DURATION: "00:05:00.000000000" } }] };
    expect(claimedMediaMs(json, 1)).toBe(20_000);
    expect(claimedMediaMs({ streams: [] }, 1234)).toBe(1234);
  });

  it("lets a face job write its progress", async () => {
    const written: string[] = [];
    const bucket = { async put(k: string) { written.push(k); } } as unknown as BucketLike;
    const prefix = "u/a/b/c/";
    const res = await handleFacesGate(new Request(`http://storage.internal/o/${keys.mediaProgress(prefix)}`, { method: "PUT", body: "{}" }), bucket, prefix, keys.proxy(prefix));
    expect(res.status).toBe(200);
    expect(written).toEqual([keys.mediaProgress(prefix)]);
  });
});
