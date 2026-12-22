// Session 14: try Auto-reframe on a video of your own, on your machine, with the same detector and planner the app uses.
//
//   pnpm --filter @reelwright/media-worker reframe-report -- path/to/clip.mp4 [--out debug.mp4] [--sample-ms 200]
//
// It prints how well the planned crop keeps the face in frame and how much the camera moves, and (unless --no-video) writes a
// copy of the clip with the crop window drawn on it so you can WATCH the result. Nothing is uploaded; the clip stays on this
// machine. Needs ffmpeg and ffprobe on the PATH.
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { FACE_TRACK_LIMITS, REFRAME_TUNING, faceSampleMs, parseFaceTrack, planReframe, reframeMetrics, cropWidthShare, type FaceFrame } from "@reelwright/core";
import { cropCentreExpr } from "@reelwright/media";
import { TinyFaceDetector } from "../src/face-detector";

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const input = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--out" && args[args.indexOf(a) - 1] !== "--sample-ms");
if (!input) { console.error("Usage: reframe-report <video> [--out debug.mp4] [--sample-ms 200] [--no-video]"); process.exit(2); }

const probe = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", input], { encoding: "utf8" });
if (probe.status !== 0) { console.error("ffprobe could not read that file."); process.exit(1); }
const info = JSON.parse(probe.stdout) as { streams: Array<{ width: number; height: number }>; format: { duration: string } };
const srcW = info.streams[0]!.width, srcH = info.streams[0]!.height;
const durationMs = Math.round(Number(info.format.duration) * 1000);
const sampleMs = Number(flag("--sample-ms") ?? faceSampleMs(durationMs));
const FW = 640, FH = Math.max(2, 2 * Math.round((FW * srcH) / srcW / 2));

async function main() {
  console.log(`${basename(input!)}: ${srcW}x${srcH}, ${(durationMs / 1000).toFixed(1)} s. Analysing every ${sampleMs} ms (the app does the same on its 720p copy).`);
  const det = new TinyFaceDetector();
  await det.init();
  const ff = spawn("ffmpeg", ["-nostdin", "-v", "error", "-i", input!, "-an", "-sn", "-vf", `fps=1000/${sampleMs},scale=${FW}:${FH}`, "-frames:v", String(FACE_TRACK_LIMITS.maxFrames), "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { stdio: ["ignore", "pipe", "inherit"] });
  const frames: FaceFrame[] = [];
  const size = FW * FH * 3;
  let buf = Buffer.alloc(0);
  const t0 = Date.now();
  for await (const chunk of ff.stdout) {
    buf = Buffer.concat([buf, chunk as Buffer]);
    while (buf.length >= size) {
      const f = buf.subarray(0, size);
      frames.push({ t: frames.length * sampleMs, faces: await det.detect(new Uint8Array(f.buffer, f.byteOffset, size), FW, FH) });
      buf = buf.subarray(size);
      if (frames.length % 50 === 0) process.stdout.write(`\r  ${frames.length} frames`);
    }
  }
  process.stdout.write(`\r  ${frames.length} frames analysed in ${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
  const parsed = parseFaceTrack({ v: 1, width: FW, height: FH, durationMs, sampleMs, frames, detector: det.name });
  if (!parsed.ok) { console.error(`The track was refused: ${parsed.reason}`); process.exit(1); }
  const track = parsed.track;
  const seen = frames.filter((f) => f.faces.length > 0).length;
  console.log(`  a face in ${seen} of ${frames.length} frames (${Math.round((seen / Math.max(1, frames.length)) * 100)}%)`);
  const keys = planReframe(track);
  const stem = basename(input!, extname(input!));
  writeFileSync(`${stem}.faces.json`, JSON.stringify(track));
  if (!keys) { console.log("\nNo face was found, so the app would change nothing. (The detector needs a face at least ~12% of the picture's height.)"); return; }
  writeFileSync(`${stem}.path.json`, JSON.stringify(keys));
  const m = reframeMetrics(track, keys);
  const share = cropWidthShare(srcW, srcH, 1080, 1920);
  console.log(`\nCrop shows ${(share * 100).toFixed(0)}% of the picture's width.${share > 0.98 ? " This video is already tall: there is nothing to pan." : ""}`);
  console.log(`  face fully inside the crop:  ${(m.inCrop * 100).toFixed(1)}% of frames that have a face   (aim: 95% or more)`);
  console.log(`  camera moves (keys):         ${m.keyCount}`);
  console.log(`  changes of direction:        ${m.reversals}   (jitter shows up here; a steady talker should be 0 to a few)`);
  console.log(`  fastest camera speed:        ${(m.maxSpeedPerS * 100).toFixed(0)}% of the width per second   (limit ${(REFRAME_TUNING.maxSpeedPerS * 100).toFixed(0)}%)`);
  console.log(`  wrote ${stem}.faces.json and ${stem}.path.json`);
  if (args.includes("--no-video") || share > 0.98) return;
  const out = flag("--out") ?? `${stem}.reframe-debug.mp4`;
  const x = `max(0,min(W-w,(${cropCentreExpr(keys, 0)})*W/10000-w/2))`;
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", input!, "-f", "lavfi", "-i", `color=c=lime@0.30:s=${2 * Math.trunc(((srcH * 9) / 16) / 2)}x${srcH},format=yuva420p`, "-filter_complex", `[0:v][1:v]overlay=x='${x}':y=0:shortest=1`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "copy", out], { stdio: "inherit" });
  console.log(r.status === 0 ? `  wrote ${out}: your clip with the green window the exporter would crop to` : "  (the debug video could not be written)");
}
main().catch((e) => { console.error(e); process.exit(1); });
