import { spawn } from "node:child_process";
import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPORT_LIMITS, MUSIC_CURVE_HZ, SFX_MAX_MS, SFX_RATE, builtinSound, msToSample, sfxMarkMs, sfxTrack, brollRuns, frameSchedule, fxAt, isStill, parseExportPlan, planAssetIds, planSfxAssetIds, sampleMusicGain, speedPieces, unwarp, warp, type ExportPlan, type FrameSchedule, type SfxVoice, type SpeedKey } from "@reelwright/core";
import { TEMPLATES } from "@reelwright/templates";
import {
  AUDIO_RATE, LIMITS, SOURCE_FORMATS, TARGET_LUFS, TARGET_PEAK_DB, batchStarts, chunkArgs, chunkFilterGraph, denoiseProbeArgs, endCardArgs, ffprobeArgs, isUuid, keyAllowed, keys, loudnessMeasureArgs, mixArgs, musicMixArgs, muxArgs, parseAudioProbe, parseDenoiseDelay, parseLoudness, parseProbe, pcmArgs, plainKey, sfxMixArgs, stretch,
  type ExportRequest, type ExportRunResult, type HdrTransfer, type ExportSegmentInput, type MixInput, type SegmentFx,
} from "@reelwright/media";
import { captionFrames, drawFrame, endCardFrame, registerFonts } from "@reelwright/renderer/node";
import { run } from "./exec";
import type { Storage } from "./storage";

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
async function sfxVoices(plan: ExportPlan, schedule: FrameSchedule, paths: ReadonlyMap<string, string>, dir: string, deadline: number, log: (m: string) => void): Promise<SfxVoice[] | { code: Code }> {
  const decoded = new Map<string, Float32Array>();
  let n = 0;
  for (const [id, path] of paths) {
    const pcm = join(dir, `sfx-in-${n++}.f32`);
    const r = await ffmpeg(pcmArgs(path, pcm, { startMs: 0, durationMs: SFX_MAX_MS }), deadline, log);
    if (r.code !== 0) return { code: r.code };
    const b = await readFile(pcm);
    decoded.set(id, new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length - (b.length % 8))));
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
 * How far the picture of a file goes, from its packets (ms from the start of the file). A header's duration cannot be
 * used: a browser recording has none, and it can be wrong.
 */
async function pictureEndMs(path: string): Promise<number | null> {
  const r = await run("ffprobe", ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", SOURCE_FORMATS, "-select_streams", "v:0", "-show_entries", "packet=pts_time:format=start_time", "-of", "json", path], { timeoutMs: 60_000, maxStdout: 16 * 1024 * 1024 });
  if (r.timedOut || r.code !== 0) return null;
  try {
    const j = JSON.parse(r.stdout.toString("utf8")) as { packets?: Array<{ pts_time?: string }>; format?: { start_time?: string } };
    let last = -Infinity;
    for (const p of j.packets ?? []) { const t = Number(p.pts_time); if (t > last) last = t; }
    const from = Number(j.format?.start_time ?? 0) || 0;
    return Number.isFinite(last) ? Math.round((last - from) * 1000) + 1 : null;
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
    const local = new Map<string, { path: string; hasAudio: boolean; hdr: HdrTransfer | null }>();
    const brollIds = new Set((plan.broll ?? []).map((b) => b.assetId));
    const brollEnds = new Map<string, number>(); // how far each B-roll picture really goes (ms)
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
        if (sfxIds.has(id)) {
          // A little slack: an encoder's padding can add some milliseconds to a ten second file.
          if (sound.info.durationMs > SFX_MAX_MS + 100) return fail("input_failed");
          sfxPaths.set(id, path);
        }
        continue;
      }
      const info = parseProbe(json);
      if (!info.ok) return fail("input_failed");
      local.set(id, { path, hasAudio: info.info.hasAudio, hdr: info.info.hdr ?? null });
      if (brollIds.has(id)) {
        const end = await pictureEndMs(path);
        if (end === null) return fail("input_failed");
        brollEnds.set(id, end);
      }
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
        .filter((r) => r.srcStart < brollEnds.get(r.assetId)!)
        .map((r) => { const b = local.get(r.assetId)!; return { path: b.path, from: r.from, to: r.to, srcStartMs: r.srcStart, ...(r.fit ? { fit: true } : {}), ...(b.hdr ? { hdr: b.hdr } : {}) }; });
      return { ...(l.hdr ? { hdr: l.hdr } : {}), path: l.path, hasAudio: l.hasAudio, srcStartMs: s.srcStart, leadMs: s.lead, tailMs: s.tail, frames, ...(s.crop ? { crop: s.crop } : {}), ...(fx.length ? { fx } : {}), ...(broll.length ? { broll } : {}) };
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
      if (!Array.isArray(voices)) return failed(voices.code);
      const track = join(dir, "sfx.f32");
      writeSfxTrack(track, voices, msToSample(totalMs));
      const out = join(dir, "mix-sfx.wav");
      const withSfx = await ffmpeg(sfxMixArgs(final, track, out, { totalMs }), deadline, log);
      if (withSfx.code !== 0) return failed(withSfx.code);
      final = out;
    }
    let loudness = null;
    if (plan.audio?.loudness === true) {
      const measured = await ffmpeg(loudnessMeasureArgs(final), deadline, log);
      if (measured.code !== 0) return failed(measured.code);
      loudness = parseLoudness(measured.stderr);
    }
    const list = join(dir, "videos.txt");
    await writeFile(list, videos.map((v) => `file '${v}'\n`).join(""));
    const muxed = await ffmpeg(muxArgs(list, final, output, { totalMs, loudness }), deadline, log);
    if (muxed.code !== 0) return failed(muxed.code);

    await progress(95);
    // 6) Upload the video.
    let bytes: number;
    try { bytes = (await stat(output)).size; } catch { return fail("ffmpeg_failed"); }
    if (bytes === 0) return fail("ffmpeg_failed");
    const videoKey = keys.exportVideo(req.prefix);
    try { await storage.upload(videoKey, output, "video/mp4"); } catch (e) { log(`upload error ${(e as Error).message}`); return fail("output_failed"); }
    // Session 16: measure the FINISHED file (not the mix before it) and keep the numbers next to it. Information only:
    // if this cannot be measured or stored the export is still good, so it never fails the export.
    try {
      const m = await ffmpeg(loudnessMeasureArgs(output), deadline, log);
      const l = m.code === 0 ? parseLoudness(m.stderr) : null;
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
  for (const f of ["overlay", "concat", "scale", "pad", "fps", "tpad", "aresample", "anullsrc", "acrossfade", "afftdn", "loudnorm", "amix", "amultiply", "pan", "perspective", "gblur", "eq", "setpts", "zscale", "tonemap"]) if (!new RegExp(`\\b${f}\\b`).test(ft)) return { ok: false, reason: `ffmpeg lacks the ${f} filter` };
  return { ok: true };
}
