import { describe, expect, it } from "vitest";
import {
  PUBLISH_LIMITS, addTranscript, coverAt, coverTime, createTimeMap, emptyProject, parseDocument, parseHashtags, platformText, postText,
  removeTokens, renderKey, serializeDocument, setPublish, splitClip, type Project, type Token,
} from "../src";

const words: Token[] = ["one", "two", "three", "four"].map((text, i) => ({ id: `A-w${i}`, assetId: "A", kind: "word", start: i * 1000, end: i * 1000 + 800, text }));
const base = (): Project => addTranscript(emptyProject(), "A", words).project;
const load = (p: Project) => {
  const r = parseDocument(JSON.parse(JSON.stringify(serializeDocument(p))));
  if (!r.ok) throw new Error(r.reason);
  return r.project;
};

describe("hashtags and post text", () => {
  it("cleans, deduplicates by case and keeps other scripts", () => {
    expect(parseHashtags("#Food, street_food  #food #Chakula-bora! ## ñam")).toEqual(["Food", "street_food", "Chakulabora", "ñam"]);
  });
  it("stops at the limit", () => {
    expect(parseHashtags(Array.from({ length: 50 }, (_, i) => `t${i}`).join(" "))).toHaveLength(PUBLISH_LIMITS.hashtags);
  });
  it("puts the hashtags on their own line", () => {
    expect(postText({ caption: " Hello ", hashtags: ["a", "b"] })).toBe("Hello\n\n#a #b");
    expect(postText({ caption: "", hashtags: ["a"] })).toBe("#a");
    expect(postText({ caption: "Hi", hashtags: [] })).toBe("Hi");
  });
});

describe("setPublish", () => {
  it("is one version step, survives a reload, and does nothing when nothing changes", () => {
    const p = base();
    const next = setPublish(p, { title: "T", hashtags: ["x"], coverTitle: true });
    expect(next.version).toBe(p.version + 1);
    expect(load(next).publish).toEqual({ title: "T", caption: "", hashtags: ["x"], coverTitle: true });
    expect(setPublish(next, { title: "T" })).toBe(next);
    expect(setPublish(p, {})).toBe(p);
  });
  it("cuts to the limits and removes an emptied field", () => {
    const long = setPublish(base(), { caption: "a".repeat(5000), title: "b".repeat(500) });
    expect(long.publish!.caption).toHaveLength(PUBLISH_LIMITS.postChars);
    expect(long.publish!.title).toHaveLength(PUBLISH_LIMITS.titleChars);
    expect("publish" in setPublish(long, { caption: "", title: "" })).toBe(false);
  });
  it("is refused by the parser when damaged, and unknown keys are dropped", () => {
    const doc = serializeDocument(setPublish(base(), { title: "T" })) as unknown as { project: Record<string, any> };
    for (const bad of [{ title: 1 }, { caption: "a".repeat(2201) }, { hashtags: "x" }, { cover: { clipId: "c" } }, { coverTitle: "yes" }]) {
      expect(parseDocument({ ...doc, project: { ...doc.project, publish: { title: "", caption: "", hashtags: [], ...bad } } }).ok, JSON.stringify(bad)).toBe(false);
    }
    const ok = parseDocument({ ...doc, project: { ...doc.project, publish: { title: "", caption: "", hashtags: [], token: "secret" } } });
    expect(ok.ok && ok.project.publish).toEqual({ title: "", caption: "", hashtags: [] });
  });
});

describe("cover", () => {
  it("stays on the same source moment when an earlier word is cut, and is lost when its own word is cut", () => {
    const p = base();
    const cover = coverAt(createTimeMap(p), 2400)!;
    expect(cover.srcMs).toBe(2400);
    const cut = removeTokens(p, p.sequence[0]!.id, ["A-w0"]);
    expect(coverTime(createTimeMap(cut), cover)).toBeLessThan(2400);
    expect(coverAt(createTimeMap(cut), coverTime(createTimeMap(cut), cover)!)).toEqual(cover);
    expect(coverTime(createTimeMap(removeTokens(p, p.sequence[0]!.id, ["A-w2"])), cover)).toBeNull();
  });
  it("follows its moment into the second half of a split line", () => {
    const p = base();
    const cover = coverAt(createTimeMap(p), 2400)!;
    const split = splitClip(p, p.sequence[0]!.id, "A-w2", "second");
    expect(split.changed).toBe(true);
    if (split.changed) expect(coverTime(createTimeMap(split.project), cover)).toBe(2400);
  });
  it("takes the last frame for a time at the very end", () => {
    const tm = createTimeMap(base());
    expect(coverTime(tm, coverAt(tm, tm.duration)!)).toBeLessThan(tm.duration);
  });
});

describe("renderKey", () => {
  it("ignores the version and the post details, and notices anything else", () => {
    const p = base();
    const key = renderKey(p);
    expect(key).not.toBe("");
    expect(renderKey(setPublish(p, { caption: "new", coverTitle: true }))).toBe(key);
    expect(renderKey({ ...p, version: p.version + 7 })).toBe(key);
    expect(renderKey(load(p))).toBe(key);
    expect(renderKey(removeTokens(p, p.sequence[0]!.id, ["A-w1"]))).not.toBe(key);
    expect(renderKey({ ...p, captionStyle: { templateId: "subtitle" } })).toBe(key); // the default, said out loud
    expect(renderKey({ ...p, captionStyle: { templateId: "first-pop" } })).not.toBe(key);
  });
});

describe("the text for each app", () => {
  const six = ["a", "b", "c", "d", "e", "f"];
  it("takes five hashtags for TikTok and Reels, all for Shorts, and leaves the saved ones alone", () => {
    const p = { caption: "Hi", hashtags: six };
    for (const app of ["tiktok", "reels"] as const) {
      expect(platformText(app, p)).toEqual({ body: "Hi\n\n#a #b #c #d #e", leftOut: ["f"], tags: 5 });
    }
    expect(platformText("shorts", p).leftOut).toEqual([]);
    expect(p.hashtags).toEqual(six);
  });
  it("counts hashtags typed in the caption and does not write one twice", () => {
    const t = platformText("reels", { caption: "#A and #z", hashtags: ["a", "b", "c", "d", "e"] });
    expect(t).toEqual({ body: "#A and #z\n\n#b #c #d", leftOut: ["e"], tags: 5 });
    expect(platformText("reels", { caption: "item#1", hashtags: ["a"] }).tags).toBe(1); // not a hashtag
  });
});
