// Shared by the browser specs: the fake Supabase and API, and a two-second test video. Nothing here reaches a real service.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Page, type Route } from "@playwright/test";
import { FAKE } from "../playwright.config";

export const WORDS = ["one", "two", "three", "four", "five", "six"];
// 400 ms per word, on 25 fps frame boundaries (40 ms), so a seek to a word start is exact.
export const tokens = WORDS.map((text, i) => ({ id: `A-w${i}`, assetId: "A", kind: "word", start: i * 400, end: i * 400 + 350, text }));
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "access-control-expose-headers": "*" };
const json = (route: Route, body: unknown) => route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(body) });

/**
 * Makes the 2.4 s test video (VP8 + Opus) and returns its path.
 * `still`: a frozen grey picture (fails "motion", loops cleanly). `silentSec`: no sound until that many seconds in
 * (fails "a sound hit within the first second" when it is more than 1).
 */
export function makeVideo(o: { still?: boolean; silentSec?: number } = {}): string {
  const videoFile = join(mkdtempSync(join(tmpdir(), "rw-")), "a.webm");
  const picture = o.still ? "color=c=gray:size=360x640:rate=25" : "testsrc=size=360x640:rate=25";
  const sound = o.silentSec ? `aevalsrc=if(gt(t\\,${o.silentSec})\\,0.5*sin(2*PI*440*t)\\,0):s=48000` : "sine=frequency=440";
  // VP8 + Opus: plays in Playwright's Chromium (no H.264 there).
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", picture, "-f", "lavfi", "-i", sound, "-t", "2.4", "-c:v", "libvpx", "-b:v", "300k", "-c:a", "libopus", "-y", videoFile]);
  return videoFile;
}

/** The sound shape of a video as the pipeline makes it: 50 peaks a second, 0..255, from the file's real audio. */
export function waveformOf(videoFile: string): { version: 1; peaksPerSec: number; durationMs: number; peaks: number[] } {
  const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", videoFile, "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { maxBuffer: 1 << 26 });
  const per = 160; // 8000 / 50
  const peaks: number[] = [];
  for (let i = 0; i + 1 < pcm.length; i += per * 2) {
    let m = 0;
    for (let k = i; k < Math.min(pcm.length - 1, i + per * 2); k += 2) m = Math.max(m, Math.abs(pcm.readInt16LE(k)));
    peaks.push(Math.min(255, Math.round((m / 32768) * 255))); // the pipeline's own scale
  }
  return { version: 1, peaksPerSec: 50, durationMs: 2400, peaks };
}

/** Makes a 6-second music file (a 200 Hz tone in a WAV) and returns its path. */
export function makeMusic(): string {
  const file = join(mkdtempSync(join(tmpdir(), "rw-")), "song.wav");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.4*sin(2*PI*200*t):s=48000:d=6", "-y", file]);
  return file;
}

export interface FakeOptions {
  musicFile?: string;
  /** Serve the sound shape of the video (so the sound check can run). */
  waveform?: boolean;
  /** Face track of asset A (a stored result); absent = faces not found yet (404). */
  faces?: unknown;
  /** Finished exports and the loudness report of the newest one. */
  exports?: unknown[];
  loudness?: unknown;
  /** Use this address for the video instead of the mocked one (a real local server, to get the browser's real CORS rules). */
  videoUrl?: string;
  /** Clip A has no transcript and no transcription job (Session 18b). */
  untranscribed?: boolean;
  /** A second uploaded video, "B", to use as B-roll (Session 21). No transcript. */
  brollFile?: string;
  /** Another transcript for clip A (Session 19 needs pauses between words). */
  tokens?: unknown[];
}

