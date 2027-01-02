import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUDIO_LIMITS, LIMITS, MAX_DECODE_SEC, WAVEFORM_RATE, audioArgs, ffprobeArgs, keys, musicPreviewArgs, SOURCE_FORMATS, parseAudioProbe, parseProbe, pcmToPeaks, proxyArgs, sourceMatrix, waveformFile, waveformPcmArgs,
  DURATION_TOLERANCE_MS, workTimeoutSec, claimedMediaMs, keyAllowed, type JobError, type MediaWarning, type ProxyOptions, type RunRequest, type RunResult, type SoundPick,
} from "@reelwright/media";
import { chooseAudio, pickOf, trackChoices, usableTracks } from "./audio";
import { fallsShort, soundFileCut } from "./cut";
import { run } from "./exec";
import { steadySound } from "./steady";
import type { Storage } from "./storage";

const fail = (error: JobError): RunResult => ({ ok: false, error });

const maxMs = LIMITS.maxDurationSec * 1000 + DURATION_TOLERANCE_MS;
/** A picture that stops this much before its sound is held on its last frame. Less than this, players cover. */
const SHORT_PICTURE_SEC = 0.5;
/** Less picture or sound than this is not a clip. */
const MIN_MS = 100;

async function probe(path: string): Promise<{ ok: true; json: unknown } | { ok: false; error: JobError }> {
  const pr = await run("ffprobe", ffprobeArgs(path), { timeoutMs: 60_000, maxStdout: 4 * 1024 * 1024 });
  if (pr.timedOut) return { ok: false, error: "timeout" };
  if (pr.code === -1 || pr.code === null) return { ok: false, error: "ffmpeg_failed" }; // could not start, or was killed: not the file's fault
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

/** FFmpeg's complaint when it knows a format's name but cannot decode it. */
const noDecoder = (stderr: string): boolean => /no decoder found for|Decoder \([^)]*\) not found/i.test(stderr);
/** What it says when the data itself is bad: the same file fails the same way every time. */
const BAD_DATA = /Invalid data found when processing input|Invalid NAL unit|error while decoding/i;
/** Unless the machine was short of something, which passes. */
const OUR_TROUBLE = /No space left|Cannot allocate memory|Resource temporarily unavailable|Input\/output error|Disk quota/i;

/** Why an FFmpeg run that stopped with an error did: the file's fault (tried once) or ours (tried again). */
export function encodeError(code: number | null, stderr: string): JobError {
  if (OUR_TROUBLE.test(stderr)) return "ffmpeg_failed";
  if (noDecoder(stderr)) return "unsupported_codec";
  return code !== null && code > 0 && BAD_DATA.test(stderr) ? "probe_failed" : "ffmpeg_failed";
}

/** Lines FFmpeg writes when data it was given does not decode. A sound file prints none; one or two can be a quirk. */
const DAMAGE = /Invalid NAL unit|error while decoding|Error while decoding stream|Error submitting (a )?packet|Invalid data found when processing|partial file|concealing/i;
const DAMAGE_LINES = 3;

const isDamaged = (stderr: string): boolean => stderr.split("\n").filter((line) => DAMAGE.test(line)).length >= DAMAGE_LINES;

/** Decode the sound to raw samples: the waveform, and the true length of a file that is only sound. */
async function pcm(input: string, sound: SoundPick): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: JobError }> {
  const wx = await run("ffmpeg", waveformPcmArgs(input, sound), { timeoutMs: LIMITS.ffmpegTimeoutSec * 1000, maxStdout: (MAX_DECODE_SEC + 60) * WAVEFORM_RATE * 2 });
  if (wx.timedOut) return { ok: false, error: "timeout" };
  if (wx.code !== 0) return { ok: false, error: encodeError(wx.code, wx.stderr) };
  return { ok: true, bytes: new Uint8Array(wx.stdout.buffer, wx.stdout.byteOffset, wx.stdout.length) };
}

/**
 * How far the job is, for the person waiting. Reports go one at a time and only forwards; one that cannot be written
 * never fails the job. `done()` waits for the last, so none lands after the answer.
 */
export function progressReport(req: { prefix: string }, storage: Storage, pauseMs = 2000) {
  let last = 0;
  let at = 0;
  let sending: Promise<unknown> | null = null;
  return {
    at(percent: number): void {
      const p = Math.min(99, Math.floor(percent));
      const now = Date.now();
      if (sending || p <= last || (p - last < 10 && now - at < pauseMs)) return;
      last = p;
      at = now;
      sending = storage.uploadBytes(keys.mediaProgress(req.prefix), new TextEncoder().encode(JSON.stringify({ percent: p })), "application/json")
        .catch(() => { /* only a report */ })
        .finally(() => { sending = null; });
    },
    async done(): Promise<void> { await sending; },
  };
}
type Report = ReturnType<typeof progressReport>;

