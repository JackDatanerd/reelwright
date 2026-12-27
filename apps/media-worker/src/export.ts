import { spawn } from "node:child_process";
import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPORT_LIMITS, MUSIC_CURVE_HZ, SFX_MAX_FILE_MS, SFX_MAX_MS, SFX_RATE, builtinSound, msToSample, sfxMarkMs, sfxTrack, brollRuns, frameSchedule, fxAt, isStill, parseExportPlan, planAssetIds, planSfxAssetIds, sampleMusicGain, speedPieces, unwarp, warp, type ExportPlan, type FrameSchedule, type SfxVoice, type SpeedKey } from "@reelwright/core";
import { TEMPLATES } from "@reelwright/templates";
import {
  AUDIO_RATE, LIMITS, SOURCE_FORMATS, TARGET_LUFS, TARGET_PEAK_DB, batchStarts, chunkArgs, chunkFilterGraph, denoiseProbeArgs, endCardArgs, ffprobeArgs, isUuid, keyAllowed, keys, loudnessMeasureArgs, mixArgs, musicMixArgs, muxArgs, parseAudioProbe, parseDenoiseDelay, parseLoudness, parseProbe, holdFrame, pcmArgs, plainKey, sfxMixArgs, sourceMatrix, stretch,
  type ExportRequest, type ExportRunResult, type HdrTransfer, type ExportSegmentInput, type Loudness, type MixInput, type SegmentFx, type SourceMatrix,
} from "@reelwright/media";
import { captionFrames, drawFrame, endCardFrame, registerFonts } from "@reelwright/renderer/node";
import { run } from "./exec";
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
    seen.add(i.assetId);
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
async function sfxVoices(plan: ExportPlan, schedule: FrameSchedule, paths: ReadonlyMap<string, string>, dir: string, deadline: number, log: (m: string) => void): Promise<SfxVoice[] | { code: Code | "too_long" }> {
  const decoded = new Map<string, Float32Array>();
  let n = 0;
  // The length is measured by decoding: an mp3's header can guess several times too long (or short).
  const bytesOf = (ms: number): number => Math.round((ms * SFX_RATE) / 1000) * 8;
  for (const [id, path] of paths) {
    const pcm = join(dir, `sfx-in-${n++}.f32`);
    const r = await ffmpeg(pcmArgs(path, pcm, { startMs: 0, durationMs: SFX_MAX_FILE_MS + 500 }), deadline, log);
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
async function pictureTimes(path: string): Promise<Float64Array | null> {
  const r = await run("ffprobe", ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", SOURCE_FORMATS, "-select_streams", "v:0", "-show_entries", "packet=pts_time:format=start_time", "-of", "json=compact=1", path], { timeoutMs: 120_000, maxStdout: 32 * 1024 * 1024 });
  if (r.timedOut || r.code !== 0) return null;
  try {
    const j = JSON.parse(r.stdout.toString("utf8")) as { packets?: Array<{ pts_time?: string }>; format?: { start_time?: string } };
    const from = Number(j.format?.start_time ?? 0) || 0;
    const times = Float64Array.from((j.packets ?? []).map((p) => (Number(p.pts_time) - from) * 1000).filter(Number.isFinite));
    return times.length ? times.sort() : null;
  } catch { return null; }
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
    if (!planAssetIds(plan).every((id) => keyOf.has(id))) return fail("plan_invalid");

    // 2) The originals this plan reads, each fetched and probed once.
    const local = new Map<string, { path: string; hasAudio: boolean; hdr: HdrTransfer | null; matrix: SourceMatrix | null; times: Float64Array }>();
    let n = 0;
    // The music file is not a clip: it must not be one of the segments' assets, and it is probed as audio.
    const musicId = plan.music?.assetId ?? null;
    if (musicId !== null && [...plan.segments, ...(plan.broll ?? [])].some((s) => s.assetId === musicId)) return fail("plan_invalid");
    let musicPath: string | null = null;
    // Session 23: uploaded sound effects are sound files too.
    const sfxIds = new Set(planSfxAssetIds(plan));
    const sfxPaths = new Map<string, string>();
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
        if (id === musicId) musicPath = path;
        if (sfxIds.has(id)) sfxPaths.set(id, path);
        continue;
      }
      const info = parseProbe(json);
      if (!info.ok) return fail("input_failed");
      const times = await pictureTimes(path);
      if (times === null) return fail("input_failed");
      local.set(id, { path, hasAudio: info.info.hasAudio, hdr: info.info.hdr ?? null, matrix: info.info.hdr ? null : sourceMatrix(json), times });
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
      // Session 21: B-roll on this segment's frames. Past the end of its video there is nothing to lay over.
      const broll = brollRuns(plan.broll ?? [], frames, (k) => schedule.planTimeMs(schedule.segmentFirstFrame[i]! + k))
        .filter((r) => { const t = local.get(r.assetId)!.times; return r.srcStart <= t[t.length - 1]!; })
        .map((r) => { const b = local.get(r.assetId)!; return { path: b.path, from: r.from, to: r.to, srcStartMs: r.srcStart, preMs: holdFrame(b.times, r.srcStart), ...(r.fit ? { fit: true } : {}), ...(b.hdr ? { hdr: b.hdr } : {}), ...(b.matrix ? { matrix: b.matrix } : {}) }; });
      // The input already opens `lead` early; only a frame that began before that needs an earlier opening.
      const preMs = Math.max(0, holdFrame(l.times, s.srcStart) - (s.speed ? 0 : s.lead));
      return { ...(l.hdr ? { hdr: l.hdr } : {}), ...(l.matrix ? { matrix: l.matrix } : {}), preMs, path: l.path, hasAudio: l.hasAudio, srcStartMs: s.srcStart, leadMs: s.lead, tailMs: s.tail, frames, ...(s.crop ? { crop: s.crop } : {}), ...(fx.length ? { fx } : {}), ...(broll.length ? { broll } : {}) };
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
      const r = await ffmpeg(pcmArgs(seg.path, pcm, { startMs, durationMs }), deadline, log);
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
      const frames = captionFrames({ captions: plan.captions, captionStyle: plan.captionStyle, size: shape, fps: plan.fps, frames: count, timeOf: (k) => schedule.planTimeMs(first + k) });
      const r = await ffmpeg(chunkArgs(batch, graphPath, video, sound, { ...shape, frames: count }), deadline, log, frames);
      if (r.code !== 0) return failed(r.code);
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
      const withMusic = await ffmpeg(musicMixArgs(mix, musicPath, curveFile, final, { totalMs, curveHz: MUSIC_CURVE_HZ }), deadline, log);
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
    let measuredOutput: Loudness | null = null;
    for (let attempt = 0; ; attempt++) {
      const muxed = await ffmpeg(muxArgs(list, final, output, { totalMs, loudness, ...(ceilingDb === undefined ? {} : { ceilingDb }) }), deadline, log);
      if (muxed.code !== 0) return failed(muxed.code);
      const m = await ffmpeg(loudnessMeasureArgs(output), deadline, log);
      measuredOutput = m.code === 0 ? parseLoudness(m.stderr) : null;
      const over = loudness && measuredOutput ? measuredOutput.tp - TARGET_PEAK_DB : 0;
      if (over <= PEAK_SLACK_DB || attempt === PEAK_RETRIES) break;
      ceilingDb = (ceilingDb ?? TARGET_PEAK_DB) - over - 0.3;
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
      await storage.uploadBytes(keys.exportLoudness(req.prefix), new TextEncoder().encode(JSON.stringify(report)), "application/json");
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