export async function fakeBackend(page: Page, videoFile: string, opts: FakeOptions = {}) {
  const session = { access_token: "t", refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: "u1", aud: "authenticated", email: "t@example.com", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" } };
  // supabase-js keeps its session under a key made from the host name of the project URL.
  await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [`sb-127-auth-token`, JSON.stringify(session)]);

  await page.route(`${FAKE.supabase}/**`, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const url = route.request().url();
    const one = (route.request().headers()["accept"] ?? "").includes("vnd.pgrst.object");
    if (url.includes("/rest/v1/projects")) return json(route, one ? { name: "Demo" } : [{ id: "p1", name: "Demo", created_at: "2026-01-01T00:00:00Z" }]);
    if (url.includes("/rest/v1/assets")) {
      const clip = { id: "A", filename: "a.webm", status: "ready", error: null, size_bytes: statSync(videoFile).size, duration_ms: 2400, has_audio: true };
      if (opts.brollFile) return json(route, [clip, { ...clip, id: "B", filename: "cutaway.webm", size_bytes: statSync(opts.brollFile).size }]);
      return json(route, opts.musicFile ? [clip, { id: "M", filename: "song.wav", status: "ready", error: null, size_bytes: statSync(opts.musicFile).size, duration_ms: 6000, has_audio: true, kind: "audio" }] : [clip]);
    }
    if (url.includes("/rest/v1/jobs")) return json(route, opts.untranscribed ? [] : [{ asset_id: "A", status: "done", error: null }]);
    if (url.includes("/rest/v1/transcripts")) return json(route, opts.untranscribed ? [] : [{ asset_id: "A" }]);
    return json(route, {});
  });
  await page.route(`${FAKE.api}/**`, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/assets")) return json(route, { ids: ["A", "B"] });
    if (path.endsWith("/document")) return json(route, req.method() === "PUT" ? {} : { version: null, document: null });
    if (path === "/api/assets/A/transcript") return json(route, { tokens: opts.tokens ?? tokens });
    if (path === "/api/assets/A/playback") return json(route, { videoUrl: opts.videoUrl ?? "https://r2.test/A.webm", waveformUrl: opts.waveform ? "https://r2.test/A.wave.json" : null });
    if (path === "/api/assets/B/playback" && opts.brollFile) return json(route, { videoUrl: "https://r2.test/B.webm", waveformUrl: null });
    if (path === "/api/assets/A/faces") return opts.faces === undefined ? route.fulfill({ status: 404, headers: cors, body: "{}" }) : json(route, opts.faces);
    if (path === "/api/projects/p1/exports") return json(route, { exports: opts.exports ?? [] });
    if (/^\/api\/exports\/\w+\/downloads$/.test(path)) return json(route, { videoUrl: "https://r2.test/x.mp4", srtUrl: "https://r2.test/x.srt", vttUrl: "https://r2.test/x.vtt", expiresInSec: 600, loudness: opts.loudness ?? null });
    if (path === "/api/assets/M/playback") return json(route, { kind: "audio", audioUrl: "https://r2.test/M.wav", durationMs: 6000 });
    return route.fulfill({ status: 404, headers: cors, body: "{}" });
  });
  if (opts.waveform) await page.route("https://r2.test/A.wave.json", (route) => json(route, waveformOf(videoFile)));
  // The "R2" videos, with byte ranges so the browser can seek.
  const videos: Array<[string, string]> = [["https://r2.test/A.webm", videoFile], ...(opts.brollFile ? [["https://r2.test/B.webm", opts.brollFile] as [string, string]] : [])];
  for (const [address, file] of videos) await page.route(address, async (route) => {
    const buf = readFileSync(file);
    const m = /bytes=(\d+)-(\d*)/.exec(route.request().headers()["range"] ?? "");
    const base = { "content-type": "video/webm", "accept-ranges": "bytes", ...cors };
    if (!m) return route.fulfill({ status: 200, headers: { ...base, "content-length": String(buf.length) }, body: buf });
    const a = Number(m[1]); const b = m[2] ? Number(m[2]) : buf.length - 1;
    return route.fulfill({ status: 206, headers: { ...base, "content-range": `bytes ${a}-${b}/${buf.length}`, "content-length": String(b - a + 1) }, body: buf.subarray(a, b + 1) });
  });
}


/** The "R2" music file, with byte ranges. */
export async function serveMusic(page: Page, musicFile: string) {
  await page.route("https://r2.test/M.wav", async (route) => {
    const buf = readFileSync(musicFile);
    const m = /bytes=(\d+)-(\d*)/.exec(route.request().headers()["range"] ?? "");
    const base = { "content-type": "audio/wav", "accept-ranges": "bytes", ...cors };
    if (!m) return route.fulfill({ status: 200, headers: { ...base, "content-length": String(buf.length) }, body: buf });
    const a = Number(m[1]); const b = m[2] ? Number(m[2]) : buf.length - 1;
    return route.fulfill({ status: 206, headers: { ...base, "content-range": `bytes ${a}-${b}/${buf.length}`, "content-length": String(b - a + 1) }, body: buf.subarray(a, b + 1) });
  });
}