/** Encode the proxy, moving the report from `from` to `to` percent as FFmpeg says how far it is. */
async function encodeProxy(input: string, proxy: string, o: ProxyOptions, claimedMs: number, report: Report, [from, to]: [number, number]) {
  return run("ffmpeg", proxyArgs(input, proxy, { ...o, progress: true }), {
    // A file that claims no length (a browser recording) could be any length up to the limit.
    timeoutMs: workTimeoutSec(claimedMs > 0 ? claimedMs : LIMITS.maxDurationSec * 1000) * 1000,
    onStdout: (text) => {
      const us = [...text.matchAll(/^out_time_us=(\d+)$/gm)].pop()?.[1];
      // A browser recording claims no length: there is then nothing to measure against.
      if (us !== undefined && claimedMs > 0) report.at(from + (to - from) * Math.min(1, Number(us) / 1000 / claimedMs));
    },
  });
}

/** Seconds by which the proxy's picture ends before the file does. */
function pictureShortfall(probed: unknown): number {
  const j = probed as { streams?: Array<{ codec_type?: string; duration?: string }>; format?: { duration?: string } };
  const total = Number(j.format?.duration ?? NaN);
  const picture = Number(j.streams?.find((s) => s.codec_type === "video")?.duration ?? NaN);
  return Number.isFinite(total) && Number.isFinite(picture) ? total - picture : 0;
}

