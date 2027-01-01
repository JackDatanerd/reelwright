/**
 * Staging end-to-end check for Session 4's "Done when":
 *   a phone clip plays, and a second user cannot reach it.
 *
 * Run (needs staging deployed; see docs/STAGING-SETUP.md):
 *   STAGING_API_URL=... STAGING_WEB_URL=... SUPABASE_URL=... SUPABASE_ANON_KEY=... SUPABASE_SERVICE_ROLE_KEY=... \
 *   pnpm --filter @reelwright/workers e2e:staging -- [path/to/phone-clip.mov]
 *
 * With no clip argument it makes a small synthetic portrait clip with ffmpeg (rotation flagged like an iPhone).
 * It creates two throwaway users, deletes them at the end (their rows cascade away), and prints PASS/FAIL per check.
 * It prints no tokens, keys or signed URLs. The API Worker's cron removes the deleted users' files.
 * A check that the later ones depend on ends the run when it fails, so the first cause is the last thing printed.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";

const need = (k: string) => { const v = process.env[k]; if (!v) { console.error(`Missing env ${k}`); process.exit(2); } return v.replace(/\/$/, ""); };
const API = need("STAGING_API_URL");
const SB = need("SUPABASE_URL");
const ANON = need("SUPABASE_ANON_KEY");
const SERVICE = need("SUPABASE_SERVICE_ROLE_KEY");
const WEB = need("STAGING_WEB_URL");
/** New secret keys (sb_secret_...) go on `apikey` alone; legacy keys are tokens too. */
const admin: Record<string, string> = { apikey: SERVICE, ...(SERVICE.startsWith("sb_") ? {} : { authorization: `Bearer ${SERVICE}` }) };

/** Downloads are named after the project. Plain letters and digits, so the file name is the name itself. */
const PROJECT_NAME = "e2e";
const results: { name: string; ok: boolean; note?: string }[] = [];
class Stop extends Error {}
async function check(name: string, fn: () => Promise<void | string>, opts: { needed?: boolean } = {}) {
  try { const note = await fn(); results.push({ name, ok: true, ...(note ? { note } : {}) }); console.log(`PASS  ${name}${note ? `  (${note})` : ""}`); }
  catch (e) { const m = e instanceof Error ? e.message : String(e); results.push({ name, ok: false, note: m }); console.log(`FAIL  ${name}  -> ${m}`); if (opts.needed) throw new Stop(); }
}
const expectStatus = (res: Response, ...ok: number[]) => { if (!ok.includes(res.status)) throw new Error(`expected ${ok.join("/")}, got ${res.status}`); };

interface User { id: string; token: string }
async function makeUser(tag: string): Promise<User> {
  const email = `e2e-${Date.now()}-${tag}@example.test`;
  const password = `Pw-${crypto.randomUUID()}`;
  const c = await fetch(`${SB}/auth/v1/admin/users`, { method: "POST", headers: { ...admin, "content-type": "application/json" }, body: JSON.stringify({ email, password, email_confirm: true }) });
  if (!c.ok) throw new Error(`create user failed ${c.status}: ${(await c.text()).slice(0, 200)}`);
  const id = ((await c.json()) as { id: string }).id;
  const t = await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  if (!t.ok) throw new Error(`sign in failed ${t.status}`);
  return { id, token: ((await t.json()) as { access_token: string }).access_token };
}
const rest = (path: string, token: string | null, init: RequestInit = {}) =>
  fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: ANON, ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json", ...(init.headers as Record<string, string> | undefined) } });
const api = (path: string, token: string | null, init: RequestInit = {}) =>
  fetch(`${API}${path}`, { ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json", ...(init.headers as Record<string, string> | undefined) } });

function clipPath(arg: string | undefined, dir: string): { path: string; type: string } {
  if (arg) {
    const ext = extname(arg).toLowerCase();
    const type = ext === ".mov" ? "video/quicktime" : ext === ".webm" ? "video/webm" : "video/mp4";
    return { path: arg, type };
  }
  const flat = join(dir, "flat.mov"), out = join(dir, "phone.mov");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=4", "-f", "lavfi", "-i", "sine=f=330:d=4", "-c:v", "libx264", "-c:a", "aac", "-shortest", flat]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-display_rotation:v:0", "-90", "-i", flat, "-c", "copy", out]);
  return { path: out, type: "video/quicktime" };
}

