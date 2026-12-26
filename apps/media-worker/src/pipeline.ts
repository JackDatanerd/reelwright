import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LIMITS, MAX_DECODE_SEC, WAVEFORM_RATE, audioArgs, ffprobeArgs, keys, musicPreviewArgs, parseAudioProbe, parseProbe, pcmToPeaks, proxyArgs, waveformFile, waveformPcmArgs,
  keyAllowed, type JobError, type RunRequest, type RunResult,
} from "@reelwright/media";
import { run } from "./exec";
import type { Storage } from "./storage";

const fail = (error: JobError): RunResult => ({ ok: false, error });

/** Encoders pad by some milliseconds: a clip of exactly the limit is not "too long". */
const TOLERANCE_MS = 500;
const maxMs = LIMITS.maxDurationSec * 1000 + TOLERANCE_MS;
/** Less picture or sound than this is not a clip. */
const MIN_MS = 100;

async function probe(path: string): Promise<{ ok: true; json: unknown } | { ok: false; error: JobError }> {
  const pr = await run("ffprobe", ffprobeArgs(path), { timeoutMs: 60_000, maxStdout: 4 * 1024 * 1024 });
  if (pr.timedOut) return { ok: false, error: "timeout" };
  if (pr.code === -1) return { ok: false, error: "ffmpeg_failed" }; // could not start: not the file's fault
  if (pr.code !== 0) return { ok: false, error: "probe_failed" };
  try { return { ok: true, json: JSON.parse(pr.stdout.toString("utf8")) }; } catch { return { ok: false, error: "probe_failed" }; }
}

async function fetchOriginal(req: RunRequest, storage: Storage, input: string, log: (m: string) => void): Promise<JobError | null> {
  try {
    await storage.download(req.originalKey, input);
    return null;
  } catch (e) {
    const m = (e as Error).message;
    log(`download error ${m}`);
    return m === "download_failed_404" ? "upload_missing" : "storage_failed";
  }
}

/** Decode the sound to raw samples: the waveform, and the true length of a file that is only sound. */
async function pcm(input: string): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: JobError }> {
  const wx = await run("ffmpeg", waveformPcmArgs(input), { timeoutMs: LIMITS.ffmpegTimeoutSec * 1000, maxStdout: (MAX_DECODE_SEC + 60) * WAVEFORM_RATE * 2 });
  if (wx.timedOut) return { ok: false, error: "timeout" };
  if (wx.code !== 0) return { ok: false, error: "ffmpeg_failed" };
  return { ok: true, bytes: new Uint8Array(wx.stdout.buffer, wx.stdout.byteOffset, wx.stdout.length) };
}

/** Probe, make proxy/audio/waveform, upload. All files live in a fresh temp dir that is always removed. */
export async function processMedia(req: RunRequest, storage: Storage, log: (m: string) => void = () => {}): Promise<RunResult> {
  if (!keyAllowed(req.prefix, req.originalKey)) return fail("probe_failed");
  const dir = await mkdtemp(join(tmpdir(), "rw-job-"));
  const t = LIMITS.ffmpegTimeoutSec * 1000;
  try {
    const input = join(dir, "input");
    const fetched = await fetchOriginal(req, storage, input, log);
    if (fetched) return fail(fetched);

    const pr = await probe(input);
    if (!pr.ok) return fail(pr.error);
    if (req.kind === "audio") return await processMusic(req, pr.json, input, dir, storage, log);
    const p = parseProbe(pr.json);
    if (!p.ok) return fail(p.error);
    log(`probe ok ${p.info.width}x${p.info.height} claims ${p.info.durationMs}ms audio=${p.info.hasAudio}${p.info.hdr ? ` hdr=${p.info.hdr}` : ""}`);

    const proxy = join(dir, "proxy.mp4");
    const px = await run("ffmpeg", proxyArgs(input, proxy, { hdr: p.info.hdr ?? null }), { timeoutMs: t });
    if (px.timedOut) return fail("timeout");
    if (px.code !== 0) { log(px.stderr.slice(0, 500)); return fail("ffmpeg_failed"); }

    // The length is what actually decoded, not what the header said.
    const made = await probe(proxy);
    if (!made.ok) return fail(made.error);
    const measured = Math.round(Number((made.json as { format?: { duration?: string } }).format?.duration ?? NaN) * 1000);
    if (!Number.isFinite(measured) || measured < MIN_MS) return fail("not_video");
    if (measured > maxMs) return fail("too_long");
    const info = { ...p.info, durationMs: Math.min(measured, LIMITS.maxDurationSec * 1000) };

    let audioKey: string | null = null;
    let waveformKey: string | null = null;
    const audio = join(dir, "audio.m4a");
    let peaks: number[] | null = null;
    if (info.hasAudio) {
      const ax = await run("ffmpeg", audioArgs(input, audio), { timeoutMs: t });
      if (ax.timedOut) return fail("timeout");
      if (ax.code !== 0) { log(ax.stderr.slice(0, 500)); return fail("ffmpeg_failed"); }
      const w = await pcm(input);
      if (!w.ok) return fail(w.error);
      peaks = pcmToPeaks(w.bytes);
    }

    try {
      const proxyKey = keys.proxy(req.prefix);
      await storage.upload(proxyKey, proxy, "video/mp4");
      if (info.hasAudio && peaks) {
        audioKey = keys.audio(req.prefix);
        waveformKey = keys.waveform(req.prefix);
        await storage.upload(audioKey, audio, "audio/mp4");
        await storage.uploadBytes(waveformKey, new TextEncoder().encode(JSON.stringify(waveformFile(peaks, info.durationMs))), "application/json");
      }
      return { ok: true, info, outputs: { proxyKey, audioKey, waveformKey } };
    } catch (e) {
      log(`upload error ${(e as Error).message}`);
      return fail("output_failed");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Session 13: a music file. No proxy: a playable stereo copy for the preview and a waveform, both under the asset's prefix. */
async function processMusic(req: RunRequest, probed: unknown, input: string, dir: string, storage: Storage, log: (m: string) => void): Promise<RunResult> {
  const p = parseAudioProbe(probed);
  if (!p.ok) return fail(p.error);
  const t = LIMITS.ffmpegTimeoutSec * 1000;
  const audio = join(dir, "audio.m4a");
  const ax = await run("ffmpeg", musicPreviewArgs(input, audio), { timeoutMs: t });
  if (ax.timedOut) return fail("timeout");
  if (ax.code !== 0) { log(ax.stderr.slice(0, 500)); return fail("ffmpeg_failed"); }
  const w = await pcm(input);
  if (!w.ok) return fail(w.error);
  const measured = Math.round((w.bytes.length / 2 / WAVEFORM_RATE) * 1000);
  if (measured === 0) return fail("no_audio_stream");
  if (measured > maxMs) return fail("too_long");
  const info = { ...p.info, durationMs: Math.min(measured, LIMITS.maxDurationSec * 1000) };
  try {
    const audioKey = keys.audio(req.prefix);
    const waveformKey = keys.waveform(req.prefix);
    await storage.upload(audioKey, audio, "audio/mp4");
    await storage.uploadBytes(waveformKey, new TextEncoder().encode(JSON.stringify(waveformFile(pcmToPeaks(w.bytes), info.durationMs))), "application/json");
    return { ok: true, info, outputs: { proxyKey: null, audioKey, waveformKey } };
  } catch (e) {
    log(`upload error ${(e as Error).message}`);
    return fail("output_failed");
  }
}
