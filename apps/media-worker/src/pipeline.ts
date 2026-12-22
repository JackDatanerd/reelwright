import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LIMITS, audioArgs, ffprobeArgs, keys, musicPreviewArgs, parseAudioProbe, parseProbe, pcmToPeaks, proxyArgs, waveformFile, waveformPcmArgs,
  keyAllowed, type JobError, type RunRequest, type RunResult,
} from "@reelwright/media";
import { run } from "./exec";
import type { Storage } from "./storage";

const fail = (error: JobError): RunResult => ({ ok: false, error });

/** Probe, make proxy/audio/waveform, upload. All files live in a fresh temp dir that is always removed. */
export async function processMedia(req: RunRequest, storage: Storage, log: (m: string) => void = () => {}): Promise<RunResult> {
  if (!keyAllowed(req.prefix, req.originalKey)) return fail("probe_failed");
  const dir = await mkdtemp(join(tmpdir(), "rw-job-"));
  const t = LIMITS.ffmpegTimeoutSec * 1000;
  try {
    const input = join(dir, "input");
    try { await storage.download(req.originalKey, input); } catch { return fail("probe_failed"); }

    const pr = await run("ffprobe", ffprobeArgs(input), { timeoutMs: 60_000, maxStdout: 4 * 1024 * 1024 });
    if (pr.timedOut) return fail("timeout");
    if (pr.code !== 0) return fail("probe_failed");
    let parsed: unknown;
    try { parsed = JSON.parse(pr.stdout.toString("utf8")); } catch { return fail("probe_failed"); }
    if (req.kind === "audio") return await processMusic(req, parsed, input, dir, storage, log);
    const p = parseProbe(parsed);
    if (!p.ok) return fail(p.error);
    const info = p.info;
    log(`probe ok ${info.width}x${info.height} ${info.durationMs}ms audio=${info.hasAudio}`);

    const proxy = join(dir, "proxy.mp4");
    const px = await run("ffmpeg", proxyArgs(input, proxy), { timeoutMs: t });
    if (px.timedOut) return fail("timeout");
    if (px.code !== 0) { log(px.stderr.slice(0, 500)); return fail("ffmpeg_failed"); }

    let audioKey: string | null = null;
    let waveformKey: string | null = null;
    const audio = join(dir, "audio.m4a");
    let peaks: number[] | null = null;
    if (info.hasAudio) {
      const ax = await run("ffmpeg", audioArgs(input, audio), { timeoutMs: t });
      if (ax.timedOut) return fail("timeout");
      if (ax.code !== 0) { log(ax.stderr.slice(0, 500)); return fail("ffmpeg_failed"); }
      const wx = await run("ffmpeg", waveformPcmArgs(input), { timeoutMs: t, maxStdout: 600 * 8000 * 2 * 1.1 });
      if (wx.timedOut) return fail("timeout");
      if (wx.code !== 0) return fail("ffmpeg_failed");
      peaks = pcmToPeaks(new Uint8Array(wx.stdout.buffer, wx.stdout.byteOffset, wx.stdout.length));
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
      await stat(proxy);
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
  const wx = await run("ffmpeg", waveformPcmArgs(input), { timeoutMs: t, maxStdout: 600 * 8000 * 2 * 1.1 });
  if (wx.timedOut) return fail("timeout");
  if (wx.code !== 0) return fail("ffmpeg_failed");
  const peaks = pcmToPeaks(new Uint8Array(wx.stdout.buffer, wx.stdout.byteOffset, wx.stdout.length));
  try {
    const audioKey = keys.audio(req.prefix);
    const waveformKey = keys.waveform(req.prefix);
    await storage.upload(audioKey, audio, "audio/mp4");
    await storage.uploadBytes(waveformKey, new TextEncoder().encode(JSON.stringify(waveformFile(peaks, p.info.durationMs))), "application/json");
    return { ok: true, info: p.info, outputs: { proxyKey: null, audioKey, waveformKey } };
  } catch (e) {
    log(`upload error ${(e as Error).message}`);
    return fail("output_failed");
  }
}
