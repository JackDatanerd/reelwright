import { createServer } from "node:http";
import type { RunRequest } from "@reelwright/media";
import { isUuid } from "@reelwright/media";
import type { ExportRequest } from "@reelwright/media";
import { exportSelfTest, exportVideo } from "./export";
import { processMedia } from "./pipeline";
import { GateStorage } from "./storage";
import { analyzeFaces } from "./faces";
import { TinyFaceDetector } from "./face-detector";
import type { FacesRequest } from "@reelwright/media";

const PORT = Number(process.env.PORT ?? 8080);
let busy = false; // one job per container instance; the Worker side schedules one job per instance

function body(req: import("node:http").IncomingMessage, max = 8192): Promise<string> {
  return new Promise((res, rej) => {
    let s = "";
    req.on("data", (d) => { s += d; if (s.length > max) { rej(new Error("too_big")); req.destroy(); } });
    req.on("end", () => res(s));
    req.on("error", rej);
  });
}

createServer(async (req, res) => {
  const send = (code: number, obj: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (req.method === "GET" && req.url === "/health") return send(200, { ok: true });
  if (req.method === "GET" && req.url === "/selftest") {
    const r = await exportSelfTest(process.env.FONT_DIR ?? "/app/fonts");
    return send(r.ok ? 200 : 500, r);
  }
  if (req.method === "POST" && req.url === "/run") {
    if (busy) return send(409, { error: "busy" });
    let r: RunRequest;
    try {
      r = JSON.parse(await body(req)) as RunRequest;
    } catch { return send(400, { error: "bad_request" }); }
    if (!isUuid(r.jobId) || typeof r.prefix !== "string" || typeof r.originalKey !== "string") return send(400, { error: "bad_request" });
    if (r.kind !== undefined && r.kind !== "video" && r.kind !== "audio") return send(400, { error: "bad_request" });
    busy = true;
    try {
      const out = await processMedia(r, new GateStorage(process.env.STORAGE_BASE ?? "http://storage.internal"), (m) => console.log(`[${r.jobId}] ${m}`));
      return send(200, out);
    } catch (e) {
      console.error(`[${r.jobId}] crash`, (e as Error).message);
      return send(500, { ok: false, error: "ffmpeg_failed" });
    } finally { busy = false; }
  }
  if (req.method === "POST" && req.url === "/export") {
    if (busy) return send(409, { error: "busy" });
    let r: ExportRequest;
    try {
      r = JSON.parse(await body(req, 65536)) as ExportRequest;
    } catch { return send(400, { error: "bad_request" }); }
    busy = true;
    try {
      const out = await exportVideo(r, new GateStorage(process.env.STORAGE_BASE ?? "http://storage.internal"), { fontDir: process.env.FONT_DIR ?? "/app/fonts", log: (m) => console.log(`[${r.exportId}] ${m}`) });
      return send(200, out);
    } catch (e) {
      console.error(`[${r.exportId}] crash`, (e as Error).message);
      return send(500, { ok: false, error: "ffmpeg_failed" });
    } finally { busy = false; }
  }
  if (req.method === "POST" && req.url === "/faces") {
    if (busy) return send(409, { error: "busy" });
    let r: FacesRequest;
    try {
      r = JSON.parse(await body(req)) as FacesRequest;
    } catch { return send(400, { error: "bad_request" }); }
    busy = true;
    try {
      const out = await analyzeFaces(r, new GateStorage(process.env.STORAGE_BASE ?? "http://storage.internal"), { detector: new TinyFaceDetector(), log: (m) => console.log(`[${r.jobId}] ${m}`) });
      return send(200, out);
    } catch (e) {
      console.error(`[${r.jobId}] crash`, (e as Error).message);
      return send(500, { ok: false, error: "ffmpeg_failed" });
    } finally { busy = false; }
  }
  send(404, { error: "not_found" });
}).listen(PORT, () => console.log(`media-worker listening on ${PORT}`));
