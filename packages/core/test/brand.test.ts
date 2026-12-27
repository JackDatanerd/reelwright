import { describe, expect, it } from "vitest";
import { BRAND_LIMITS, addTranscript, brandedStyle, buildExportPlan, emptyProject, endCardSpec, isBrandLogo, parseBrand, parseDocument, parseExportPlan, readableOn, renderKey, serializeDocument, setBrand, type Project } from "../src";

/** A PNG data URL with this size in its header (only the header is read). */
/** A whole PNG (chunks with their CRCs), so the logo check sees a file the exporter could really open. */
const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) { c ^= x; for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return (c ^ 0xffffffff) >>> 0; };
const chunk = (type: string, data: number[]) => { const body = Buffer.from([...type].map((c) => c.charCodeAt(0)).concat(data)); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out; };
const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const png = (w: number, h: number) => `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", [...u32(w), ...u32(h), 8, 6, 0, 0, 0]), chunk("IDAT", [120, 156, 3, 0, 0, 0, 0, 1]), chunk("IEND", [])]).toString("base64")}`;
const words = [["one", 200, 600], ["two", 600, 1000]] as const;
const base = (): Project => addTranscript(emptyProject(), "A", words.map(([text, start, end], i) => ({ id: `A-w${i}`, assetId: "A", kind: "word" as const, text, start, end }))).project;
const full = { colors: { text: "#FFFFFF", accent: "#ff0000", outline: "#000000", panel: "#102030" }, font: "anton", logo: png(200, 100), endCard: { lines: ["Saltern", "@saltern"], ms: 2000 } };

describe("brand", () => {
  it("is saved, read back and part of the render fingerprint; taking it all away removes it", () => {
    const p = base();
    const q = setBrand(p, full);
    expect(q.version).toBe(p.version + 1);
    expect(q.brand!.colors!.text).toBe("#ffffff");
    const r = parseDocument(JSON.parse(JSON.stringify(serializeDocument(q))));
    expect(r.ok && r.project.brand).toEqual(q.brand);
    expect(renderKey(q)).not.toBe(renderKey(p));
    expect(setBrand(q, { colors: q.brand!.colors })).toBe(q);
    expect(setBrand(q, { colors: undefined, font: undefined, logo: undefined, endCard: undefined }).brand).toBeUndefined();
  });

  it("refuses bad values", () => {
    for (const bad of [
      { colors: { text: "red" } }, { colors: { accent: "#ff000080" } }, { font: "Arial Black" }, { logo: "https://example.com/a.png" },
      { logo: png(BRAND_LIMITS.logoPx + 1, 10) }, { logo: png(0, 10) }, { logo: "data:image/svg+xml;base64,AAAA" }, { logo: png(10, 10) + "A".repeat(BRAND_LIMITS.logoChars) },
      { endCard: { lines: ["a", "b", "c"], ms: 2000 } }, { endCard: { lines: ["x".repeat(41)], ms: 2000 } }, { endCard: { lines: [], ms: 999 } }, { endCard: { lines: [], ms: 60_000 } },
    ]) expect(typeof parseBrand(bad)).toBe("string");
    expect(isBrandLogo(png(512, 512))).toBe(true);
    const p = base();
    expect(setBrand(p, { font: "NO" })).toBe(p);
  });

  it("goes into the export plan: the style, and the end card after (not inside) the duration", () => {
    const p = setBrand(base(), full);
    const plain = buildExportPlan(base());
    const branded = buildExportPlan(p);
    if (!plain.ok || !branded.ok) throw new Error("no plan");
    expect(branded.plan.durationMs).toBe(plain.plan.durationMs);
    expect(branded.plan.captionStyle).toEqual(brandedStyle(p));
    expect(branded.plan.endCard).toEqual(endCardSpec(p.brand));
    expect(p.captionStyle).toEqual({});
    const back = parseExportPlan(JSON.parse(JSON.stringify(branded.plan)));
    expect(back.ok && back.plan.endCard).toEqual(branded.plan.endCard);
    for (const endCard of [{}, { ...branded.plan.endCard!, ms: 10 ** 9 }, { ...branded.plan.endCard!, panel: "url(x)" }]) expect(parseExportPlan({ ...branded.plan, endCard }).ok).toBe(false);
    expect(plain.plan.endCard).toBeUndefined();
  });

  it("end card colours default to something readable", () => {
    expect(endCardSpec({ colors: { panel: "#ffffff" }, endCard: { lines: ["a", " "], ms: 1000 } })).toMatchObject({ text: "#000000", lines: ["a"], font: "inter" });
    expect([readableOn("#000000"), readableOn("#c8f53c")]).toEqual(["#ffffff", "#000000"]);
    expect(endCardSpec({ font: "anton" })).toBeNull();
  });
});
