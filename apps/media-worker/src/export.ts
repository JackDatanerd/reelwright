import { spawn } from "node:child_process";
import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPORT_LIMITS, MUSIC_CURVE_HZ, SFX_MAX_FILE_MS, SFX_MAX_MS, SFX_RATE, builtinSound, msToSample, sfxMarkMs, sfxTrack, brollRuns, frameSchedule, fxAt, isStill, parseExportPlan, planAssetIds, planSfxAssetIds, sampleMusicGain, speedPieces, unwarp, warp, type ExportPlan, type FrameSchedule, type SfxVoice, type SpeedKey } from "@reelwright/core";
import { TEMPLATES } from "@reelwright/templates";
import {
  AUDIO_RATE, FONT_UPLOAD, isFontFile, LIMITS, SOURCE_FORMATS, TARGET_LUFS, TARGET_PEAK_DB, batchStarts, chunkArgs, chunkFilterGraph, denoiseProbeArgs, endCardArgs, ffprobeArgs, isUuid, keyAllowed, keys, loudnessMeasureArgs, mixArgs, musicMixArgs, muxArgs, parseAudioProbe, parseDenoiseDelay, parseLoudness, parseProbe, holdFrame, type PictureHold, onePassArgs, pcmArgs, plainKey, sfxMixArgs, sourceMatrix, stretch, type SoundPick,
  type ExportRequest, type ExportRunResult, type FrameSize, type HdrTransfer, type ExportSegmentInput, type Loudness, type MixInput, type SegmentFx, type SourceMatrix,
} from "@reelwright/media";
import { captionFrames, drawFrame, endCardFrame, registerFonts, registerUserFont } from "@reelwright/renderer/node";
import { chooseAudio, pickOf, usableTracks } from "./audio";
import { run } from "./exec";
import { steadySound } from "./steady";
import type { Storage } from "./storage";

/** The app's check passes a peak this far above the target (core's loudnessCheck). */
const PEAK_SLACK_DB = 0.1;
const PEAK_RETRIES = 3;

const fail = (error: Extract<ExportRunResult, { ok: false }>["error"]): ExportRunResult => ({ ok: false, error });

/** Cheap shape check on the request. The gate is what really limits the container; this just refuses nonsense early. */
export function checkExportRequest(r: ExportRequest): boolean {
  if (typeof r !== "object" || r === null) return false;
  if (!isUuid(r.exportId) || typeof r.prefix !== "string" || typeof r.planKey !== "string") return false;
  if (!r.prefix.startsWith("u/") || !r.prefix.endsWith("/exports/" + r.exportId + "/")) return false;
  if (r.planKey !== keys.exportPlan(r.prefix) || !keyAllowed(r.prefix, r.planKey)) return false;
  if (!Array.isArray(r.inputs) || r.inputs.length === 0 || r.inputs.length > LIMITS.maxAssetsPerProject) return false;
  const seen = new Set<string>();
  for (const i of r.inputs) {
    if (typeof i !== "object" || i === null || typeof i.assetId !== "string" || typeof i.key !== "string") return false;
    if (seen.has(i.assetId) || !plainKey(i.key)) return false;
    if (i.soundTrack !== undefined && !(Number.isInteger(i.soundTrack) && i.soundTrack >= 0 && i.soundTrack < 64)) return false;
    seen.add(i.assetId);
  }
  if (r.fonts !== undefined) {
    if (!Array.isArray(r.fonts) || r.fonts.length > FONT_UPLOAD.maxPerUser) return false;
    for (const f of r.fonts) if (typeof f !== "object" || f === null || !isUuid(f.id) || typeof f.key !== "string" || !plainKey(f.key)) return false;
  }
  return true;
}

/** Feed raw RGBA caption frames to FFmpeg's stdin, one buffer per frame, waiting when the pipe is full. */
async function feed(child: ReturnType<typeof spawn>, frames: Iterable<{ rgba: Uint8ClampedArray }>): Promise<void> {
  const stdin = child.stdin!;
  let broken = false;
  stdin.on("error", () => { broken = true; }); // FFmpeg exited early: the exit code tells why
  for (const f of frames) {
    if (broken || stdin.destroyed) break;
    const ok = stdin.write(Buffer.from(f.rgba.buffer, f.rgba.byteOffset, f.rgba.byteLength));
    if (!ok) await new Promise<void>((res) => { const done = () => { stdin.off("drain", done); stdin.off("close", done); res(); }; stdin.once("drain", done); stdin.once("close", done); });
  }
  if (!stdin.destroyed) stdin.end();
}

type Code = number | "timeout" | "spawn";

