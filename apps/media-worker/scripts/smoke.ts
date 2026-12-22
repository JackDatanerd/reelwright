/**
 * Local smoke test of the real server bundle: starts a fake storage gate (same handler the Worker uses),
 * a synthetic clip, runs dist/server.mjs, POSTs /run, and checks the outputs. Needs ffmpeg and `pnpm build`.
 *   pnpm --filter @reelwright/media-worker smoke
 */
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assetPrefix, handleStorageGate, keys, type BucketLike } from "@reelwright/media";

const U = "11111111-1111-4111-8111-111111111111", P = "22222222-2222-4222-8222-222222222222", A = "33333333-3333-4333-8333-333333333333";
const prefix = assetPrefix(U, P, A);
const original = keys.original(prefix, "mp4");
const root = mkdtempSync(join(tmpdir(), "smoke-"));
execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=720x1280:r=30:d=2", "-f", "lavfi", "-i", "sine=d=2", "-c:v", "libx264", "-c:a", "aac", "-shortest", join(root, "clip.mp4")]);
const fsPath = (k: string) => join(root, "bucket", k);
const bucket: BucketLike = {
  async get(k) { if (!existsSync(fsPath(k))) return null; const b = readFileSync(fsPath(k)); return { body: new Blob([b]).stream(), size: b.length }; },
  async put(k, v) { mkdirSync(dirname(fsPath(k)), { recursive: true }); writeFileSync(fsPath(k), new Uint8Array(v instanceof ReadableStream ? await new Response(v).arrayBuffer() : (v as Uint8Array))); },
  async createMultipartUpload() { throw new Error("n/a"); },
  resumeMultipartUpload() { throw new Error("n/a"); },
};
mkdirSync(dirname(fsPath(original)), { recursive: true });
writeFileSync(fsPath(original), readFileSync(join(root, "clip.mp4")));

const gate = createServer(async (req, res) => {
  const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const init: RequestInit = { method: req.method!, headers: req.headers as Record<string, string> };
  if (body && req.method !== "GET") init.body = body;
  const r = await handleStorageGate(new Request(`http://gate${req.url}`, init), bucket, prefix, original);
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(0);
await new Promise((r) => gate.once("listening", r));
const gatePort = (gate.address() as { port: number }).port;

const server = spawn("node", [join(import.meta.dirname, "../dist/server.mjs")], { env: { ...process.env, PORT: "18080", STORAGE_BASE: `http://127.0.0.1:${gatePort}` }, stdio: "inherit" });
await new Promise((r) => setTimeout(r, 800));
try {
  const h = await fetch("http://127.0.0.1:18080/health"); if (!h.ok) throw new Error("health failed");
  const r = await fetch("http://127.0.0.1:18080/run", { method: "POST", body: JSON.stringify({ jobId: "44444444-4444-4444-8444-444444444444", prefix, originalKey: original }) });
  const out = (await r.json()) as { ok: boolean; info?: { width: number; height: number } };
  console.log("RESULT", JSON.stringify(out));
  const missing = [keys.proxy(prefix), keys.audio(prefix), keys.waveform(prefix)].filter((k) => !existsSync(fsPath(k)));
  if (!out.ok || missing.length) throw new Error("smoke failed, missing: " + missing.join(","));
  console.log("SMOKE OK");
} finally { server.kill(); gate.close(); }
