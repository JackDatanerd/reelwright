import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FACE_TRACK_LIMITS, parseFaceTrack, type FaceFrame } from "@reelwright/core";
import { LIMITS, ffprobeArgs, isUuid, keyAllowed, keys, type FacesError, type FacesRequest, type FacesRunResult } from "@reelwright/media";
import { run } from "./exec";
import { progressReport } from "./pipeline";
import type { FaceDetector } from "./face-detector";
import type { Storage } from "./storage";

// Session 14: find faces in a clip's proxy, a few times a second, for Auto-reframe. Only WHERE the faces are leaves this
// file (a small JSON track); choosing whom to follow and moving the camera is core's planner.

const FRAME_W = 640;

export interface FacesDeps {
  detector: FaceDetector;
  log: (m: string) => void;
  /** Overall limit; the job fails with "timeout" past it. */
  timeoutMs?: number;
}

const fail = (error: FacesError): FacesRunResult => ({ ok: false, error });

export async function analyzeFaces(req: FacesRequest, storage: Storage, d: FacesDeps): Promise<FacesRunResult> {
  if (!isUuid(req.jobId) || typeof req.prefix !== "string" || typeof req.proxyKey !== "string") return fail("bad_request");
  if (!keyAllowed(req.prefix, req.proxyKey) || req.proxyKey !== keys.proxy(req.prefix)) return fail("bad_request");
  if (!Number.isInteger(req.sampleMs) || req.sampleMs < 100 || req.sampleMs > 60_000) return fail("bad_request");
  if (!Number.isInteger(req.durationMs) || req.durationMs < 0 || req.durationMs > LIMITS.maxDurationSec * 1000 * 3) return fail("bad_request");
  const deadline = Date.now() + (d.timeoutMs ?? LIMITS.ffmpegTimeoutSec * 1000);
  const dir = await mkdtemp(join(tmpdir(), "faces-"));
  // For the person waiting: a long clip takes minutes.
  const report = progressReport(req, storage);
  const expected = Math.min(FACE_TRACK_LIMITS.maxFrames, Math.ceil(req.durationMs / req.sampleMs));
  try {
    const input = join(dir, "proxy.mp4");
    try { await storage.download(req.proxyKey, input); } catch (e) {
      // Only a file that is not there is permanent; any other failure may pass on another try.
      const gone = (e as { code?: string }).code === "ENOENT" || (e as Error).message === "download_failed_404";
      return fail(gone ? "proxy_missing" : "storage_failed");
    }

    const pr = await run("ffprobe", ffprobeArgs(input), { timeoutMs: 60_000, maxStdout: 4 * 1024 * 1024 });
    // Too slow on our own small proxy, unable to start, or killed: the machine's trouble, so it is tried again.
    if (pr.timedOut || pr.code === -1 || pr.code === null) return fail("ffmpeg_failed");
    let w = 0; let h = 0;
    try {
      const v = (JSON.parse(pr.stdout.toString("utf8")) as { streams?: Array<{ codec_type?: string; width?: number; height?: number }> }).streams?.find((s) => s.codec_type === "video");
      w = v?.width ?? 0; h = v?.height ?? 0;
    } catch { /* handled below */ }
    if (pr.code !== 0 || w < 16 || h < 16) { if (pr.stderr) d.log(pr.stderr.slice(-500)); return fail("not_video"); }
    const fw = FRAME_W;
    const fh = Math.max(2, 2 * Math.round(((fw * h) / w) / 2));
    const frameBytes = fw * fh * 3;

    try { await d.detector.init(); } catch (e) { d.log(`detector init failed: ${(e as Error).message}`); return fail("detector_failed"); }

    // `round=up` makes frame n the picture on screen at n × sampleMs. The default takes one from up to half a step later.
    const args = ["-nostdin", "-v", "error", "-i", input, "-an", "-sn", "-vf", `fps=1000/${req.sampleMs}:start_time=0:round=up,scale=${fw}:${fh}:flags=bilinear`, "-frames:v", String(FACE_TRACK_LIMITS.maxFrames), "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"];
    const child = spawn("ffmpeg", args, { shell: false, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" }, stdio: ["ignore", "pipe", "pipe"] });
    let errors = "";
    child.stderr.on("data", (e: Buffer) => { errors = (errors + e.toString("utf8")).slice(-8000); });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, Math.max(1000, deadline - Date.now()));
    const closed = new Promise<number | null>((res) => { child.on("close", (c) => res(c)); child.on("error", () => res(-1)); });

    const frames: FaceFrame[] = [];
    let withFace = 0;
    let pending: Buffer[] = []; let have = 0;
    let detectorError = false;
    try {
      for await (const chunk of child.stdout) {
        pending.push(chunk as Buffer); have += (chunk as Buffer).length;
        while (have >= frameBytes) {
          const all = pending.length === 1 ? pending[0]! : Buffer.concat(pending);
          const frame = all.subarray(0, frameBytes);
          const rest = all.subarray(frameBytes);
          pending = rest.length ? [rest] : []; have = rest.length;
          const boxes = await d.detector.detect(new Uint8Array(frame.buffer, frame.byteOffset, frameBytes), fw, fh);
          frames.push({ t: frames.length * req.sampleMs, faces: boxes.slice(0, FACE_TRACK_LIMITS.maxFacesPerFrame) });
          if (boxes.length) withFace++;
          if (expected > 0) report.at((100 * frames.length) / expected);
        }
      }
    } catch (e) {
      detectorError = true;
      d.log(`detect failed: ${(e as Error).message}`);
      child.kill("SIGKILL");
    }
    const code = await closed;
    clearTimeout(timer);
    if (timedOut) return fail("timeout");
    if (detectorError) return fail("detector_failed");
    if (code !== 0 || frames.length === 0) { d.log(`ffmpeg ${code}: ${errors.slice(-500)}`); return fail("ffmpeg_failed"); }
    d.log(`faces: ${frames.length} frames, ${withFace} with a face`);

    const parsed = parseFaceTrack({ v: 1, width: fw, height: fh, durationMs: req.durationMs, sampleMs: req.sampleMs, frames, detector: d.detector.name });
    if (!parsed.ok) { d.log(`own track refused: ${parsed.reason}`); return fail("output_failed"); }
    const facesKey = keys.faces(req.prefix);
    try { await storage.uploadBytes(facesKey, new TextEncoder().encode(JSON.stringify(parsed.track)), "application/json"); } catch { return fail("storage_failed"); }
    return { ok: true, info: { frames: frames.length, framesWithFace: withFace, width: fw, height: fh, detector: d.detector.name }, outputs: { facesKey } };
  } finally {
    await report.done();
    await rm(dir, { recursive: true, force: true });
  }
}