/** One FFmpeg run, killed at `deadline`. `frames`, when given, are written to its stdin. */
function ffmpeg(args: string[], deadline: number, log: (m: string) => void, frames?: Iterable<{ rgba: Uint8ClampedArray }>): Promise<{ code: Code; stderr: string }> {
  return new Promise((resolve) => {
    const left = deadline - Date.now();
    if (left <= 0) { resolve({ code: "timeout", stderr: "" }); return; }
    const child = spawn("ffmpeg", args, { shell: false, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" }, stdio: [frames ? "pipe" : "ignore", "ignore", "pipe"] });
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, left);
    child.stderr!.on("data", (d: Buffer) => { err = (err + d.toString("utf8")).slice(-8000); });
    child.on("error", () => { clearTimeout(timer); resolve({ code: "spawn", stderr: err }); });
    child.on("close", (c) => { clearTimeout(timer); if (c !== 0) log(err.slice(-800)); resolve({ code: timedOut ? "timeout" : (c ?? -1), stderr: err }); });
    if (frames) feed(child, frames).catch((e) => { log(`feed error ${(e as Error).message}`); child.kill("SIGKILL"); });
  });
}

/**
 * Session 22: write `frames` frames of stereo sound to `output`, following the speed curve. Output frame 0 is `leadMs`
 * before the piece's start on the timeline. Returns false when the deadline passed.
 */
async function stretchSound(input: string, inputStartMs: number, output: string, o: { keys: SpeedKey[]; srcStartMs: number; leadMs: number; frames: number; deadline: number }): Promise<boolean> {
  const from = openSync(input, "r");
  const to = openSync(output, "w");
  try {
    const length = Math.floor(fstatSync(from).size / 8);
    const read = (at: number, count: number): Float32Array => {
      const x = new Float32Array(count * 2);
      const a = Math.max(0, at);
      const b = Math.min(length, at + count);
      if (b > a) readSync(from, new Uint8Array(x.buffer, (a - at) * 8, (b - a) * 8), 0, (b - a) * 8, a * 8);
      return x;
    };
    const perMs = AUDIO_RATE / 1000;
    const base = Math.round(warp(o.keys, o.srcStartMs));
    const sourceAt = (n: number): number => (unwarp(o.keys, base - o.leadMs + n / perMs) - inputStartMs) * perMs;
    let pieces = 0;
    for (const piece of stretch({ read }, 2, o.frames, sourceAt)) {
      writeSync(to, new Uint8Array(piece.buffer, piece.byteOffset, piece.byteLength));
      // This is plain computing: let the server breathe now and then.
      if (++pieces % 200 === 0) {
        if (Date.now() > o.deadline) return false;
        await new Promise<void>((r) => setImmediate(r));
      }
    }
    return true;
  } finally {
    closeSync(from);
    closeSync(to);
  }
}

/** Session 23: each effect's samples (built in, or decoded from the upload) and the sample its mark falls on. */
async function sfxVoices(plan: ExportPlan, schedule: FrameSchedule, paths: ReadonlyMap<string, { path: string; sound: SoundPick }>, dir: string, deadline: number, log: (m: string) => void): Promise<SfxVoice[] | { code: Code | "too_long" }> {
  const decoded = new Map<string, Float32Array>();
  let n = 0;
  // The length is measured by decoding: an mp3's header can guess several times too long (or short).
  const bytesOf = (ms: number): number => Math.round((ms * SFX_RATE) / 1000) * 8;
  for (const [id, { path, sound }] of paths) {
    const pcm = join(dir, `sfx-in-${n++}.f32`);
    const r = await ffmpeg(pcmArgs(path, pcm, { ...sound, startMs: 0, durationMs: SFX_MAX_FILE_MS + 500 }), deadline, log);
    if (r.code !== 0) return { code: r.code };
    const b = await readFile(pcm);
    if (b.length > bytesOf(SFX_MAX_FILE_MS)) return { code: "too_long" };
    const bytes = Math.min(b.length - (b.length % 8), bytesOf(SFX_MAX_MS));
    decoded.set(id, new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + bytes)));
  }
  return (plan.sfx ?? []).map((s) => ({
    samples: s.builtin ? builtinSound(s.builtin) : decoded.get(s.assetId!)!,
    channels: s.builtin ? 1 as const : 2 as const,
    mark: Math.round((sfxMarkMs(plan, schedule, s) * SFX_RATE) / 1000),
    hitMs: s.hitMs,
    gainDb: s.gainDb,
  }));
}

