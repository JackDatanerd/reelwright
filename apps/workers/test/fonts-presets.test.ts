import { beforeEach, describe, expect, it } from "vitest";
import { buildTokens, createClip, emptyProject } from "@reelwright/core";
import { createApi } from "../src/api";
import { handleExport } from "../src/export";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
beforeEach(() => { w = makeWorld(); });
const call = (method: string, path: string, uid: string, body?: BodyInit) =>
  createApi(() => w.deps, () => []).request(path, { method, headers: auth(uid), ...(body !== undefined ? { body } : {}) });
const json = async (r: Response) => (await r.json()) as Record<string, any>;

/** The smallest thing with a font's shape: a table directory naming the six tables, each inside the file. */
export function fontBytes(size = 2000): Uint8Array {
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x00010000); v.setUint16(4, 6);
  ["cmap", "head", "hhea", "hmtx", "maxp", "name"].forEach((tag, i) => {
    out.set([...tag].map((c) => c.charCodeAt(0)), 12 + i * 16);
    v.setUint32(12 + i * 16 + 8, 200); v.setUint32(12 + i * 16 + 12, 100);
  });
  return out;
}

describe("the person's own fonts", () => {
  it("are stored, listed, read back and removed, by their owner only", async () => {
    const made = await call("POST", "/api/fonts?name=Brand%20Sans", U1, fontBytes());
    expect(made.status).toBe(201);
    const { font } = await json(made);
    expect(font).toMatchObject({ name: "Brand Sans", bytes: 2000 });
    expect((await json(await call("GET", "/api/fonts", U1))).fonts).toHaveLength(1);
    expect((await json(await call("GET", "/api/fonts", U2))).fonts).toEqual([]);
    const file = await call("GET", `/api/fonts/${font.id}/file`, U1);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(fontBytes());
    expect((await call("GET", `/api/fonts/${font.id}/file`, U2)).status).toBe(404);
    expect((await call("DELETE", `/api/fonts/${font.id}`, U2)).status).toBe(404);
    expect((await call("DELETE", `/api/fonts/${font.id}`, U1)).status).toBe(200);
  });

  it("refuse what is not a font, a web font wrapper, a file too big, and one more than the limit", async () => {
    expect((await call("POST", "/api/fonts?name=x", U1, new Uint8Array(2000))).status).toBe(400);
    const woff = fontBytes(); woff.set([..."wOF2"].map((c) => c.charCodeAt(0)), 0);
    expect((await call("POST", "/api/fonts?name=x", U1, woff)).status).toBe(400);
    const outside = fontBytes(); new DataView(outside.buffer).setUint32(12 + 8, 1_000_000);
    expect((await call("POST", "/api/fonts?name=x", U1, outside)).status).toBe(400);
    expect((await call("POST", "/api/fonts?name=x", U1, fontBytes(5 * 1024 * 1024 + 1))).status).toBe(413);
    expect((await call("POST", "/api/fonts", U1, fontBytes())).status).toBe(400);
    for (let i = 0; i < 20; i++) expect((await call("POST", `/api/fonts?name=f${i}`, U1, fontBytes())).status).toBe(201);
    expect((await call("POST", "/api/fonts?name=more", U1, fontBytes())).status).toBe(403);
  });
});

describe("saved caption styles", () => {
  const put = (uid: string, name: string, style: unknown) => call("PUT", "/api/presets", uid, JSON.stringify({ name, style }));
  it("are saved by name, replaced by the same name, and private", async () => {
    await put(U1, "Reels", { templateId: "subtitle" });
    const again = await json(await put(U1, "Reels", { templateId: "bold" }));
    const list = (await json(await call("GET", "/api/presets", U1))).presets;
    expect(list).toEqual([{ id: again.preset.id, name: "Reels", style: { templateId: "bold" } }]);
    expect((await json(await call("GET", "/api/presets", U2))).presets).toEqual([]);
    expect((await call("DELETE", `/api/presets/${again.preset.id}`, U2)).status).toBe(404);
    expect((await call("DELETE", `/api/presets/${again.preset.id}`, U1)).status).toBe(200);
  });
  it("refuse a bad name or style", async () => {
    for (const [name, style] of [["", {}], ["x".repeat(41), {}], ["a", null], ["a", [1]], ["a", { big: "x".repeat(11_000) }]] as const) {
      expect((await put(U1, name, style)).status).toBe(400);
    }
  });
});

describe("exporting with an uploaded font", () => {
  const ready = async () => {
    const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
    await w.deps.db.updateAsset(a.id, { status: "ready", duration_ms: 3000 });
    const tokens = buildTokens({ assetId: a.id, words: [{ text: "Hello", startMs: 0, endMs: 400 }], durationMs: 3000 });
    const { font } = await json(await call("POST", "/api/fonts?name=f", U1, fontBytes()));
    const project = createClip({ ...emptyProject(), version: 2, tokens, captionStyle: { templateId: "subtitle", custom: { font: `u:${font.id}` } } }, { id: "c", firstTokenId: tokens[0]!.id, lastTokenId: tokens[0]!.id });
    w.documents.push({ project_id: P1, owner_id: U1, version: 2, document: { schemaVersion: 1, project } });
    return font.id as string;
  };
  const start = () => call("POST", `/api/projects/${P1}/exports`, U1, JSON.stringify({ expectedVersion: 2 }));

  it("hands the container that one file", async () => {
    const id = await ready();
    const asked: unknown[] = [];
    w.deps.runExport = async (req) => { asked.push(req.fonts); return { ok: false, error: "ffmpeg_failed" }; };
    const r = await start();
    expect(r.status).toBe(202);
    await handleExport({ exportId: w.exportRows[0]!.id }, w.deps);
    expect(asked[0]).toEqual([{ id, key: `u/${U1}/fonts/${id}/font` }]);
  });

  it("refuses when the font was removed, and starts nothing", async () => {
    const id = await ready();
    await call("DELETE", `/api/fonts/${id}`, U1);
    const r = await start();
    expect(r.status).toBe(422);
    expect(await json(r)).toEqual({ error: "font_missing" });
    expect(w.exportRows).toHaveLength(0);
  });
});
