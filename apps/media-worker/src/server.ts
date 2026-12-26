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

import { createJobRunner } from "./jobs";

const PORT = Number(process.env.PORT ?? 8080);
const runner = createJobRunner(); // one job per container instance; the Worker side schedules one job per instance

const storage = () => new GateStorage(process.env.STORAGE_BASE ?? "http://storage.internal");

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
  try {
    const url = new URL(req.url ?? "/", "http://container");
    if (req.method === "GET" && url.pathname === "/health") return send(200, { ok: true });
    if (req.method === "GET" && url.pathname === "/selftest") {
      const r = await exportSelfTest(process.env.FONT_DIR ?? "/app/fonts");
      return send(r.ok ? 200 : 500, r);
    }
    if (req.method !== "POST" || !["/run", "/export", "/faces"].includes(url.pathname)) return send(404, { error: "not_found" });

    let parsed: unknown;
    try { parsed = JSON.parse(await body(req, url.pathname === "/export" ? 65536 : 8192)); } catch { return send(400, { error: "bad_request" }); }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return send(400, { error: "bad_request" });

    let id: string;
    let work: () => Promise<unknown>;
    if (url.pathname === "/run") {
      const r = parsed as RunRequest;
      if (!isUuid(r.jobId) || typeof r.prefix !== "string" || typeof r.originalKey !== "string") return send(400, { error: "bad_request" });
      if (r.kind !== undefined && r.kind !== "video" && r.kind !== "audio") return send(400, { error: "bad_request" });
      id = r.jobId;
      work = () => processMedia(r, storage(), (m) => console.log(`[${r.jobId}] ${m}`));
    } else if (url.pathname === "/export") {
      const r = parsed as ExportRequest;
      if (!isUuid(r.exportId)) return send(400, { error: "bad_request" });
      id = r.exportId;
      work = () => exportVideo(r, storage(), { fontDir: process.env.FONT_DIR ?? "/app/fonts", log: (m) => console.log(`[${r.exportId}] ${m}`) });
    } else {
      const r = parsed as FacesRequest;
      if (!isUuid(r.jobId)) return send(400, { error: "bad_request" });
      id = r.jobId;
      work = () => analyzeFaces(r, storage(), { detector: new TinyFaceDetector(), log: (m) => console.log(`[${r.jobId}] ${m}`) });
    }

    const wait = url.searchParams.get("wait");
    const out = await runner.run(`${url.pathname}:${id}`, async () => {
      try { return await work(); } catch (e) {
        console.error(`[${id}] crash`, (e as Error).message);
        return { ok: false, error: "ffmpeg_failed" };
      }
    }, wait === null ? null : Math.max(0, Number(wait) || 0));
    if (out.state === "busy") return send(409, { error: "busy" });
    if (out.state === "pending") return send(202, { pending: true });
    return send(200, out.result);
  } catch (e) {
    console.error("request error", (e as Error).message);
    if (!res.headersSent) send(500, { error: "internal" });
  }
}).listen(PORT, () => console.log(`media-worker listening on ${PORT}`));