/** The effects track, one second at a time (a long video would not fit in memory comfortably). */
function writeSfxTrack(output: string, voices: readonly SfxVoice[], total: number): void {
  const fd = openSync(output, "w");
  try {
    for (let at = 0; at < total; at += SFX_RATE) {
      const block = sfxTrack(voices, at, Math.min(SFX_RATE, total - at), total);
      writeSync(fd, new Uint8Array(block.buffer, block.byteOffset, block.byteLength));
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * When each frame of a file's picture appears, from its packets (ms from the start of the file, rising). A header's
 * duration cannot say how far the picture goes (a browser recording has none, and it can be wrong), and a variable-rate
 * picture can only be cut correctly knowing where its frames are.
 */
async function pictureTimes(path: string, stream: "V:0" | `a:${number}` = "V:0"): Promise<Float64Array | null> {
  const r = await run("ffprobe", ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", SOURCE_FORMATS, "-select_streams", stream, "-show_entries", "packet=pts_time,flags:format=start_time", "-of", "json=compact=1", path], { timeoutMs: 120_000, maxStdout: 32 * 1024 * 1024 });
  if (r.timedOut || r.code !== 0) return null;
  try {
    const j = JSON.parse(r.stdout.toString("utf8")) as { packets?: Array<{ pts_time?: string; flags?: string }>; format?: { start_time?: string } };
    const from = Number(j.format?.start_time ?? 0) || 0;
    const times = Float64Array.from(// A packet marked "discard" (outside an MP4's edit list) is never shown: a cut opened on it gets no picture.
    (j.packets ?? []).filter((p) => !p.flags?.includes("D")).map((p) => (Number(p.pts_time) - from) * 1000).filter(Number.isFinite));
    return times.length ? times.sort() : null;
  } catch { return null; }
}

/** A piece that runs this far past the last frame's start needs that frame held (the graph's own padding covers less). */
const PAST_PICTURE_MS = 300;
/** Sound going on this far past the last frame's start means the picture ends before the sound does. */
const SOUND_PAST_PICTURE_MS = 400;

/**
 * A voice piece whose picture ends before the piece does (a recording whose screen stopped changing, say): the clip is
 * as long as its sound, so the last frame stays up for the rest, as it does in the preview. `openMs` is where the input
 * is opened. A piece that starts on the last frame needs it too: one frame alone does not survive the graph.
 */
function voiceHold(times: Float64Array, openMs: number, srcStartMs: number, srcEndMs: number): PictureHold | undefined {
  const last = times[times.length - 1]!;
  if (srcEndMs <= last + PAST_PICTURE_MS && srcStartMs < last - 100) return undefined;
  return { lastMs: last - openMs, forMs: Math.max(0, srcEndMs - openMs) + 1000 };
}

/**
 * The same for B-roll, but only as far as its file goes: past the END of the file the voice's picture comes back, past
 * the end of its picture while its (muted) sound goes on the last frame stays, as the preview shows it.
 */
function brollHold(times: Float64Array, soundEndMs: number, openMs: number, srcStartMs: number, lengthMs: number): PictureHold | undefined {
  const last = times[times.length - 1]!;
  if (soundEndMs <= last + SOUND_PAST_PICTURE_MS) return undefined;
  if (srcStartMs + lengthMs <= last + PAST_PICTURE_MS && srcStartMs < last - 100) return undefined;
  return { lastMs: last - openMs, forMs: Math.min(srcStartMs + lengthMs + 1000, soundEndMs) - openMs };
}

/** How many frames a rendered piece of picture really holds; null when that cannot be read. */
async function frameCount(path: string): Promise<number | null> {
  const r = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames", "-of", "csv=p=0", path], { timeoutMs: 60_000, maxStdout: 1 << 16 });
  const n = Number(r.stdout.toString("utf8").trim().split(/[,\n]/)[0]);
  return r.code === 0 && Number.isInteger(n) ? n : null;
}

/**
 * Render one export: read the plan and the originals through the gate, draw the caption layer with the shared
 * renderer, let FFmpeg cut, concatenate, overlay and encode, then upload the one video.
 */
export async function exportVideo(req: ExportRequest, storage: Storage, opts: { fontDir: string; log?: (m: string) => void }): Promise<ExportRunResult> {
  const log = opts.log ?? (() => {});
  // For the person watching. A report that cannot be written never fails the render.
  const progress = async (percent: number) => {
    try { await storage.uploadBytes(keys.exportProgress(req.prefix), new TextEncoder().encode(JSON.stringify({ percent: Math.min(99, Math.floor(percent)) })), "application/json"); } catch { /* only a report */ }
  };
  if (!checkExportRequest(req)) return fail("plan_invalid");
  const dir = await mkdtemp(join(tmpdir(), "rw-export-"));
  try {
    // 1) The plan.
    const planFile = join(dir, "plan.json");
    try { await storage.download(req.planKey, planFile); } catch { return fail("plan_missing"); }
    if ((await stat(planFile)).size > EXPORT_LIMITS.maxPlanBytes) return fail("plan_invalid");
    let raw: unknown;
    try { raw = JSON.parse(await readFile(planFile, "utf8")); } catch { return fail("plan_invalid"); }
    const parsed = parseExportPlan(raw);
    if (!parsed.ok) { log(`plan rejected: ${parsed.reason}`); return fail("plan_invalid"); }
    const plan = parsed.plan;
    const keyOf = new Map(req.inputs.map((i) => [i.assetId, i.key]));
    const trackOf = new Map(req.inputs.map((i) => [i.assetId, i.soundTrack]));
    if (!planAssetIds(plan).every((id) => keyOf.has(id))) return fail("plan_invalid");

    // Uploaded fonts, checked again before the text engine reads them. The captions are never drawn in another font.
    for (const f of req.fonts ?? []) {
      const path = join(dir, `font-${f.id}`);
      try { await storage.download(f.key, path); } catch { return fail("input_failed"); }
      if ((await stat(path)).size > FONT_UPLOAD.maxBytes || !isFontFile(await readFile(path))) return fail("font_failed");
      if (!registerUserFont(path, f.id)) return fail("font_failed");
    }

    // 2) The originals this plan reads, each fetched and probed once.
    const local = new Map<string, { path: string; size: FrameSize; hasAudio: boolean; mono: boolean; pick: SoundPick; hdr: HdrTransfer | null; matrix: SourceMatrix | null; times: Float64Array; soundEndMs: number; soundPath?: string }>();
    let n = 0;
    // The music file is not a clip: it must not be one of the segments' assets, and it is probed as audio.
    const musicId = plan.music?.assetId ?? null;
    if (musicId !== null && [...plan.segments, ...(plan.broll ?? [])].some((s) => s.assetId === musicId)) return fail("plan_invalid");
    let musicPath: string | null = null;
    let musicSound: SoundPick = {};
    // Session 23: uploaded sound effects are sound files too.
    const sfxIds = new Set(planSfxAssetIds(plan));
    const sfxPaths = new Map<string, { path: string; sound: SoundPick }>();
    for (const id of planAssetIds(plan)) {
      const path = join(dir, `in-${n++}`);
      try { await storage.download(keyOf.get(id)!, path); } catch { return fail("input_failed"); }
      const pr = await run("ffprobe", ffprobeArgs(path), { timeoutMs: 60_000, maxStdout: 4 * 1024 * 1024 });
      if (pr.timedOut || pr.code !== 0) return fail("input_failed");
      let json: unknown;
      try { json = JSON.parse(pr.stdout.toString("utf8")); } catch { return fail("input_failed"); }
      if (id === musicId || sfxIds.has(id)) {
        const sound = parseAudioProbe(json);
        if (!sound.ok) return fail("input_failed");
        const read = await steadySound(path, pickOf(usableTracks(json)[0] ?? null), LIMITS.ffmpegTimeoutSec * 1000);
        if (!read.ok) return fail(read.error);
        const { source, pick } = read;
        if (id === musicId) {
          musicPath = source;
          musicSound = pick;
          // A repeating AAC file is decoded once first: looped as it is, each round comes in a few ms late.
          const format = (json as { format?: { format_name?: string; duration?: string } }).format;
          const seconds = Number(format?.duration);
          if (plan.music?.loop && format?.format_name?.split(",").includes("mov") && seconds > 0) {
            const once = `${path}.once.wav`;
            const r = await run("ffmpeg", onePassArgs(source, once, seconds, pick), { timeoutMs: LIMITS.ffmpegTimeoutSec * 1000 });
            if (r.timedOut || r.code !== 0) return fail(r.timedOut ? "timeout" : "ffmpeg_failed");
            musicPath = once;
            musicSound = { ...pick, audioIndex: 0 };
          }
        }
        if (sfxIds.has(id)) sfxPaths.set(id, { path: source, sound: pick });
        continue;
      }
      const info = parseProbe(json);
      if (!info.ok) return fail("input_failed");
      const times = await pictureTimes(path);
      if (times === null) return fail("input_failed");
      // The same choice the upload made, so the export has the sound the preview had.
      const chosen = await chooseAudio(path, json, trackOf.get(id));
      if (!chosen.ok) return fail(chosen.error);
      if (trackOf.get(id) !== undefined && !chosen.track) return fail("input_failed");
      const pick = chosen.pick;
      // Only B-roll needs to know how far its file's sound goes (see `brollHold`).
      const sound = info.info.hasAudio && (plan.broll ?? []).some((b) => b.assetId === id) ? await pictureTimes(path, `a:${chosen.track?.index ?? 0}`) : null;
      local.set(id, { size: { width: info.info.width, height: info.info.height }, mono: pick.mono === true, ...(chosen.source !== path ? { soundPath: chosen.source } : {}), pick, soundEndMs: sound ? sound[sound.length - 1]! : 0, path, hasAudio: info.info.hasAudio, hdr: info.info.hdr ?? null, matrix: info.info.hdr ? null : sourceMatrix(json), times });
    }

    await progress(10);
    // 3) Fonts, then the graph.
    try { registerFonts(opts.fontDir); } catch (e) { log((e as Error).message); return fail("font_failed"); }
    const schedule = frameSchedule(plan);
    const segs: ExportSegmentInput[] = plan.segments.map((s, i) => {
      const l = local.get(s.assetId)!;
      const frames = schedule.segmentFrames[i]!;
      // Session 20: each output frame asks the same function the preview asks, at that frame's time on the timeline.
      const fx: SegmentFx[] = [];
      if (plan.fx) {
        for (let k = 0; k < frames; k++) {
          const now = fxAt(plan.fx, schedule.planTimeMs(schedule.segmentFirstFrame[i]! + k));
          if (!isStill(now)) fx.push({ frame: k, ...now });
        }
      }
      // Session 21: B-roll on this segment's frames. Past the end of its file there is nothing to lay over.
      const broll = brollRuns(plan.broll ?? [], frames, (k) => schedule.planTimeMs(schedule.segmentFirstFrame[i]! + k))
        .filter((r) => { const b = local.get(r.assetId)!; const last = b.times[b.times.length - 1]!; return r.srcStart <= (b.soundEndMs > last + SOUND_PAST_PICTURE_MS ? b.soundEndMs : last); })
        .map((r) => {
          const b = local.get(r.assetId)!;
          const open = holdFrame(b.times, r.srcStart);
          const hold = brollHold(b.times, b.soundEndMs, r.srcStart - open, r.srcStart, ((r.to - r.from) * 1000) / plan.fps);
          return { path: b.path, size: b.size, from: r.from, to: r.to, srcStartMs: r.srcStart, preMs: open, ...(hold ? { hold } : {}), ...(r.fit ? { fit: true } : {}), ...(b.hdr ? { hdr: b.hdr } : {}), ...(b.matrix ? { matrix: b.matrix } : {}) };
        });
      // The input already opens `lead` early; only a frame that began before that needs an earlier opening.
      const lead = s.speed ? 0 : s.lead;
      const preMs = Math.max(0, holdFrame(l.times, s.srcStart) - lead);
      const hold = voiceHold(l.times, s.srcStart - lead - preMs, s.srcStart, Math.max(s.srcEnd, s.srcStart + (frames * 1000) / plan.fps));
      return { ...(l.hdr ? { hdr: l.hdr } : {}), ...(l.matrix ? { matrix: l.matrix } : {}), preMs, ...(hold ? { hold } : {}), path: l.path, size: l.size, ...(l.soundPath ? { soundPath: l.soundPath } : {}), hasAudio: l.hasAudio, ...(l.mono ? { mono: true } : {}), ...(l.pick.audioIndex ? { audioIndex: l.pick.audioIndex } : {}), ...(l.pick.fold ? { fold: l.pick.fold } : {}), srcStartMs: s.srcStart, leadMs: s.lead, tailMs: s.tail, frames, ...(s.crop ? { crop: s.crop } : {}), ...(fx.length ? { fx } : {}), ...(broll.length ? { broll } : {}) };
    });
    const shape = { width: plan.width, height: plan.height, fps: plan.fps };
    const output = join(dir, "export.mp4");
    const deadline = Date.now() + LIMITS.ffmpegTimeoutSec * 1000;
    const failed = (code: Code) => fail(code === "timeout" ? "timeout" : "ffmpeg_failed");

    // Session 22: the sound of each sped piece is stretched to its new length before the graph reads it.
    for (let i = 0; i < segs.length; i++) {
      const s = plan.segments[i]!;
      const seg = segs[i]!;
      if (!s.speed) continue;
      seg.speed = { pieces: speedPieces(s.speed), srcEndMs: s.srcEnd };
      if (!seg.hasAudio) continue;
      const perMs = AUDIO_RATE / 1000;
      const bodyMs = (seg.frames * 1000) / plan.fps;
      const base = Math.round(warp(s.speed, s.srcStart));
      const startMs = Math.max(0, Math.floor(unwarp(s.speed, base - s.lead)) - 50);
      const durationMs = Math.ceil(unwarp(s.speed, base + bodyMs + s.tail)) + 100 - startMs;
      const pcm = join(dir, "piece.f32");
      const sound = join(dir, `sound-${i}.f32`);
      const r = await ffmpeg(pcmArgs(seg.soundPath ?? seg.path, pcm, { startMs, durationMs, audioIndex: seg.audioIndex, fold: seg.fold, ...(seg.mono ? { mono: true } : {}) }), deadline, log);
      if (r.code !== 0) return failed(r.code);
      const frames = Math.round(s.lead * perMs) + Math.round(bodyMs * perMs) + Math.round(s.tail * perMs);
      if (!(await stretchSound(pcm, startMs, sound, { keys: s.speed, srcStartMs: s.srcStart, leadMs: s.lead, frames, deadline }))) return fail("timeout");
      await rm(pcm, { force: true });
      seg.speed.sound = sound;
    }

    // 4) Render in batches; each gets its caption frames on stdin.
    const videos: string[] = [];
    const sounds: MixInput[] = [];
    const starts = batchStarts(segs);
    for (let n = 0; n < starts.length; n++) {
      const at = starts[n]!;
      const batch = segs.slice(at, starts[n + 1] ?? segs.length);
      const first = schedule.segmentFirstFrame[at]!;
      const count = batch.reduce((sum, s) => sum + s.frames, 0);
      const name = `chunk-${videos.length}`;
      const graphPath = join(dir, `${name}.txt`);
      const video = join(dir, `${name}.mp4`);
      const sound = join(dir, `${name}.wav`);
      await writeFile(graphPath, chunkFilterGraph(batch, shape));
      const frames = captionFrames({ captions: plan.captions, captionStyle: plan.captionStyle, ...(plan.titles ? { titles: plan.titles } : {}), size: shape, fps: plan.fps, frames: count, timeOf: (k) => schedule.planTimeMs(first + k) });
      const r = await ffmpeg(chunkArgs(batch, graphPath, video, sound, { ...shape, frames: count }), deadline, log, frames);
      if (r.code !== 0) return failed(r.code);
      // FFmpeg also succeeds when a piece came out short, which would shift every later picture against its sound.
      const got = await frameCount(video);
      if (got !== count) { log(`${name}: ${got ?? "unknown"} frames, wanted ${count}`); return fail("ffmpeg_failed"); }
      videos.push(video);
      await progress(10 + (75 * (first + count)) / Math.max(1, schedule.frames));
      sounds.push({ path: sound, leadMs: batch[0]!.leadMs, tailMs: batch[batch.length - 1]!.tailMs });
    }

    // Session 27: the end card is one more piece of picture. The voice track ends before it and is padded with silence;
    // music plays on under it and fades out at the new end, because everything below works to `totalMs`.
    const cardFrames = plan.endCard ? Math.round((plan.endCard.ms * plan.fps) / 1000) : 0;
    if (plan.endCard) {
      let rgba: Uint8ClampedArray;
      try { rgba = await endCardFrame(plan.endCard, shape); } catch (e) { log(`end card: ${(e as Error).message}`); return fail("plan_invalid"); }
      const video = join(dir, "end-card.mp4");
      const r = await ffmpeg(endCardArgs(video, { ...shape, frames: cardFrames }), deadline, log, [{ rgba }]);
      if (r.code !== 0) return failed(r.code);
      videos.push(video);
    }
    const allFrames = schedule.frames + cardFrames;

    // 5) One sound track, measured for loudness, then added to the joined pictures.
    const totalMs = (allFrames * 1000) / plan.fps;
    const mix = join(dir, "mix.wav");
    let denoiseDelay: number | null = null;
    if (plan.audio?.denoise === true) {
      const probe = await run("ffmpeg", denoiseProbeArgs(), { timeoutMs: 60_000, maxStdout: 1 << 20 });
      if (probe.code !== 0) return fail("ffmpeg_failed");
      denoiseDelay = parseDenoiseDelay(probe.stdout);
      if (denoiseDelay === null) return fail("ffmpeg_failed"); // never ship sound that may be out of step with the picture
    }
    const mixed = await ffmpeg(mixArgs(sounds, mix, { totalMs, denoiseDelay }), deadline, log);
    if (mixed.code !== 0) return failed(mixed.code);
    // Session 13: music goes under the finished voice (after noise reduction, which is for the voice only) and BEFORE
    // loudness, so the measured level is that of what people hear.
    let final = mix;
    await progress(88);
    if (plan.music && musicPath) {
      const curveFile = join(dir, "music-curve.f32");
      const curve = sampleMusicGain(plan.music.blocks, plan.music, totalMs);
      await writeFile(curveFile, Buffer.from(curve.buffer, curve.byteOffset, curve.byteLength));
      final = join(dir, "mix-music.wav");
      const withMusic = await ffmpeg(musicMixArgs(mix, musicPath, curveFile, final, { totalMs, curveHz: MUSIC_CURVE_HZ, startMs: plan.music.startMs, loop: plan.music.loop, ...musicSound }), deadline, log);
      if (withMusic.code !== 0) return failed(withMusic.code);
    }
    // Session 23: sound effects go on top of voice and music (never ducked), also BEFORE loudness.
    if (plan.sfx?.length) {
      const voices = await sfxVoices(plan, schedule, sfxPaths, dir, deadline, log);
      if (!Array.isArray(voices)) return voices.code === "too_long" ? fail("input_failed") : failed(voices.code);
      const track = join(dir, "sfx.f32");
      writeSfxTrack(track, voices, msToSample(totalMs));
      const out = join(dir, "mix-sfx.wav");
      const withSfx = await ffmpeg(sfxMixArgs(final, track, out, { totalMs }), deadline, log);
      if (withSfx.code !== 0) return failed(withSfx.code);
      final = out;
    }
    let loudness: Loudness | null = null;
    if (plan.audio?.loudness === true) {
      const measured = await ffmpeg(loudnessMeasureArgs(final), deadline, log);
      if (measured.code !== 0) return failed(measured.code);
      loudness = parseLoudness(measured.stderr);
    }
    const list = join(dir, "videos.txt");
    await writeFile(list, videos.map((v) => `file '${v}'\n`).join(""));
    // loudnorm aims its peak at the target, but encoding to AAC can push it back over. So the FINISHED file is measured,
    // and while it peaks above the limit the sound is encoded again under a lower ceiling (the picture is only copied).
    let ceilingDb: number | undefined;
    // With levelling off the person's own level is left alone. Music and effects laid on top of it are another matter:
    // the sum can pass full scale, so it is held under the same limit.
    const added = final !== mix;
    let measuredOutput: Loudness | null = null;
    // Whether the finished file was measured at all: a failed measurement says nothing about silence.
    let measured = false;
    for (let attempt = 0; ; attempt++) {
      const muxed = await ffmpeg(muxArgs(list, final, output, { totalMs, loudness, ...(ceilingDb === undefined ? {} : { ceilingDb }) }), deadline, log);
      if (muxed.code !== 0) return failed(muxed.code);
      const m = await ffmpeg(loudnessMeasureArgs(output), deadline, log);
      measured = m.code === 0 && m.stderr.includes('"input_i"');
      measuredOutput = measured ? parseLoudness(m.stderr) : null;
      const over = (loudness || added) && measuredOutput ? measuredOutput.tp - TARGET_PEAK_DB : 0;
      if (over <= PEAK_SLACK_DB || attempt === PEAK_RETRIES) break;
      // After levelling the peak is only just over, so the ceiling drops by what is left. Without it the peak can be far
      // over: the limiter starts just under the limit, not that far under it, which would squash the whole sound.
      ceilingDb = !loudness && ceilingDb === undefined ? TARGET_PEAK_DB - 0.3 : (ceilingDb ?? TARGET_PEAK_DB) - over - 0.3;
    }

    await progress(95);
    // 6) Upload the video.
    let bytes: number;
    try { bytes = (await stat(output)).size; } catch { return fail("ffmpeg_failed"); }
    if (bytes === 0) return fail("ffmpeg_failed");
    const videoKey = keys.exportVideo(req.prefix);
    try { await storage.upload(videoKey, output, "video/mp4"); } catch (e) { log(`upload error ${(e as Error).message}`); return fail("output_failed"); }
    // Session 16: keep the FINISHED file's numbers (not the mix before it) next to it. Information only: if they cannot
    // be stored the export is still good, so it never fails the export.
    try {
      const l = measuredOutput;
      const report = l === null
        ? { v: 1, silent: true }
        : { v: 1, silent: false, integratedLufs: l.i, truePeakDb: l.tp, lra: l.lra, targetLufs: TARGET_LUFS, targetPeakDb: TARGET_PEAK_DB };
      if (measured) await storage.uploadBytes(keys.exportLoudness(req.prefix), new TextEncoder().encode(JSON.stringify(report)), "application/json");
      else log("loudness report skipped: the finished file could not be measured");
    } catch (e) { log(`loudness report skipped: ${(e as Error).message}`); }
    return { ok: true, info: { durationMs: Math.round(totalMs), frames: allFrames, bytes }, outputs: { videoKey } };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * What the image must be able to do to render an export, checked without any storage: the native canvas loads, the
 * bundled fonts register and draw, and FFmpeg has the encoder and filter we use. Served at GET /selftest so CI and a
 * deploy can prove the built image, which cannot be built in the chat sandbox.
 */
export async function exportSelfTest(fontDir: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  try { registerFonts(fontDir); } catch (e) { return { ok: false, reason: `fonts: ${(e as Error).message}` }; }
  const caption = { start: 0, end: 1000, words: [{ text: "Self", start: 0, end: 500 }, { text: "test", start: 500, end: 1000 }] };
  for (const { id: templateId } of TEMPLATES) {
    const f = drawFrame([caption], { templateId }, 700);
    let solid = 0;
    for (let i = 3; i < f.rgba.length; i += 4) if (f.rgba[i]! > 128) solid++;
    if (solid < 500) return { ok: false, reason: `canvas drew nothing for ${templateId}` };
  }
  const enc = await run("ffmpeg", ["-hide_banner", "-encoders"], { timeoutMs: 20_000, maxStdout: 1 << 20 });
  const text = enc.stdout.toString("utf8");
  if (!/libx264/.test(text) || !/\baac\b/.test(text)) return { ok: false, reason: "ffmpeg lacks libx264 or aac" };
  const flt = await run("ffmpeg", ["-hide_banner", "-filters"], { timeoutMs: 20_000, maxStdout: 1 << 20 });
  const ft = flt.stdout.toString("utf8");
  for (const f of ["overlay", "concat", "scale", "pad", "fps", "tpad", "aresample", "anullsrc", "acrossfade", "afftdn", "loudnorm", "alimiter", "colormatrix", "amix", "amultiply", "pan", "perspective", "gblur", "eq", "setpts", "zscale", "tonemap"]) if (!new RegExp(`\\b${f}\\b`).test(ft)) return { ok: false, reason: `ffmpeg lacks the ${f} filter` };
  return renderSelfTest(fontDir);
}

/**
 * A real, tiny export through the real exporter. Having a filter is not the same as the graphs working: FFmpeg 5.1 had
 * every filter and still failed exports at the last step. An HDR and a BT.601 source, a caption, an effect, noise
 * reduction and loudness on a steady tone (which sends loudnorm into the mode that failed).
 */
async function renderSelfTest(fontDir: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const dir = await mkdtemp(join(tmpdir(), "rw-selftest-"));
  try {
    const sources = [["sdr", "setparams=colorspace=smpte170m"], ["hdr", "setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc"]] as const;
    const files = new Map<string, string>();
    for (const [id, tags] of sources) {
      const file = join(dir, `${id}.mp4`);
      const made = await run("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30:duration=1", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-vf", `${tags},format=yuv420p`, "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", file], { timeoutMs: 30_000 });
      if (made.code !== 0) return { ok: false, reason: "ffmpeg could not make a test source" };
      files.set(id, file);
    }
    const exportId = "00000000-0000-4000-8000-000000000000";
    const prefix = `u/${exportId}/p/${exportId}/exports/${exportId}/`;
    const plan: ExportPlan = {
      planVersion: 1, width: 1080, height: 1920, fps: 30, durationMs: 1600,
      segments: sources.map(([id]) => ({ assetId: id, srcStart: 100, srcEnd: 900, lead: 0, tail: 0 })),
      captions: [{ start: 0, end: 1600, words: [{ text: "Self", start: 0, end: 800 }, { text: "test", start: 800, end: 1600 }] }],
      captionStyle: {}, audio: { loudness: true, denoise: true }, fx: [{ start: 0, end: 800, punch: true }],
    };
    let video = 0;
    const storage: Storage = {
      async download(key, dest) {
        if (key === keys.exportPlan(prefix)) await writeFile(dest, JSON.stringify(plan));
        else await copyFile(files.get(key.slice(prefix.length))!, dest);
      },
      async upload(_key, src) { video = (await stat(src)).size; },
      async uploadBytes() {},
    };
    let last = "";
    const out = await exportVideo({ exportId, prefix, planKey: keys.exportPlan(prefix), inputs: sources.map(([id]) => ({ assetId: id, key: `${prefix}${id}` })) }, storage, { fontDir, log: (m) => { last = m; } });
    if (!out.ok) return { ok: false, reason: `test export failed: ${out.error} ${last.slice(-300)}` };
    return video > 0 ? { ok: true } : { ok: false, reason: "test export produced no video" };
  } catch (e) {
    return { ok: false, reason: `test export: ${(e as Error).message}` };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
