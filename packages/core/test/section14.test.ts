import { describe, expect, it } from "vitest";
import { endCardSpec, isBrandLogo, preflight } from "../src";

// Section 14 audit: what the caption and end-card drawing is given.

const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) { c ^= x; for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return (c ^ 0xffffffff) >>> 0; };
const chunk = (type: string, data: number[]) => { const body = Buffer.from([...type].map((c) => c.charCodeAt(0)).concat(data)); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out; };
const head = chunk("IHDR", [0, 0, 0, 8, 0, 0, 0, 8, 8, 6, 0, 0, 0]);
const data = chunk("IDAT", [120, 156, 3, 0, 0, 0, 0, 1]);
const end = chunk("IEND", []);
const url = (...parts: Buffer[]) => `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...parts]).toString("base64")}`;

describe("a logo that could not be drawn is refused when it is chosen, not at every export", () => {
  it("accepts whole files only", () => {
    expect(isBrandLogo(url(head, data, end))).toBe(true);
    const damaged = Buffer.from(data);
    damaged[9]! ^= 1;
    for (const bad of [url(head), url(head, data), url(head, end), url(head, damaged, end), url(head, data.subarray(0, data.length - 3))]) expect(isBrandLogo(bad)).toBe(false);
  });
});

describe("end card lines keep their places", () => {
  it("an empty headline stays empty; empty lines at the end go", () => {
    expect(endCardSpec({ endCard: { lines: ["  ", "@me"], ms: 2000 } })!.lines).toEqual(["", "@me"]);
    expect(endCardSpec({ endCard: { lines: ["Me", ""], ms: 2000 } })!.lines).toEqual(["Me"]);
    expect(endCardSpec({ endCard: { lines: ["", ""], ms: 2000 } })!.lines).toEqual([]);
  });
});

describe("pre-flight says when a word has to be split", () => {
  const base = { fillersLeft: 0, pausesLeft: 0, durationMs: 1000, platforms: [] };
  it("only when it happens", () => {
    expect(preflight({ ...base, captionsCut: true }).find((c) => c.id === "long-word")?.status).toBe("fail");
    expect(preflight(base).some((c) => c.id === "long-word")).toBe(false);
  });
});