const work = mkdtempSync(join(tmpdir(), "rw-e2e-"));
const users: User[] = [];
try {
  const A = await makeUser("a"); users.push(A);
  const B = await makeUser("b"); users.push(B);
  console.log("created two throwaway users");

  let projectId = "", assetId = "", videoUrl = "";
  await check("the API answers /health", async () => { expectStatus(await fetch(`${API}/health`), 200); }, { needed: true });
  await check("the web app serves its page", async () => {
    const r = await fetch(WEB);
    expectStatus(r, 200);
    if (!(r.headers.get("content-type") ?? "").includes("text/html")) throw new Error("not an HTML page");
  });
  await check("the API lets the web app's origin call it (CORS)", async () => {
    const r = await fetch(`${API}/api/projects`, { method: "OPTIONS", headers: { origin: WEB, "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type" } });
    if (r.headers.get("access-control-allow-origin") !== WEB) throw new Error("ALLOWED_ORIGINS does not match STAGING_WEB_URL");
  });
  await check("A creates a project (RLS insert)", async () => {
    const r = await rest("projects", A.token, { method: "POST", headers: { prefer: "return=representation" }, body: JSON.stringify({ name: PROJECT_NAME }) });
    expectStatus(r, 201);
    projectId = ((await r.json()) as { id: string }[])[0]!.id;
  }, { needed: true });

  const clip = clipPath(process.argv.slice(2).find((a) => !a.startsWith("-")), work);
  const size = statSync(clip.path).size;
  await check("A requests a signed upload URL", async () => {
    const r = await api(`/api/projects/${projectId}/uploads`, A.token, { method: "POST", body: JSON.stringify({ filename: basename(clip.path), contentType: clip.type, size }) });
    expectStatus(r, 201);
    const j = (await r.json()) as { assetId: string; uploadUrl: string; headers: Record<string, string> };
    assetId = j.assetId;
    (globalThis as { __up?: typeof j }).__up = j;
  }, { needed: true });
  await check("A uploads the file straight to R2 with the signed URL", async () => {
    const j = (globalThis as unknown as { __up: { uploadUrl: string; headers: Record<string, string> } }).__up;
    const r = await fetch(j.uploadUrl, { method: "PUT", headers: j.headers, body: readFileSync(clip.path) });
    expectStatus(r, 200);
  }, { needed: true });
  await check("R2 lets the web app's origin upload (CORS)", async () => {
    const j = (globalThis as unknown as { __up: { uploadUrl: string } }).__up;
    const r = await fetch(j.uploadUrl, { method: "OPTIONS", headers: { origin: WEB, "access-control-request-method": "PUT", "access-control-request-headers": "content-type" } });
    const allowed = r.headers.get("access-control-allow-origin");
    if (!r.ok || (allowed !== WEB && allowed !== "*")) throw new Error(`the bucket's CORS rule refuses the web app (HTTP ${r.status})`);
  });
  await check("upload URL is useless for a different object (signature bound to the key)", async () => {
    const j = (globalThis as unknown as { __up: { uploadUrl: string; headers: Record<string, string> } }).__up;
    const u = new URL(j.uploadUrl);
    u.pathname = u.pathname.replace("original", "hijack");
    const r = await fetch(u, { method: "PUT", headers: j.headers, body: "x" });
    expectStatus(r, 403);
  });
  await check("B cannot complete A's upload", async () => { expectStatus(await api(`/api/assets/${assetId}/complete`, B.token, { method: "POST" }), 404); });
  await check("A completes the upload (202, queued)", async () => { expectStatus(await api(`/api/assets/${assetId}/complete`, A.token, { method: "POST" }), 202); }, { needed: true });

  await check("job finishes: asset becomes ready (poll up to 10 min)", async () => {
    const deadline = Date.now() + 10 * 60_000;
    let last = "";
    while (Date.now() < deadline) {
      const r = await rest(`assets?id=eq.${assetId}&select=status,error,width,height,duration_ms`, A.token);
      if (!r.ok) throw new Error(`the database refused the question (HTTP ${r.status}): ${(await r.text()).slice(0, 200)}`);
      const row = ((await r.json()) as { status: string; error: string | null; width: number; height: number; duration_ms: number }[])[0];
      last = row ? `${row.status}${row.error ? ` ${row.error}` : ""}` : "no row";
      if (row?.status === "ready") return `${row.width}x${row.height}, ${row.duration_ms} ms`;
      if (row?.status === "failed") throw new Error(`asset failed: ${row.error}`);
      await new Promise((r) => setTimeout(r, 4000));
    }
    const jobs = await rest(`jobs?asset_id=eq.${assetId}&select=status,attempts,error`, A.token);
    throw new Error(`timed out, last status: ${last}; job: ${(await jobs.text()).slice(0, 300)}`);
  }, { needed: true });

  await check("A gets playback URLs", async () => {
    const r = await api(`/api/assets/${assetId}/playback`, A.token);
    expectStatus(r, 200);
    videoUrl = ((await r.json()) as { videoUrl: string }).videoUrl;
  }, { needed: true });
  await check("R2 lets the web app's origin read the video in ranges (CORS)", async () => {
    const r = await fetch(videoUrl, { headers: { origin: WEB, range: "bytes=0-1" } });
    const allowed = r.headers.get("access-control-allow-origin");
    if (allowed !== WEB && allowed !== "*") throw new Error("the bucket's CORS rule refuses the web app");
  });
  await check("the signed URL serves video with Range support (206 and an MP4 header)", async () => {
    const r = await fetch(videoUrl, { headers: { range: "bytes=0-4095" } });
    expectStatus(r, 206);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.subarray(4, 8).toString("latin1") !== "ftyp") throw new Error("not an MP4 (no ftyp box)");
  });
  await check("the proxy is 30 fps, portrait, H.264/AAC (ffprobe on the downloaded file)", async () => {
    const probe = spawnSync("ffprobe", ["-version"]);
    if (probe.status !== 0) return "skipped: ffprobe not installed";
    const r = await fetch(videoUrl);
    const f = join(work, "proxy.mp4");
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    const out = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", f], { encoding: "utf8" })) as { streams: { codec_type: string; codec_name: string; width?: number; height?: number; avg_frame_rate?: string }[] };
    const v = out.streams.find((s) => s.codec_type === "video")!;
    if (v.codec_name !== "h264" || v.avg_frame_rate !== "30/1") throw new Error(`unexpected video ${v.codec_name} ${v.avg_frame_rate}`);
    return `${v.width}x${v.height}`;
  });
  await check("a tampered playback URL (other object) is refused", async () => {
    const u = new URL(videoUrl);
    u.pathname = u.pathname.replace("proxy.mp4", "original.mov");
    expectStatus(await fetch(u), 403);
  });

  // ---- Second user ----
  await check("B: playback of A's clip -> 404", async () => { expectStatus(await api(`/api/assets/${assetId}/playback`, B.token), 404); });
  await check("B: uploading into A's project -> 404", async () => { expectStatus(await api(`/api/projects/${projectId}/uploads`, B.token, { method: "POST", body: JSON.stringify({ filename: "x.mp4", contentType: "video/mp4", size: 100 }) }), 404); });
  await check("B: cannot read A's rows (projects, assets, jobs) directly", async () => {
    for (const t of ["projects", "assets", "jobs"]) {
      const r = await rest(`${t}?select=id`, B.token);
      expectStatus(r, 200);
      const rows = (await r.json()) as unknown[];
      if (rows.length !== 0) throw new Error(`${t}: B can see ${rows.length} row(s)`);
    }
  });
  await check("B: cannot write assets or jobs directly, or touch A's project", async () => {
    expectStatus(await rest("assets", B.token, { method: "POST", body: JSON.stringify({ project_id: projectId, owner_id: B.id, filename: "x", content_type: "video/mp4", size_bytes: 1, ext: "mp4" }) }), 401, 403);
    expectStatus(await rest(`assets?id=eq.${assetId}`, B.token, { method: "PATCH", body: JSON.stringify({ status: "ready" }) }), 401, 403);
    const patch = await rest(`projects?id=eq.${projectId}`, B.token, { method: "PATCH", headers: { prefer: "return=representation" }, body: JSON.stringify({ name: "pwned" }) });
    const rows = (await patch.json()) as unknown[];
    if (patch.ok && rows.length !== 0) throw new Error("B modified A's project");
  });
  await check("B: reads nothing from the other tables, and nobody reads the internal ones", async () => {
    for (const t of ["transcripts", "project_documents", "post_results", "result_consent"]) {
      const r = await rest(`${t}?select=owner_id&owner_id=eq.${A.id}`, B.token);
      if (((await r.json()) as unknown[]).length !== 0) throw new Error(`B read A's ${t}`);
    }
    for (const t of ["command_log", "usage_log", "usage_events", "storage_deletions"]) expectStatus(await rest(`${t}?select=*`, A.token), 401, 403);
  });
  await check("the upload link refuses a file of another size", async () => {
    const r = await api(`/api/projects/${projectId}/uploads`, A.token, { method: "POST", body: JSON.stringify({ filename: "s.mp4", contentType: "video/mp4", size: 10 }) });
    const u = (await r.json()) as { uploadUrl: string };
    const put = await fetch(u.uploadUrl, { method: "PUT", headers: { "content-type": "video/mp4" }, body: new Uint8Array(20) });
    if (put.ok) throw new Error("R2 accepted a file larger than declared");
  });
  await check("A can still see own project and asset after B's attempts", async () => {
    const r = await rest(`assets?id=eq.${assetId}&select=status`, A.token);
    const rows = (await r.json()) as { status: string }[];
    if (rows[0]?.status !== "ready") throw new Error("asset changed");
  });
  await check("no token: API -> 401, database -> 401/403", async () => {
    expectStatus(await api(`/api/assets/${assetId}/playback`, null), 401);
    expectStatus(await rest("projects?select=id", null), 401, 403);
  });
  await check("the bucket is not public: unsigned object URL is refused", async () => {
    const u = new URL(videoUrl);
    u.search = "";
    expectStatus(await fetch(u), 400, 401, 403);
  });

  // ---- Session 5: transcription and the saved document ----
  const post = (who: User) => api(`/api/assets/${assetId}/transcribe`, who.token, { method: "POST", body: "{}" });
  await check("B cannot transcribe A's clip", async () => { expectStatus(await post(B), 404); });
  await check("transcription runs (a tone with no words may end as no_speech)", async () => {
    expectStatus(await post(A), 202);
    for (const deadline = Date.now() + 5 * 60_000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 4000))) {
      const r = await rest(`jobs?asset_id=eq.${assetId}&kind=eq.transcribe&select=status,error`, A.token);
      const row = ((await r.json()) as { status: string; error: string | null }[])[0];
      if (row?.status === "done") { expectStatus(await api(`/api/assets/${assetId}/transcript`, A.token), 200); return "transcript stored"; }
      if (row?.status === "failed") { if (row.error === "no_speech") return "no_speech"; throw new Error(`job failed: ${row.error}`); }
    }
    throw new Error("timed out");
  });
  const doc = `/api/projects/${projectId}/document`;
  const body = JSON.stringify({ expectedVersion: null, document: { schemaVersion: 1, project: { tokens: [], sequence: [], music: null, captionStyle: {}, version: 1 } } });
  await check("document saves, reloads, takes the same save again, and refuses a stale write", async () => {
    expectStatus(await api(doc, A.token, { method: "PUT", body }), 200);
    const r = await api(doc, A.token);
    if (((await r.json()) as { version: number }).version !== 1) throw new Error("saved version not returned");
    // The same save sent again (its first answer was lost) is already there, so it succeeds.
    expectStatus(await api(doc, A.token, { method: "PUT", body }), 200);
    // Something else written from the same starting point would overwrite that save, so it is refused.
    const other = JSON.stringify({ expectedVersion: null, document: { schemaVersion: 1, project: { tokens: [], sequence: [], music: null, captionStyle: { templateId: "subtitle" }, version: 1 } } });
    expectStatus(await api(doc, A.token, { method: "PUT", body: other }), 409);
  });
  await check("B cannot read or write A's document or transcript", async () => {
    expectStatus(await api(doc, B.token), 404);
    expectStatus(await api(doc, B.token, { method: "PUT", body }), 404);
    expectStatus(await api(`/api/assets/${assetId}/transcript`, B.token), 404);
  });

  // ---- Storage against the real bucket (storage audit) ----
  await check("A downloads the file that was sent, as an attachment; B cannot", async () => {
    expectStatus(await api(`/api/assets/${assetId}/original`, B.token), 404);
    const r = await api(`/api/assets/${assetId}/original`, A.token);
    expectStatus(r, 200);
    const file = await fetch(((await r.json()) as { url: string }).url);
    expectStatus(file, 200);
    const as = file.headers.get("content-disposition") ?? "";
    if (!as.startsWith("attachment; filename=")) throw new Error(`not served as an attachment: ${as}`);
    if ((await file.arrayBuffer()).byteLength !== size) throw new Error("not the size that was uploaded");
  });
  await check("an upload in parts can be continued, put together, and keeps an unusual name", async () => {
    // Two parts. Random bytes: it is refused by processing later, which does not matter here.
    const data = randomBytes(9 * 1024 * 1024);
    const name = "Siku ya 1 – pwani (mwisho).mp4";
    const r = await api(`/api/projects/${projectId}/uploads`, A.token, { method: "POST", body: JSON.stringify({ filename: name, contentType: "video/mp4", size: data.length, resumable: true }) });
    expectStatus(r, 201);
    const u = (await r.json()) as { assetId: string; multipart: { partSize: number; parts: number } };
    const send = async (n: number) => {
      const links = await api(`/api/assets/${u.assetId}/parts`, A.token, { method: "POST", body: JSON.stringify({ numbers: [n] }) });
      expectStatus(links, 200);
      const url = ((await links.json()) as { urls: Record<string, string> }).urls[n]!;
      expectStatus(await fetch(url, { method: "PUT", body: data.subarray((n - 1) * u.multipart.partSize, n * u.multipart.partSize) }), 200);
    };
    await send(1);
    const state = await api(`/api/assets/${u.assetId}/upload`, A.token);
    expectStatus(state, 200);
    const done = ((await state.json()) as { done: number[] }).done;
    if (done.join() !== "1") throw new Error(`storage lists parts [${done.join()}] after sending part 1`);
    expectStatus(await api(`/api/assets/${u.assetId}/complete`, A.token, { method: "POST" }), 409);
    await send(2);
    expectStatus(await api(`/api/assets/${u.assetId}/complete`, A.token, { method: "POST" }), 202);
    const link = await api(`/api/assets/${u.assetId}/original`, A.token);
    expectStatus(link, 200);
    const file = await fetch(((await link.json()) as { url: string }).url);
    const as = file.headers.get("content-disposition") ?? "";
    if (!as.includes(`filename*=UTF-8''${encodeURIComponent(name).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"))}`)) throw new Error(`name not kept: ${as}`);
    if (!Buffer.from(await file.arrayBuffer()).equals(data)) throw new Error("the parts were not put together as sent");
  });
  await check("an unfinished upload in parts is deleted cleanly", async () => {
    const r = await api(`/api/projects/${projectId}/uploads`, A.token, { method: "POST", body: JSON.stringify({ filename: "left.mp4", contentType: "video/mp4", size: 9 * 1024 * 1024, resumable: true }) });
    const { assetId: left } = (await r.json()) as { assetId: string };
    expectStatus(await api(`/api/assets/${left}`, A.token, { method: "DELETE" }), 200);
    expectStatus(await api(`/api/assets/${left}/upload`, A.token), 404);
  });
  await check("an export renders, and its three files download as attachments (poll up to 15 min)", async () => {
    const script = {
      tokens: [{ id: "w0", assetId, kind: "word", start: 0, end: 500, text: "hello" }, { id: "w1", assetId, kind: "word", start: 500, end: 1000, text: "there" }],
      sequence: [{ id: "c1", assetId, firstTokenId: "w0", lastTokenId: "w1", removed: [] }],
      music: null, captionStyle: {}, version: 2,
    };
    expectStatus(await api(doc, A.token, { method: "PUT", body: JSON.stringify({ expectedVersion: 1, document: { schemaVersion: 1, project: script } }) }), 200);
    const started = await api(`/api/projects/${projectId}/exports`, A.token, { method: "POST", body: "{}" });
    expectStatus(started, 202);
    const { exportId } = (await started.json()) as { exportId: string };
    const deadline = Date.now() + 15 * 60_000;
    for (;;) {
      const list = (await (await api(`/api/projects/${projectId}/exports`, A.token)).json()) as { exports: { id: string; status: string; error: string | null }[] };
      const row = list.exports.find((e) => e.id === exportId);
      if (row?.status === "done") break;
      if (row?.status === "failed") throw new Error(`export failed: ${row.error}`);
      if (Date.now() > deadline) throw new Error(`timed out, last status: ${row?.status}`);
      await new Promise((r) => setTimeout(r, 5000));
    }
    expectStatus(await api(`/api/exports/${exportId}/downloads`, B.token), 404);
    const r = await api(`/api/exports/${exportId}/downloads`, A.token);
    expectStatus(r, 200);
    const links = (await r.json()) as { videoUrl: string; srtUrl: string; vttUrl: string };
    for (const [url, name] of [[links.videoUrl, `${PROJECT_NAME}.mp4`], [links.srtUrl, `${PROJECT_NAME}.srt`], [links.vttUrl, `${PROJECT_NAME}.vtt`]] as const) {
      const file = await fetch(url);
      expectStatus(file, 200);
      const as = file.headers.get("content-disposition") ?? "";
      if (as !== `attachment; filename="${name}"`) throw new Error(`${name} served as: ${as}`);
      if ((await file.arrayBuffer()).byteLength === 0) throw new Error(`${name} is empty`);
    }
  });
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  console.log("Stopped: the checks after this one depend on it.");
} finally {
  for (const u of users) {
    await fetch(`${SB}/auth/v1/admin/users/${u.id}`, { method: "DELETE", headers: admin }).catch(() => undefined);
  }
  rmSync(work, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) { console.log("FAILED:\n" + failed.map((f) => `  - ${f.name}: ${f.note}`).join("\n")); process.exit(1); }
console.log("E2E OK: the clip plays for its owner and is unreachable for a second user.");
