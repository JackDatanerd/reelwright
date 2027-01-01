import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FACES_MAX_RANGES, FACE_TRACK_LIMITS, parseFaceTrack, type FaceFrame } from "@reelwright/core";
import { LIMITS, ffprobeArgs, isUuid, keyAllowed, keys, type FacesError, type FacesRequest, type FacesRunResult } from "@reelwright/media";
import { run } from "./exec";
import { progressReport } from "./pipeline";
import type { FaceDetector } from "./face-detector";
import { MODEL_FPS, type SpeakerModel } from "./speaker";
import { faceWatcher } from "./face-watch";
import type { Storage } from "./storage";

// Session 14: find faces in a clip's proxy, a few times a second, for Auto-reframe. Only WHERE the faces are leaves this
// file (a small JSON track); choosing whom to follow and moving the camera is core's planner.

const FRAME_W = 640;
const MODEL_FRAME_W = 1280;

export interface FacesDeps {
  detector: FaceDetector;
  /** Tells which face is talking. Absent = faces are only located. */
  speaker?: SpeakerModel;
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
  const ranges = req.ranges ?? null;
  if (ranges && (!Array.isArray(ranges) || !ranges.length || ranges.length > FACES_MAX_RANGES || !ranges.every((r, i) => Array.isArray(r) && Number.isInteger(r[0]) && Number.isInteger(r[1]) && r[0] >= (i ? ranges[i - 1]![1] : 0) && r[1] > r[0] && r[1] <= req.durationMs))) return fail("bad_request");
  // Each part as its own stretch of the source, starting on a sample so that the times of all parts line up.
  const parts: Array<[number, number]> = ranges ? ranges.map(([s, e]) => [Math.floor(s / req.sampleMs) * req.sampleMs, e]) : [[0, req.durationMs]];
  const searchMs = ranges ? parts.reduce((n, [s, e]) => n + e - s, 0) : req.durationMs;
  const deadline = Date.now() + (d.timeoutMs ?? Math.max(LIMITS.ffmpegTimeoutSec * 1000, searchMs * 3));
  const dir = await mkdtemp(join(tmpdir(), "faces-"));
  // For the person waiting: a long clip takes minutes.
  const report = progressReport(req, storage);
  const expected = Math.min(FACE_TRACK_LIMITS.maxFrames, Math.ceil(searchMs / req.sampleMs));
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
    // The speaker model needs the sound and 25 pictures a second; without either, only where the faces are is found.
    let model = d.speaker ?? null;
    let audio: Int16Array | null = null;
    if (model) {
      const a = await run("ffmpeg", ["-nostdin", "-v", "error", "-i", input, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"], { timeoutMs: Math.max(1000, deadline - Date.now()), maxStdout: 512 * 1024 * 1024 });
      if (a.code === 0 && a.stdout.length >= 3200) audio = new Int16Array(new Uint8Array(a.stdout).buffer, 0, a.stdout.length >> 1);
      try { if (audio) await model.init(); } catch (e) { d.log(`speaker model init failed: ${(e as Error).message}`); audio = null; }
      if (!audio) model = null;
    }
    // Larger pictures when faces are to be watched closely, or small tiles of a meeting would be a blur.
    const fw = model ? Math.max(FRAME_W, Math.min(MODEL_FRAME_W, 2 * Math.round(w / 2))) : FRAME_W;
    const fh = Math.max(2, 2 * Math.round(((fw * h) / w) / 2));
    const frameBytes = fw * fh * 3;

    try { await d.detector.init(); } catch (e) { d.log(`detector init failed: ${(e as Error).message}`); return fail("detector_failed"); }

    // `round=up` makes frame n the picture on screen at n × its step. The default takes one from up to half a step later.
    const rate = model ? String(MODEL_FPS) : `1000/${req.sampleMs}`;
    const most = model ? Math.ceil((FACE_TRACK_LIMITS.maxFrames * req.sampleMs * MODEL_FPS) / 1000) : FACE_TRACK_LIMITS.maxFrames;
    const frames: FaceFrame[] = [];
    for (const [from, to] of parts) {
      // Seeking before the input is exact here, as the pictures are decoded again.
      const cut = ranges ? ["-ss", (from / 1000).toFixed(3), "-t", ((to - from) / 1000).toFixed(3)] : [];
      const args = ["-nostdin", "-v", "error", ...cut, "-i", input, "-an", "-sn", "-vf", `fps=${rate}:start_time=0:round=up,scale=${fw}:${fh}:flags=bilinear`, "-frames:v", String(most), "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"];
      const child = spawn("ffmpeg", args, { shell: false, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" }, stdio: ["ignore", "pipe", "pipe"] });
      let errors = "";
      child.stderr.on("data", (e: Buffer) => { errors = (errors + e.toString("utf8")).slice(-8000); });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, Math.max(1000, deadline - Date.now()));
      const closed = new Promise<number | null>((res) => { child.on("close", (c) => res(c)); child.on("error", () => res(-1)); });

      const watch = faceWatcher({ detector: d.detector, model, audio: audio && ranges ? audio.subarray(from * 16, Math.min(audio.length, to * 16)) : audio, width: fw, height: fh, sampleMs: req.sampleMs, log: d.log, judgeUntil: Date.now() + (deadline - Date.now()) * 0.85 });
      const done = frames.length;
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
            await watch.picture(new Uint8Array(frame.buffer, frame.byteOffset, frameBytes));
            if (expected > 0) report.at((100 * (done + watch.frames.length)) / expected);
          }
        }
        await watch.end();
      } catch (e) {
        detectorError = true;
        d.log(`detect failed: ${(e as Error).message}`);
        child.kill("SIGKILL");
      }
      const code = await closed;
      clearTimeout(timer);
      if (timedOut) return fail("timeout");
      if (detectorError) return fail("detector_failed");
      if (code !== 0 || watch.frames.length === 0) { d.log(`ffmpeg ${code}: ${errors.slice(-500)}`); return fail("ffmpeg_failed"); }
      for (const f of watch.frames) {
        const t = f.t + from;
        if (frames.length < FACE_TRACK_LIMITS.maxFrames && (!frames.length || t > frames[frames.length - 1]!.t)) frames.push({ t, faces: f.faces });
      }
    }
    const withFace = frames.filter((f) => f.faces.length > 0).length;
    d.log(`faces: ${frames.length} frames, ${withFace} with a face`);
    const detector = `${d.detector.name}${model ? `+${model.name}` : ""}`.slice(0, 80);

    const parsed = parseFaceTrack({ v: 1, width: fw, height: fh, durationMs: req.durationMs, sampleMs: req.sampleMs, frames, detector });
    if (!parsed.ok) { d.log(`own track refused: ${parsed.reason}`); return fail("output_failed"); }
    const facesKey = keys.faces(req.prefix);
    try { await storage.uploadBytes(facesKey, new TextEncoder().encode(JSON.stringify(parsed.track)), "application/json"); } catch { return fail("storage_failed"); }
    return { ok: true, info: { frames: frames.length, framesWithFace: withFace, width: fw, height: fh, detector }, outputs: { facesKey } };
  } finally {
    await report.done();
    await rm(dir, { recursive: true, force: true });
  }
}