/** Whether the last picture shown has no length of its own. False when that cannot be told. */
export async function lastFrameOpen(input: string): Promise<boolean> {
  const r = await run("ffprobe", ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", SOURCE_FORMATS, "-select_streams", "V:0", "-show_entries", "packet=pts_time,duration_time,flags", "-of", "json=compact=1", input], { timeoutMs: 120_000, maxStdout: 64 * 1024 * 1024 });
  if (r.timedOut || r.code !== 0) return false;
  try {
    let last = -Infinity;
    let open = false;
    for (const p of (JSON.parse(r.stdout.toString("utf8")) as { packets?: Array<{ pts_time?: string; duration_time?: string; flags?: string }> }).packets ?? []) {
      const at = Number(p.pts_time);
      if (at >= last && !p.flags?.includes("D")) { last = at; open = !(Number(p.duration_time) > 0); }
    }
    return open;
  } catch { return false; }
}

/** Probe, make proxy/audio/waveform, upload. All files live in a fresh temp dir that is always removed. */
export async function processMedia(req: RunRequest, storage: Storage, log: (m: string) => void = () => {}): Promise<RunResult> {
  if (!keyAllowed(req.prefix, req.originalKey)) return fail("probe_failed");
  const dir = await mkdtemp(join(tmpdir(), "rw-job-"));
  const t = LIMITS.ffmpegTimeoutSec * 1000;
  const report = progressReport(req, storage);
  try {
    const input = join(dir, "input");
    const fetched = await fetchOriginal(req, storage, input, log);
    if (fetched) return fail(fetched);
    report.at(10);

    const pr = await probe(input);
    if (!pr.ok) return fail(pr.error);
    if (req.kind === "audio") return await processMusic(req, pr.json, input, dir, storage, log, report);
    const p = parseProbe(pr.json);
    if (!p.ok) return fail(p.error);
    log(`probe ok ${p.info.width}x${p.info.height} claims ${p.info.durationMs}ms audio=${p.info.hasAudio}${p.info.hdr ? ` hdr=${p.info.hdr}` : ""}`);

    const chosen = await chooseAudio(input, pr.json, req.soundTrack);
    if (!chosen.ok) return fail(chosen.error);
    if (req.soundTrack !== undefined && !chosen.track) return fail("no_audio_stream");
    const sound = chosen.pick;
    const choices = trackChoices(pr.json);
    if (chosen.track && choices.length) {
      p.info.soundTracks = choices;
      p.info.soundUsed = chosen.track.index;
    }
    if (chosen.track) {
      p.info.audioCodec = chosen.track.codec;
      if (chosen.track.index > 0 || sound.fold) log(`sound from audio track ${chosen.track.index + 1}, ${chosen.track.channels} channels`);
    }

    const proxy = join(dir, "proxy.mp4");
    const soundFrom = chosen.source;
    const look: ProxyOptions = { ...sound, ...(soundFrom !== input ? { soundPath: soundFrom } : {}), size: { width: p.info.width, height: p.info.height }, hdr: p.info.hdr ?? null, matrix: p.info.hdr ? null : sourceMatrix(pr.json), holdLast: await lastFrameOpen(input) };
    const px = await encodeProxy(input, proxy, look, p.info.durationMs, report, [10, 70]);
    if (px.timedOut) return fail("timeout");
    if (px.code !== 0) { log(px.stderr.slice(-500)); return fail(encodeError(px.code, px.stderr)); }

    // The length is what actually decoded, not what the header said.
    const made = await probe(proxy);
    if (!made.ok) return fail(made.error);
    const measured = Math.round(Number((made.json as { format?: { duration?: string } }).format?.duration ?? NaN) * 1000);
    if (!Number.isFinite(measured) || measured < MIN_MS) return fail("not_video");
    if (measured > maxMs) return fail("too_long");
    const info = { ...p.info, durationMs: Math.min(measured, LIMITS.maxDurationSec * 1000) };
    const claimed = claimedMediaMs(pr.json, p.info.durationMs, chosen.track?.index ?? null);
    const warning: MediaWarning | null = fallsShort(claimed, measured) ? "cut_short" : isDamaged(`${chosen.stderr}\n${px.stderr}`) ? "damaged" : null;
    if (warning) {
      info.warning = warning;
      log(`warning ${warning}`);
    }

    // The clip is as long as its sound. A picture that stops first (a screen recording of a still screen) is made
    // again with its last frame held to the end, so the preview, face finding and exports all see the same thing.
    const short = pictureShortfall(made.json);
    if (short > SHORT_PICTURE_SEC) {
      log(`picture ends ${short.toFixed(1)}s early: holding its last frame`);
      const again = await encodeProxy(input, proxy, { ...look, holdSec: short }, measured, report, [70, 80]);
      if (again.timedOut) return fail("timeout");
      if (again.code !== 0) { log(again.stderr.slice(-500)); return fail("ffmpeg_failed"); }
    }
    report.at(80);

    let audioKey: string | null = null;
    let waveformKey: string | null = null;
    const audio = join(dir, "audio.m4a");
    let peaks: number[] | null = null;
    if (info.hasAudio) {
      const w = await pcm(soundFrom, sound);
      if (!w.ok) return fail(w.error);
      if (w.bytes.length === 0) {
        // A chosen track with nothing in it: say so and leave the clip as it was.
        if (req.soundTrack !== undefined) return fail("no_audio_stream");
        // A sound track with nothing in it is no sound: nothing to draw, to play or to pay to transcribe.
        info.hasAudio = false;
        info.audioCodec = null;
      } else {
        const ax = await run("ffmpeg", audioArgs(soundFrom, audio, sound, measured), { timeoutMs: t });
        if (ax.timedOut) return fail("timeout");
        if (ax.code !== 0) { log(ax.stderr.slice(-500)); return fail(encodeError(ax.code, ax.stderr)); }
        peaks = pcmToPeaks(w.bytes);
      }
    }
    report.at(90);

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
    await report.done();
    await rm(dir, { recursive: true, force: true });
  }
}

/** Session 13: a music file. No proxy: a playable stereo copy for the preview and a waveform, both under the asset's prefix. */
async function processMusic(req: RunRequest, probed: unknown, input: string, dir: string, storage: Storage, log: (m: string) => void, report: Report): Promise<RunResult> {
  const p = parseAudioProbe(probed);
  if (!p.ok) return fail(p.error);
  const t = LIMITS.ffmpegTimeoutSec * 1000;
  const audio = join(dir, "audio.m4a");
  const track = usableTracks(probed)[0] ?? null;
  const read = await steadySound(input, pickOf(track), t);
  if (!read.ok) return fail(read.error === "timeout" ? "timeout" : encodeError(read.code, read.stderr));
  const { source, pick: sound } = read;
  const ax = await run("ffmpeg", musicPreviewArgs(source, audio, sound), { timeoutMs: t });
  if (ax.timedOut) return fail("timeout");
  if (ax.code !== 0) { log(ax.stderr.slice(-500)); return fail(encodeError(ax.code, ax.stderr)); }
  report.at(60);
  const w = await pcm(source, sound);
  if (!w.ok) return fail(w.error);
  report.at(90);
  const measured = Math.round((w.bytes.length / 2 / WAVEFORM_RATE) * 1000);
  if (measured === 0) return fail("no_audio_stream");
  // Music has its own, much shorter limit than a recording.
  if (measured > AUDIO_LIMITS.maxDurationSec * 1000 + DURATION_TOLERANCE_MS) return fail("too_long");
  const info = { ...p.info, durationMs: Math.min(measured, AUDIO_LIMITS.maxDurationSec * 1000) };
  const cut = await soundFileCut(input, probed, (await stat(input)).size, measured, track?.index ?? 0);
  if (cut || isDamaged(`${read.stderr}\n${ax.stderr}`)) {
    info.warning = cut ? "cut_short" : "damaged";
    log(`warning ${info.warning}`);
  }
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
