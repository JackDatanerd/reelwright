import { Hono, type Context } from "hono";
import { DOCUMENT_LIMITS, buildOpening, documentAssetIds, documentAssetUse, isRatio, parseDocument, renderKey, parseExportLoudness, parseFaceTrack, parseResultsMeta, parseOpeningChoice, planAssetIds, type OpeningChoice, type Ratio, SFX_MAX_FILE_MS, planSfxAssetIds, serializeDocument, unknownFields, COMMAND_LIMITS, VOICE_USD_PER_HOUR, commandContext, commandPrompt, findPlannerModel, parsePlan, planCostUsd, MOMENT_LIMITS, isMomentLength, isSavedId, viewSaved, momentsPrompt, parseMoments, transcriptLines, type Planner, type PlanRequest, RATIO_SIZE, parseFeatures, parseResultEntry, shareWatched, RESULT_RULES, type Project, PlannerError, TranscriberError, salvageDocument, withoutMissingAssets, cutUnits, FACES_MAX_RANGES, FACES_SEARCH_MAX_MS, FACES_WHOLE_MAX_MS, rangesLength, protectRealWords, type Range } from "@reelwright/core";
import { measuredMeta } from "./export";
import { TEMPLATES, userFontsIn } from "@reelwright/templates";
import { dropVideo, planFor } from "./export";
import { FONT_UPLOAD, isFontFile, LIMITS, TRANSIENT_JOB_ERRORS, assetPrefix, checkTranscribeParams, checkUploadRequest, exportPrefix, isUuid, keys } from "@reelwright/media";
import { StorageFull, type CommandLog, type Deps, type DocumentRow, type UploadedPart, type ExportRow } from "./env";
import { dispatch, refund, stopContainer } from "./dispatch";
import { finishUpload, originalKey, partCount, partSize } from "./uploads";
import { mayLoseMore, storedAnswer } from "./transcribe";
import { AuthUnavailable } from "./supabase";

type Ctx = { Variables: { userId: string; token: string } };

/** Pure HTTP layer: all I/O goes through `Deps`, so it is tested without Cloudflare or Supabase. */
export interface ApiOptions {
  /** False = this caller has sent too many requests for now. */
  allow?: (address: string) => Promise<boolean>;
  /** Missing settings, by name; /health fails while there are any. */
  problems?: () => string[];
}

/** A request for links or parts this recent means the upload is still being sent. */
const UPLOAD_ACTIVE_MS = 3 * 60 * 1000;

/** A project's name as a file name: letters and numbers of any script, the rest joined by hyphens. */
export function fileStem(name: string | null | undefined): string {
  const stem = Array.from((name ?? "").normalize("NFC").replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")).slice(0, 60).join("").replace(/^-+|-+$/g, "");
  return stem || "reelwright";
}

/**
 * The parts of a recording to search for faces, from the request. null = all of it, which only a recording short enough
 * to be searched whole may ask for.
 */
async function faceRanges(req: Request, durationMs: number): Promise<{ ranges: Range[] } | null | "bad" | "too_long"> {
  const raw = await readLimited(req, 4096);
  if (raw === "too_large") return "bad";
  let list: unknown;
  if (raw.trim() !== "") {
    try { list = (JSON.parse(raw) as { ranges?: unknown } | null)?.ranges; } catch { return "bad"; }
  }
  if (list === undefined) return durationMs > FACES_SEARCH_MAX_MS ? "too_long" : null;
  if (!Array.isArray(list) || !list.length || list.length > FACES_MAX_RANGES) return "bad";
  let end = 0;
  for (const r of list as unknown[]) {
    if (!Array.isArray(r) || r.length !== 2 || !Number.isInteger(r[0]) || !Number.isInteger(r[1]) || r[0] < end || r[1] <= r[0] || r[1] > durationMs) return "bad";
    end = r[1] as number;
  }
  const ranges = list as Range[];
  return rangesLength(ranges) > Math.max(FACES_SEARCH_MAX_MS, FACES_WHOLE_MAX_MS) ? "too_long" : { ranges };
}

export function createApi(getDeps: () => Deps, allowedOrigins: () => string[], opts: ApiOptions = {}) {
  const app = new Hono<Ctx>();

  app.use("*", async (c, next) => {
    const origin = c.req.header("origin");
    const ok = origin && allowedOrigins().includes(origin);
    if (c.req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: ok ? cors(origin!) : {} });
    }
    await next();
    if (ok) for (const [k, v] of Object.entries(cors(origin!))) c.res.headers.set(k, v);
    c.res.headers.set("cache-control", "no-store");
  });

  app.get("/health", (c) => {
    const missing = opts.problems?.() ?? [];
    if (!missing.length) return c.json({ ok: true });
    console.error("config missing", missing.join(" "));
    return c.json({ ok: false, error: "not_configured" }, 503);
  });

  app.use("/api/*", async (c, next) => {
    // Before anything is asked of the sign-in service: a flood of made-up tokens must not use up its limits.
    const address = c.req.header("cf-connecting-ip");
    if (address && opts.allow && !(await opts.allow(address))) {
      c.header("retry-after", "60");
      return c.json({ error: "rate_limited" }, 429);
    }
    const h = c.req.header("authorization") ?? "";
    const m = /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(h);
    if (!m) return c.json({ error: "unauthorized" }, 401);
    let userId: string | null;
    try { userId = await getDeps().verifyUser(m[1]!); } catch (e) {
      if (!(e instanceof AuthUnavailable)) throw e;
      return c.json({ error: "auth_unavailable" }, 503);
    }
    if (!userId || !isUuid(userId)) return c.json({ error: "unauthorized" }, 401);
    c.set("userId", userId);
    c.set("token", m[1]!);
    await next();
  });

  // 1) Ask for a signed upload URL.
  app.post("/api/projects/:projectId/uploads", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const raw = await readLimited(c.req.raw, 8192);
    if (raw === "too_large") return c.json({ error: "bad_request" }, 413);
    let body: { filename?: unknown; contentType?: unknown; size?: unknown; resumable?: unknown; fingerprint?: unknown } | null;
    try { body = JSON.parse(raw); } catch { return c.json({ error: "bad_request" }, 400); }
    if (typeof body?.filename !== "string" || typeof body.contentType !== "string" || typeof body.size !== "number") return c.json({ error: "bad_request" }, 400);
    const check = checkUploadRequest(body.filename, body.contentType, body.size);
    if (!check.ok) return c.json({ error: check.reason }, check.reason === "too_large" ? 413 : 400);

    // Row-level security decides whether this project exists for this user: same answer for "not yours" and "missing".
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);

    const fingerprint = body.resumable === true && typeof body.fingerprint === "string" && /^[0-9a-f]{64}$/.test(body.fingerprint) ? body.fingerprint : null;
    // The same bytes, already part of the way into this project (sent from another device, or this browser forgot):
    // continue that one. One that has been active just now is left to whoever is sending it.
    if (fingerprint) {
      const earlier = await d.db.findUpload({ ownerId: project.owner_id, projectId, fingerprint, size: body.size, kind: check.kind === "audio" ? "audio" : "video" });
      if (earlier) {
        const seen = Date.parse(earlier.upload_seen_at ?? earlier.created_at ?? "");
        if (d.now() - seen < UPLOAD_ACTIVE_MS) return c.json({ error: "upload_elsewhere" }, 409);
        return c.json({ assetId: earlier.id, resume: true }, 200);
      }
    }

    const made = await d.db.reserveAsset({ project_id: projectId, owner_id: project.owner_id, filename: cleanFilename(body.filename), content_type: check.contentType, size_bytes: body.size, ext: check.ext, ...(check.kind === "audio" ? { kind: "audio" as const } : {}) });
    if (made.code !== "ok") return c.json({ error: made.code }, 403);
    const asset = made.asset;
    const key = keys.original(assetPrefix(asset.owner_id, asset.project_id, asset.id), asset.ext);
    // In parts, so a dropped connection costs one part and not the whole file, and choosing the file again continues
    // this record instead of making a second one. A small file is one part. Only for a page that says it can (an older
    // one expects a single link).
    if (body.resumable === true) {
      try {
        await d.db.updateAsset(asset.id, { upload_id: await d.storage.createMultipart(key, check.contentType), ...(fingerprint ? { fingerprint } : {}) });
      } catch (e) {
        await d.db.deleteAsset(asset.id); // nothing was sent: do not keep its space
        console.error("multipart create failed", e instanceof Error ? e.message : "unknown");
        return c.json({ error: "storage_failed" }, 502);
      }
      return c.json({ assetId: asset.id, multipart: { partSize: LIMITS.uploadPartBytes, parts: partCount(body.size) } }, 201);
    }
    // The link stays good after a delete, so the record says until when.
    const linkUntil = new Date(d.now() + LIMITS.presignTtlSec * 1000).toISOString();
    await d.db.updateAsset(asset.id, { link_until: linkUntil });
    const uploadUrl = await d.storage.presignPut(key, check.contentType, body.size, LIMITS.presignTtlSec);
    return c.json({ assetId: asset.id, uploadUrl, headers: { "content-type": check.contentType }, expiresIn: LIMITS.presignTtlSec }, 201);
  });

  /** The person's own file that is still being sent in parts, or the reason there is none. */
  const unfinished = async (d: Deps, token: string, userId: string, assetId: string) => {
    if (!isUuid(assetId)) return "not_found" as const;
    const asset = await d.db.userAsset(token, assetId);
    if (!asset || asset.owner_id !== userId) return "not_found" as const;
    if (asset.status !== "uploading" || !asset.upload_id) return "not_uploading" as const;
    return { asset, uploadId: asset.upload_id, key: originalKey(asset) };
  };
  /** Still being worked on: the sweeper leaves it alone. (A failure here must not stop the upload.) */
  const stillSending = (d: Deps, assetId: string) => d.db.updateAsset(assetId, { upload_seen_at: new Date(d.now()).toISOString() })
    .catch((e: unknown) => console.error("upload activity", e instanceof Error ? e.message : "unknown"));

  // Which parts have arrived, to continue an upload.
  app.get("/api/assets/:assetId/upload", async (c) => {
    const d = getDeps();
    const u = await unfinished(d, c.get("token"), c.get("userId"), c.req.param("assetId"));
    if (typeof u === "string") return c.json({ error: u }, u === "not_found" ? 404 : 409);
    await stillSending(d, u.asset.id);
    const size = u.asset.size_bytes;
    let parts = await d.storage.listParts(u.key, u.uploadId);
    if (!parts) {
      // Already put together by a call whose answer was lost: nothing is left to send.
      if ((await d.storage.head(u.key))?.size !== size) return c.json({ error: "upload_missing" }, 409);
      parts = Array.from({ length: partCount(size) }, (_, i) => ({ number: i + 1, size: partSize(size, i + 1), etag: "" }));
    }
    return c.json({
      partSize: LIMITS.uploadPartBytes, parts: partCount(size), size,
      done: parts.filter((p) => p.number <= partCount(size) && p.size === partSize(size, p.number)).map((p) => p.number),
    });
  });

  // Signed links for some of the parts.
  app.post("/api/assets/:assetId/parts", async (c) => {
    const d = getDeps();
    const raw = await readLimited(c.req.raw, 1024);
    let body: { numbers?: unknown } | null = null;
    if (raw !== "too_large") try { body = JSON.parse(raw); } catch { /* refused below */ }
    const u = await unfinished(d, c.get("token"), c.get("userId"), c.req.param("assetId"));
    if (typeof u === "string") return c.json({ error: u }, u === "not_found" ? 404 : 409);
    const numbers = body?.numbers;
    const total = partCount(u.asset.size_bytes);
    if (!Array.isArray(numbers) || numbers.length === 0 || numbers.length > LIMITS.maxPartsPerRequest
      || !numbers.every((n) => Number.isInteger(n) && n >= 1 && n <= total)) return c.json({ error: "bad_request" }, 400);
    await stillSending(d, u.asset.id);
    const urls: Record<number, string> = {};
    for (const n of numbers as number[]) urls[n] = await d.storage.presignPart(u.key, u.uploadId, n, partSize(u.asset.size_bytes, n), LIMITS.presignTtlSec);
    return c.json({ urls });
  });

  // 2) Tell us the upload finished. We verify the object, then queue the media job. Idempotent.
  app.post("/api/assets/:assetId/complete", async (c) => {
    const d = getDeps();
    const assetId = c.req.param("assetId");
    if (!isUuid(assetId)) return c.json({ error: "not_found" }, 404);
    const asset = await d.db.userAsset(c.get("token"), assetId);
    if (!asset || asset.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    // "uploaded" goes on: a first call may have stopped between saving that and creating the job.
    if (asset.status !== "uploading" && asset.status !== "uploaded") return c.json({ status: asset.status }, 200); // already processed

    if (asset.status === "uploading") {
      const done = await finishUpload(d, asset);
      if (done === "missing") return c.json({ error: "upload_missing" }, 409);
      if (done === "incomplete") return c.json({ error: "upload_incomplete" }, 409);
      if (done === "mismatch") return c.json({ error: "size_mismatch" }, 422);
      if (done === "moved") return c.json({ status: (await d.db.getAsset(asset.id))?.status ?? "failed" }, 200);
    }
    const job = await d.db.createJobIfNone(asset.id, asset.owner_id);
    if (!job) return c.json({ status: "uploaded", jobId: null }, 200);
    await dispatch(d, { jobId: job.id });
    return c.json({ status: "uploaded", jobId: job.id }, 202);
  });

  // Try a clip again after a failure that was not the file's fault (its file is still there).
  app.post("/api/assets/:assetId/retry", async (c) => {
    const d = getDeps();
    const assetId = c.req.param("assetId");
    if (!isUuid(assetId)) return c.json({ error: "not_found" }, 404);
    const asset = await d.db.userAsset(c.get("token"), assetId);
    if (!asset || asset.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (asset.status !== "failed") return c.json({ error: "not_failed" }, 409);
    if (!(TRANSIENT_JOB_ERRORS as readonly string[]).includes(asset.error ?? "")) return c.json({ error: "not_retryable" }, 409);
    const head = await d.storage.head(keys.original(assetPrefix(asset.owner_id, asset.project_id, asset.id), asset.ext));
    if (!head || (asset.source_etag && head.etag !== asset.source_etag)) return c.json({ error: "upload_missing" }, 409);
    const spent = await d.db.spend(asset.owner_id, "retry", 1, LIMITS.maxMediaRetriesPerDay);
    if (!spent) return c.json({ error: "daily_limit" }, 429);
    if (!(await refundOnError(d, spent, () => d.db.retryAsset(asset.id)))) {
      await d.db.unspend(spent);
      return c.json({ error: "not_failed" }, 409);
    }
    const job = await refundOnError(d, spent, () => d.db.createJobIfNone(asset.id, asset.owner_id, "process_media", undefined, spent));
    if (job) await dispatch(d, { jobId: job.id }); // none: a job is already live, or the sweeper will make one
    return c.json({ status: "uploaded", jobId: job?.id ?? null }, 202);
  });

  // Make a clip again from another of its sound tracks (a screen recorder's microphone, not its system sound, say).
  app.post("/api/assets/:assetId/sound-track", async (c) => {
    const d = getDeps();
    const assetId = c.req.param("assetId");
    if (!isUuid(assetId)) return c.json({ error: "not_found" }, 404);
    const raw = await readLimited(c.req.raw, 200);
    let body: { track?: unknown } | null = null;
    if (raw !== "too_large") try { body = JSON.parse(raw); } catch { /* refused below */ }
    const asset = await d.db.userAsset(c.get("token"), assetId);
    if (!asset || asset.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (asset.status !== "ready") return c.json({ error: "not_ready", status: asset.status }, 409);
    // The track already in use may be asked for again: that is how a change that stopped half way is put right.
    const track = asset.sound_tracks?.find((t) => t.index === body?.track)?.index;
    if (track === undefined) return c.json({ error: "bad_request" }, 400);
    const live = await Promise.all((["process_media", "transcribe", "faces"] as const).map((kind) => d.db.liveJob(asset.id, kind)));
    if (live.some(Boolean)) return c.json({ error: "asset_busy" }, 409);
    if (await d.db.assetInLiveExport(asset.id)) return c.json({ error: "asset_in_export" }, 409);
    const head = await d.storage.head(keys.original(assetPrefix(asset.owner_id, asset.project_id, asset.id), asset.ext));
    if (!head || (asset.source_etag && head.etag !== asset.source_etag)) return c.json({ error: "upload_missing" }, 409);
    // It is a second run of the processing, so it counts like one that is tried again.
    const spent = await d.db.spend(asset.owner_id, "retry", 1, LIMITS.maxMediaRetriesPerDay);
    if (!spent) return c.json({ error: "daily_limit" }, 429);
    const job = await refundOnError(d, spent, () => d.db.createJobIfNone(asset.id, asset.owner_id, "process_media", { soundTrack: track }, spent));
    if (!job) {
      await d.db.unspend(spent);
      return c.json({ error: "asset_busy" }, 409);
    }
    await dispatch(d, { jobId: job.id });
    return c.json({ status: "queued", jobId: job.id }, 202);
  });

  // The file as it was sent, to save on this device again.
  app.get("/api/assets/:assetId/original", async (c) => {
    const d = getDeps();
    const assetId = c.req.param("assetId");
    if (!isUuid(assetId)) return c.json({ error: "not_found" }, 404);
    const asset = await d.db.userAsset(c.get("token"), assetId);
    if (!asset || asset.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (asset.status === "uploading") return c.json({ error: "not_ready" }, 409);
    const key = originalKey(asset);
    // A file refused for its own fault has been removed.
    if (!(await d.storage.head(key))) return c.json({ error: "files_removed" }, 410);
    return c.json({ url: await d.storage.presignGet(key, LIMITS.playbackTtlSec, asset.filename), expiresInSec: LIMITS.playbackTtlSec });
  });

  // Delete one clip or sound. Its files go through the sweeper (a database trigger lists them).
  app.delete("/api/assets/:assetId", async (c) => {
    const d = getDeps();
    const assetId = c.req.param("assetId");
    if (!isUuid(assetId)) return c.json({ error: "not_found" }, 404);
    const asset = await d.db.userAsset(c.get("token"), assetId);
    if (!asset || asset.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    // Asked before anything is rewritten: a refused delete must leave the project as it was.
    if (await d.db.assetInLiveExport(assetId)) return c.json({ error: "asset_in_export" }, 409);
    let documentChanged = false;
    /** The saved file cannot be read, so it is not rewritten. The database still refuses a file that it names. */
    let unreadable = false;
    const row = await d.db.userDocument(c.get("token"), asset.project_id);
    if (row && row.owner_id === c.get("userId")) {
      // Written by a newer version of the app: rewriting it here would drop what this one does not know.
      if (unknownFields(row.document).length) return c.json({ error: "newer_app" }, 422);
      const parsed = parseDocument(row.document);
      unreadable = !parsed.ok;
      const without = parsed.ok ? withoutAsset(parsed.project, assetId) : null;
      if (without === "in_use") return c.json({ error: "asset_in_use" }, 409);
      if (without) {
        // Only words that are in no clip are left: take them out, or every later save would name a missing asset.
        const saved = await d.db.saveDocument({ projectId: asset.project_id, ownerId: asset.owner_id, expectedVersion: row.version, version: without.version, document: serializeDocument(without) });
        if (saved === "conflict" || saved === "unknown_asset") return c.json({ error: "conflict" }, 409); // the project or its clips moved meanwhile
        if (saved === "refused") return c.json({ error: "invalid_project" }, 422);
        documentChanged = true;
      }
    }
    const running = (await Promise.all([d.db.liveJob(assetId, "process_media"), d.db.liveJob(assetId, "faces")])).flatMap((j) => (j ? [j.id] : []));
    // A save from another tab may have put the clip into the project since it was read above.
    if ((await d.db.deleteAsset(assetId)) === "in_use") {
      if (await d.db.assetInLiveExport(assetId)) return c.json({ error: "asset_in_export" }, 409);
      return unreadable ? c.json({ error: "invalid_project" }, 422) : c.json({ error: "asset_in_use" }, 409);
    }
    await Promise.all(running.map((id) => stopContainer(d, id)));
    // Parts of an unfinished upload are not objects yet, so the sweeper cannot see them. After the row, so that a
    // refused delete keeps them. (If this fails, the bucket's own rule removes them after 7 days.)
    if (asset.status === "uploading" && asset.upload_id) {
      await d.storage.abortMultipart(keys.original(assetPrefix(asset.owner_id, asset.project_id, asset.id), asset.ext), asset.upload_id)
        .catch((e: unknown) => console.error("multipart abort failed", e instanceof Error ? e.message : "unknown"));
    }
    return c.json({ deleted: true, documentChanged });
  });

  // Delete the account and everything in it. The database cascades; triggers list the files for the sweeper.
  app.delete("/api/account", async (c) => {
    const d = getDeps();
    const raw = await readLimited(c.req.raw, 100);
    let body: { confirm?: unknown } | null = null;
    if (raw !== "too_large") try { body = JSON.parse(raw); } catch { /* refused below */ }
    if (body?.confirm !== "delete") return c.json({ error: "bad_request" }, 400);
    // Read first: the rows are gone afterwards. Failing to read them must not keep the account alive.
    const running = await d.db.liveContainerIds(c.get("userId")).catch(() => []);
    await d.db.deleteUser(c.get("userId"));
    await Promise.all(running.map((id) => stopContainer(d, id)));
    return c.json({ deleted: true });
  });

  // 3) Signed playback URLs. Keys are derived from ids, never read from the database.
  app.get("/api/assets/:assetId/playback", async (c) => {
    const d = getDeps();
    const assetId = c.req.param("assetId");
    if (!isUuid(assetId)) return c.json({ error: "not_found" }, 404);
    const asset = await d.db.userAsset(c.get("token"), assetId);
    if (!asset || asset.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (asset.status !== "ready") return c.json({ error: "not_ready", status: asset.status }, 409);
    const p = assetPrefix(asset.owner_id, asset.project_id, asset.id);
    if (asset.kind === "audio") {
      // A music file has no picture: the preview plays its stereo copy.
      const [audioUrl, waveformUrl] = await Promise.all([d.storage.presignGet(keys.audio(p), LIMITS.playbackTtlSec), d.storage.presignGet(keys.waveform(p), LIMITS.playbackTtlSec)]);
      return c.json({ kind: "audio", audioUrl, waveformUrl, expiresIn: LIMITS.playbackTtlSec, durationMs: asset.duration_ms });
    }
    const [videoUrl, waveformUrl] = await Promise.all([
      d.storage.presignGet(keys.proxy(p), LIMITS.playbackTtlSec),
      asset.has_audio ? d.storage.presignGet(keys.waveform(p), LIMITS.playbackTtlSec) : Promise.resolve(null),
    ]);
    return c.json({ videoUrl, waveformUrl, expiresIn: LIMITS.playbackTtlSec, durationMs: asset.duration_ms, width: asset.width, height: asset.height });
  });

  // 4) Start transcription of a processed clip. Costs money per minute, so it is always an explicit click.
  app.post("/api/assets/:assetId/transcribe", async (c) => {
    const d = getDeps();
    const assetId = c.req.param("assetId");
    if (!isUuid(assetId)) return c.json({ error: "not_found" }, 404);
    let body: unknown;
    const text = await readLimited(c.req.raw, 1000);
    if (text === "too_large") return c.json({ error: "bad_request" }, 400);
    if (text.trim() !== "") { try { body = JSON.parse(text); } catch { return c.json({ error: "bad_request" }, 400); } }
    const check = checkTranscribeParams(body);
    if (!check.ok) return c.json({ error: "bad_request" }, 400);

    const asset = await d.db.userAsset(c.get("token"), assetId);
    if (!asset || asset.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (asset.status !== "ready") return c.json({ error: "not_ready", status: asset.status }, 409);
    if (asset.kind === "audio") return c.json({ error: "not_a_clip" }, 409); // music is never transcribed (it costs money and has no speech to edit)
    if (!asset.has_audio) return c.json({ error: "no_audio" }, 409);
    // Its sound is being changed: what would be sent now is about to be replaced.
    if (await d.db.liveJob(asset.id, "process_media")) return c.json({ error: "asset_busy" }, 409);
    // The track the sound was actually made from, so a transcript is known by it.
    const params = { ...check.params, ...(typeof asset.sound_used === "number" ? { soundTrack: asset.sound_used } : {}) };
    if (await d.db.hasTranscript(asset.id)) {
      if (!check.params.replace) return c.json({ error: "already_transcribed" }, 409);
      // The same question would get the same transcript back.
      const had = await d.db.transcriptLanguages({ assetId: asset.id });
      const same = (a: readonly string[], b: readonly string[]) => [...a].sort().join() === [...b].sort().join();
      if (had && (had.sound_track ?? null) === (params.soundTrack ?? null) && had.main_language === params.mainLanguage && same(had.secondary_languages, params.secondaryLanguages)) return c.json({ error: "same_languages" }, 409);
    }

    // Already being transcribed: that job is the answer, whatever is left of the day's allowance.
    if (await d.db.liveJob(asset.id, "transcribe")) return c.json({ status: "already_running", jobId: null }, 202);
    // Say now, before anything is paid for, when the transcript could not be saved.
    const durationMs = asset.duration_ms ?? 0;
    if (!(await hasRoomFor(d, c.get("token"), asset.project_id, asset.id, durationMs))) return c.json({ error: "project_full" }, 409);
    // An answer already paid for is used again, so it takes nothing from the day's allowance.
    const stored = await storedAnswer(d, assetPrefix(asset.owner_id, asset.project_id, asset.id), params).catch(() => null);
    if (!stored && !(await mayLoseMore(asset.owner_id, d))) return c.json({ error: "transcribe_failing" }, 429);
    const spent = await d.db.spend(asset.owner_id, "transcribe_ms", stored ? 0 : durationMs, LIMITS.maxTranscribeMsPerDay);
    if (!spent) return c.json({ error: "daily_limit" }, 429);
    const job = await refundOnError(d, spent, () => d.db.createJobIfNone(asset.id, asset.owner_id, "transcribe", params, spent));
    if (!job) {
      await d.db.unspend(spent);
      return c.json({ status: "already_running", jobId: null }, 202); // a live transcription job exists
    }
    await dispatch(d, { jobId: job.id });
    return c.json({ status: "queued", jobId: job.id }, 202);
  });

  // 5) The transcript's tokens, for the browser to merge into the project. Row-level security decides what exists.
  app.get("/api/assets/:assetId/transcript", async (c) => {
    const d = getDeps();
    const assetId = c.req.param("assetId");
    if (!isUuid(assetId)) return c.json({ error: "not_found" }, 404);
    const asset = await d.db.userAsset(c.get("token"), assetId);
    if (!asset || asset.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    const t = await d.db.userTranscript(c.get("token"), assetId);
    if (!t || t.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    return c.json({ assetId, language: t.language, warnings: t.warnings, audioMs: t.audio_ms, wordCount: t.word_count, tokens: protectRealWords(t.tokens, t.language) });
  });

  // 5b) Session 14: find faces in a processed clip, for Auto-reframe. Free to us apart from container time, but still an explicit click.
  app.post("/api/assets/:assetId/faces", async (c) => {
    const d = getDeps();
    const assetId = c.req.param("assetId");
    if (!isUuid(assetId)) return c.json({ error: "not_found" }, 404);
    const asset = await d.db.userAsset(c.get("token"), assetId);
    if (!asset || asset.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (asset.status !== "ready") return c.json({ error: "not_ready", status: asset.status }, 409);
    if (asset.kind === "audio") return c.json({ error: "not_a_clip" }, 409);
    const asked = await faceRanges(c.req.raw, asset.duration_ms ?? 0);
    if (asked === "bad") return c.json({ error: "bad_request" }, 400);
    if (asked === "too_long") return c.json({ error: "choose_part" }, 422);
    // Both report how far they are in the same place, so one at a time.
    if (await d.db.liveJob(asset.id, "process_media")) return c.json({ error: "asset_busy" }, 409);
    // Already being searched: that job is the answer, whatever is left of the day's allowance.
    if (await d.db.liveJob(asset.id, "faces")) return c.json({ status: "already_running", jobId: null }, 202);
    const spent = await d.db.spend(asset.owner_id, "faces", 1, LIMITS.maxFaceRunsPerDay);
    if (!spent) return c.json({ error: "daily_limit" }, 429);
    const job = await refundOnError(d, spent, () => d.db.createJobIfNone(asset.id, asset.owner_id, "faces", asked ?? undefined, spent));
    if (!job) {
      await d.db.unspend(spent);
      return c.json({ status: "already_running", jobId: null }, 202);
    }
    await dispatch(d, { jobId: job.id });
    return c.json({ status: "queued", jobId: job.id }, 202);
  });

  // Stop looking for faces. The day's allowance comes back only if nothing ran; otherwise the work may have been done.
  app.post("/api/assets/:assetId/faces/cancel", async (c) => {
    const d = getDeps();
    const assetId = c.req.param("assetId");
    if (!isUuid(assetId)) return c.json({ error: "not_found" }, 404);
    const asset = await d.db.userAsset(c.get("token"), assetId);
    if (!asset || asset.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    const patch = { status: "failed", error: "cancelled", finished_at: new Date(d.now()).toISOString() };
    // The row can move (queued -> running) between reading and writing, so look again rather than guess.
    for (let i = 0; i < 3; i++) {
      const job = await d.db.liveJob(asset.id, "faces");
      if (!job) break;
      if (await d.db.updateIfUnchanged("jobs", job, patch)) {
        if (neverRan(job)) await refund(d, job.spend_id);
        await stopContainer(d, job.id);
        // The next search must not start by showing how far this one got.
        if (asset.status === "ready") await d.storage.delete(keys.mediaProgress(assetPrefix(asset.owner_id, asset.project_id, asset.id))).catch(() => {});
        return c.json({ status: "cancelled" }, 200);
      }
    }
    return c.json({ error: "not_running" }, 409);
  });

  // The faces found, if a job has finished. The file is re-checked here: the browser never receives anything that is not a valid track.
  app.get("/api/assets/:assetId/faces", async (c) => {
    const d = getDeps();
    const assetId = c.req.param("assetId");
    if (!isUuid(assetId)) return c.json({ error: "not_found" }, 404);
    const asset = await d.db.userAsset(c.get("token"), assetId);
    if (!asset || asset.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    const bytes = await d.storage.getBytes(keys.faces(assetPrefix(asset.owner_id, asset.project_id, asset.id)));
    if (!bytes) return c.json({ error: "not_found" }, 404);
    let parsed: ReturnType<typeof parseFaceTrack>;
    try { parsed = parseFaceTrack(JSON.parse(new TextDecoder().decode(bytes))); } catch { return c.json({ error: "bad_track" }, 502); }
    if (!parsed.ok) return c.json({ error: "bad_track" }, 502);
    return c.json(parsed.track);
  });

  // 6) Saved project document: read, and write with an optimistic version check.
  app.get("/api/projects/:projectId/document", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    const row = await d.db.userDocument(c.get("token"), projectId);
    if (!row || row.owner_id !== c.get("userId")) return c.json({ version: null, document: null });
    return c.json({ version: row.version, document: row.document });
  });

  // For a project that can no longer be read: whether there is an earlier copy that can, and what a repair of the file
  // itself would have to leave out (null = it cannot be repaired). Either way also takes out what uses a file that has
  // been deleted since: how many such files, so that the person knows before choosing.
  app.get("/api/projects/:projectId/document/backup", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    const backup = await d.db.userDocumentBackup(c.get("token"), projectId);
    const copy = backup?.previous_document != null && !unknownFields(backup.previous_document).length ? parseDocument(backup.previous_document) : null;
    const row = await d.db.userDocument(c.get("token"), projectId);
    const unreadable = row && row.owner_id === c.get("userId") && !parseDocument(row.document).ok;
    const repaired = unreadable ? salvageDocument(row.document) : null;
    const own = new Set(copy?.ok || repaired ? await d.db.assetIdsInProject(projectId) : []);
    const gone = (p: Project) => withoutMissingAssets(p, own).removed;
    return c.json({
      savedAt: copy?.ok ? backup!.previous_saved_at : null, lost: repaired?.lost ?? null,
      copyGone: copy?.ok ? gone(copy.project) : 0, repairGone: repaired ? gone(repaired.project) : 0,
    });
  });

  // The files put aside when an unreadable project was restored or repaired: whether there are any, and on request the
  // files themselves. Nothing here writes: putting the earlier copy back is an ordinary edit in the editor, so Undo works.
  app.get("/api/projects/:projectId/document/set-aside", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    const at = await d.db.userSetAsideAt(c.get("token"), projectId);
    const older = at ? await d.db.userSetAsideOlder(c.get("token"), projectId) : [];
    return c.json({ at, ...(older.length ? { older } : {}) });
  });
  app.get("/api/projects/:projectId/document/set-aside/files", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    // One set aside before the latest, by its number in the list above.
    const older = c.req.query("older");
    if (older !== undefined && !/^[1-9]\d{0,14}$/.test(older)) return c.json({ error: "not_found" }, 404);
    const row = older === undefined ? await d.db.userSetAside(c.get("token"), projectId) : await d.db.userSetAsideCopy(c.get("token"), projectId, Number(older));
    if (!row?.set_aside_at) return c.json({ error: "not_found" }, 404);
    return c.json({ at: row.set_aside_at, document: row.set_aside_document, previous: row.set_aside_previous_document ?? null, previousSavedAt: row.set_aside_previous_saved_at });
  });

  /**
   * Put something readable where the saved project cannot be read: a working one is never replaced this way. The file as
   * it was is set aside in the same write, so it is still there for a later version that can read it.
   */
  const replaceUnreadable = async (c: Context<Ctx>, pick: (row: DocumentRow) => Promise<Project | null>, none: "no_backup" | "cannot_repair") => {
    const d = getDeps();
    const projectId = c.req.param("projectId")!;
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    const row = await d.db.userDocument(c.get("token"), projectId);
    if (!row || row.owner_id !== c.get("userId")) return c.json({ error: none }, 404);
    if (unknownFields(row.document).length) return c.json({ error: "newer_app" }, 422);
    if (parseDocument(row.document).ok) return c.json({ error: "readable" }, 409);
    const picked = await pick(row);
    if (!picked) return c.json({ error: none }, 404);
    const own = new Set(await d.db.assetIdsInProject(projectId));
    const restored: Project = { ...withoutMissingAssets(picked, own).project, version: row.version + 1 };
    const saved = await d.db.saveDocument({ projectId, ownerId: project.owner_id, expectedVersion: row.version, version: restored.version, document: serializeDocument(restored), setAside: row.document });
    // "unknown_asset": a file was deleted while this ran; asking again leaves it out.
    if (saved === "conflict" || saved === "unknown_asset") return c.json({ error: "conflict" }, 409);
    if (saved === "refused") return c.json({ error: "invalid_project" }, 422);
    return c.json({ version: restored.version });
  };

  // Put the earlier copy back.
  app.post("/api/projects/:projectId/document/restore", (c) => replaceUnreadable(c, async (row) => {
    const backup = await getDeps().db.userDocumentBackup(c.get("token"), row.project_id);
    if (backup?.previous_document == null || unknownFields(backup.previous_document).length) return null;
    const parsed = parseDocument(backup.previous_document);
    return parsed.ok ? parsed.project : null;
  }, "no_backup"));

  // Or keep the newest file and leave out only what is wrong in it.
  app.post("/api/projects/:projectId/document/repair", (c) => replaceUnreadable(c, async (row) => salvageDocument(row.document)?.project ?? null, "cannot_repair"));

  // The files a project has, for a page about to put back a copy that may name deleted ones.
  app.get("/api/projects/:projectId/assets", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    return c.json({ ids: await d.db.assetIdsInProject(projectId) });
  });

  app.put("/api/projects/:projectId/document", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);

    const raw = await readLimited(c.req.raw, LIMITS.maxDocumentBodyBytes);
    if (raw === "too_large") return c.json({ error: "document_too_large" }, 413);
    let body: { expectedVersion?: unknown; document?: unknown };
    try { body = JSON.parse(raw); } catch { return c.json({ error: "bad_request" }, 400); }
    if (typeof body !== "object" || body === null || Array.isArray(body)) return c.json({ error: "bad_request" }, 400);
    const expected = body.expectedVersion;
    if (expected !== null && !(typeof expected === "number" && Number.isInteger(expected) && expected >= 0 && expected <= DOCUMENT_LIMITS.maxVersion)) return c.json({ error: "bad_request" }, 400);

    // Same answer for "not yours" and "missing".
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);

    // A page newer than this server would have its new fields dropped without a word. Say so instead.
    const unknown = unknownFields(body.document);
    if (unknown.length) return c.json({ error: "newer_app", detail: unknown.join(", ") }, 422);
    const parsed = parseDocument(body.document);
    if (!parsed.ok) return parsed.reason === "document_too_big" ? c.json({ error: "document_too_large" }, 413) : c.json({ error: "invalid_document", detail: parsed.reason }, 400);
    const version = parsed.project.version;
    if (expected !== null && version <= expected) return c.json({ error: "bad_version" }, 400);

    const stored = serializeDocument(parsed.project);

    // A document may only mention assets of this very project (so it can never name someone else's clip).
    const own = new Set(await d.db.assetIdsInProject(projectId));
    if (!documentAssetIds(parsed.project).every((id) => own.has(id))) return c.json({ error: "unknown_asset" }, 400);
    // Session 13: the music is a music file, and no clip or word is. Asked only when there is music, so saves without it cost nothing extra.
    // Session 21: nor is B-roll, so it is asked too when there is B-roll.
    // Session 23: an uploaded sound effect is a sound file too.
    // Saved clips are held to the same rule as the timeline on screen.
    const use = documentAssetUse(parsed.project);
    if (use.music || use.sfx.length || [parsed.project, ...(parsed.project.saved?.clips ?? []), parsed.project.saved?.main].some((t) => t?.overlays?.length)) {
      const audio = new Set(await d.db.audioAssetIdsInProject(projectId));
      if (use.music && !audio.has(use.music)) return c.json({ error: "bad_music_asset" }, 400);
      if (use.sfx.some((id) => !audio.has(id))) return c.json({ error: "bad_sfx_asset" }, 400);
      if (use.picture.some((id) => audio.has(id))) return c.json({ error: "bad_music_asset" }, 400);
    }

    // Store the rebuilt document (unknown fields dropped), not what the client sent.
    const saved = await d.db.saveDocument({ projectId, ownerId: project.owner_id, expectedVersion: expected, version, document: stored });
    if (saved === "refused") return c.json({ error: "document_too_large" }, 413);
    if (saved === "unknown_asset") return c.json({ error: "unknown_asset" }, 400); // deleted while this save was on its way
    if (saved === "conflict") {
      // The same save sent again after its answer was lost: it is already there, so say so.
      const now = await d.db.userDocument(c.get("token"), projectId);
      if (!now || now.version !== version || !sameJson(now.document, stored)) return c.json({ error: "conflict" }, 409);
    }
    return c.json({ version });
  });

  // ---- Session 25: command bar ----

  const costOf = (m: { provider: string; model: string }, input: number, output: number) => {
    const price = findPlannerModel(m.provider, m.model);
    return { input_tokens: input, output_tokens: output, cost_usd: price ? planCostUsd(price, input, output) : null };
  };
  /** Writes the log row first, then counts, so that requests sent together cannot slip past the daily limit. */
  async function startCommand(d: Deps, entry: Omit<CommandLog, "outcome" | "input_tokens" | "output_tokens" | "audio_ms" | "cost_usd">, perDay: number = LIMITS.maxCommandsPerDay): Promise<string | null> {
    const now = d.now();
    const id = await d.db.addCommandLog({ ...entry, outcome: "pending", input_tokens: null, output_tokens: null, audio_ms: null, cost_usd: null }, new Date(now).toISOString());
    if ((await d.db.commandCountSince(entry.owner_id, entry.kind, new Date(now - 86_400_000).toISOString())) <= perDay) return id;
    await d.db.updateCommandLog(id, { outcome: "limit" });
    return null;
  }
  /** A log that cannot be finished must not lose an answer that was already paid for. */
  const finishCommand = async (d: Deps, id: string, patch: Partial<CommandLog>) => {
    try { await d.db.updateCommandLog(id, patch); } catch (e) { console.error("command log", e instanceof Error ? e.message : "unknown"); }
  };

  /** Closes the log row of a model call that gave no reply, and says what to tell the person. */
  async function plannerFailed(d: Deps, id: string, planner: Planner, prompt: PlanRequest, e: unknown) {
    // Only the code and status: a provider's error body can repeat the script.
    console.error("planner", e instanceof PlannerError ? `${e.code} ${e.status ?? ""}` : "unknown");
    const failed = e instanceof PlannerError ? e : null;
    // Billed, or possibly billed, with no count from the provider: the input is estimated at four characters a token.
    const estimate = () => costOf(planner, Math.ceil((prompt.system.length + prompt.user.length) / 4), 0);
    if (failed?.code === "timeout") {
      await finishCommand(d, id, { outcome: "timeout", ...estimate() });
      return { code: "planner_timeout", status: 504 } as const;
    }
    if (failed?.code === "lost" || (failed?.code === "bad_response" && !failed.usage)) {
      await finishCommand(d, id, { outcome: "provider_error", ...estimate() });
      return { code: "planner_lost", status: 502 } as const;
    }
    const keyRefused = failed?.status === 401 || failed?.status === 402 || failed?.status === 403 || failed?.reason === "quota";
    // Any other refusal of the request itself is the setup (a model name, a setting): nothing was done or billed.
    const misSet = !keyRefused && failed?.code === "http" && failed.status !== undefined && failed.status < 500 && ![408, 425, 429].includes(failed.status);
    const unserved = keyRefused || misSet || failed?.code === "network" || (failed?.status !== undefined && (failed.status === 429 || failed.status >= 500));
    await finishCommand(d, id, { outcome: unserved ? "unavailable" : "provider_error", ...(failed?.usage ? costOf(planner, failed.usage.inputTokens, failed.usage.outputTokens) : {}) });
    return { code: keyRefused ? "planner_auth" : misSet ? "planner_setup" : "planner_unavailable", status: 502 } as const;
  }

  // The parts of a long recording that could stand alone. The model only reads; nothing in the project changes here.
  app.post("/api/projects/:projectId/moments", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const raw = await readLimited(c.req.raw, 4096);
    if (raw === "too_large") return c.json({ error: "bad_request" }, 400);
    let body: { assetId?: unknown; length?: unknown; focus?: unknown } | null;
    try { body = JSON.parse(raw); } catch { return c.json({ error: "bad_request" }, 400); }
    const assetId = typeof body?.assetId === "string" ? body.assetId : "";
    const length = body?.length;
    const focus = typeof body?.focus === "string" ? body.focus.trim() : "";
    if (!isUuid(assetId) || !isMomentLength(length) || focus.length > MOMENT_LIMITS.maxFocus) return c.json({ error: "bad_request" }, 400);
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (!d.momentsPlanner) return c.json({ error: "moments_not_configured" }, 503);
    const row = await d.db.userDocument(c.get("token"), projectId);
    if (!row || row.owner_id !== c.get("userId")) return c.json({ error: "no_script" }, 409);
    const parsed = parseDocument(row.document);
    if (!parsed.ok) return c.json({ error: "invalid_project" }, 422);
    const lines = transcriptLines(parsed.project, assetId);
    if (lines.length === 0) return c.json({ error: "no_script" }, 409);
    if (lines.reduce((n, l) => n + l.text.split(" ").length, 0) > MOMENT_LIMITS.maxWords) return c.json({ error: "script_too_long" }, 422);

    const planner = d.momentsPlanner;
    const id = await startCommand(d, { owner_id: project.owner_id, project_id: projectId, kind: "moments", provider: planner.provider, model: planner.model }, LIMITS.maxMomentSearchesPerDay);
    if (!id) return c.json({ error: "moments_limit" }, 429);
    // An hour of talk is read in one go, which takes far longer than a command and answers at greater length.
    const prompt: PlanRequest = { ...momentsPrompt(lines, length, focus), maxOutputTokens: 16_000, effort: "medium", timeoutMs: MOMENTS_TIMEOUT_MS };
    let reply;
    try { reply = await planner.plan(prompt); } catch (e) {
      const { code, status } = await plannerFailed(d, id, planner, prompt, e);
      return c.json({ error: code }, status);
    }
    const usage = costOf(planner, reply.inputTokens, reply.outputTokens);
    if (reply.stopped) {
      await finishCommand(d, id, { ...usage, outcome: "bad_output" });
      return c.json({ error: reply.stopped === "length" ? "moments_cut_off" : "moments_refused" }, 422);
    }
    const items = parseMoments(reply.text, lines, length);
    await finishCommand(d, id, { ...usage, outcome: !items ? "bad_output" : items.length ? "ok" : "refused" });
    if (!items) return c.json({ error: "bad_moments" }, 422);
    // Saved so a reload does not mean paying again. A failed save must not lose the answer that was just paid for.
    let saved = true;
    try { await d.db.saveMoments({ asset_id: assetId, owner_id: project.owner_id, project_id: projectId, length, items }, new Date(d.now()).toISOString()); } catch (e) {
      saved = false;
      console.error("moments save", e instanceof Error ? e.message : "unknown");
    }
    return c.json({ assetId, length, items, saved });
  });

  app.get("/api/projects/:projectId/moments", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    const rows = await d.db.projectMoments(projectId);
    return c.json({ searches: rows.map((r) => ({ assetId: r.asset_id, length: r.length, items: r.items })) });
  });

  // A sentence becomes a list of operations. Nothing is changed here: the browser shows them for review and applies them.
  app.post("/api/projects/:projectId/command", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const raw = await readLimited(c.req.raw, 4096);
    if (raw === "too_large") return c.json({ error: "bad_request" }, 400);
    let body: { command?: unknown; expectedVersion?: unknown } | null;
    try { body = JSON.parse(raw); } catch { return c.json({ error: "bad_request" }, 400); }
    const command = typeof body?.command === "string" ? body.command.trim() : "";
    if (command === "" || command.length > COMMAND_LIMITS.maxCommandChars) return c.json({ error: "bad_request" }, 400);
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (!d.planner) return c.json({ error: "command_not_configured" }, 503);
    const row = await d.db.userDocument(c.get("token"), projectId);
    if (!row || row.owner_id !== c.get("userId")) return c.json({ error: "no_script" }, 409);
    // Line numbers only mean something for the very version the person is looking at.
    if (body!.expectedVersion !== row.version) return c.json({ error: "document_changed" }, 409);
    const parsed = parseDocument(row.document);
    if (!parsed.ok) return c.json({ error: "invalid_project" }, 422);
    const context = commandContext(parsed.project, TEMPLATES);
    if (!context.ok) return c.json({ error: context.reason }, 409);

    const planner = d.planner;
    const id = await startCommand(d, { owner_id: project.owner_id, project_id: projectId, kind: "command", provider: planner.provider, model: planner.model });
    if (!id) return c.json({ error: "command_limit" }, 429);
    const prompt = commandPrompt(command, context.context);
    let reply;
    try { reply = await planner.plan(prompt); } catch (e) {
      const { code, status } = await plannerFailed(d, id, planner, prompt, e);
      return c.json({ error: code }, status);
    }
    const usage = costOf(planner, reply.inputTokens, reply.outputTokens);
    if (reply.stopped) {
      await finishCommand(d, id, { ...usage, outcome: "bad_output" });
      return c.json({ error: reply.stopped === "length" ? "plan_cut_off" : "plan_refused" }, 422);
    }
    const plan = parsePlan(reply.text, parsed.project, TEMPLATES);
    await finishCommand(d, id, { ...usage, outcome: !plan.ok ? "bad_output" : plan.operations.length ? "ok" : "refused" });
    if (!plan.ok) return c.json({ error: "bad_plan" }, 422);
    return c.json({ operations: plan.operations, version: row.version });
  });

  // A short recording becomes text, which the person can fix before sending it. Uses the transcriber of the clips.
  app.post("/api/projects/:projectId/command/voice", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const mime = /^audio\/(webm|mp4|ogg)(;|$)/.exec(c.req.header("content-type") ?? "");
    if (!mime) return c.json({ error: "bad_request" }, 400);
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (!d.planner) return c.json({ error: "command_not_configured" }, 503);
    const data = await readLimitedBytes(c.req.raw, LIMITS.maxVoiceBytes);
    if (data === "too_large") return c.json({ error: "voice_too_long" }, 413);
    if (data.byteLength === 0) return c.json({ error: "bad_request" }, 400);

    const id = await startCommand(d, { owner_id: project.owner_id, project_id: projectId, kind: "voice", provider: "elevenlabs", model: "scribe_v3" });
    if (!id) return c.json({ error: "command_limit" }, 429);
    // Voice has its own daily meter: the length of a recording is only known for certain once the provider has heard it.
    const spent = await d.db.spend(project.owner_id, "voice_ms", LIMITS.voiceReserveMs, LIMITS.maxVoiceMsPerDay);
    if (!spent) {
      await finishCommand(d, id, { outcome: "limit" });
      return c.json({ error: "command_limit" }, 429);
    }
    // The languages of the project's videos are the best guess at the speaker's. Commands are often given in English too.
    const had = await d.db.transcriptLanguages({ projectId }).catch(() => null);
    const main = had?.main_language ?? null;
    const languages = main ? { mainLanguage: main, secondaryLanguages: [...new Set([...had!.secondary_languages, "en"])].filter((l) => l !== main) } : {};
    const costOfVoice = (ms: number) => ({ audio_ms: ms, cost_usd: (ms / 3_600_000) * VOICE_USD_PER_HOUR });
    let result;
    try { result = await d.transcriber.transcribe({ audio: { data, filename: `command.${mime[1]}`, mimeType: `audio/${mime[1]}` }, timeoutMs: VOICE_TIMEOUT_MS, ...languages }); } catch (e) {
      const failed = e instanceof TranscriberError ? e : null;
      console.error("voice", failed ? `${failed.code} ${failed.status ?? ""}` : "unknown");
      // Billed, or possibly billed: the length is not known, so the most a recording should be is recorded.
      if (failed?.code === "timeout" || failed?.code === "bad_response") {
        await finishCommand(d, id, { outcome: failed.code === "timeout" ? "timeout" : "provider_error", ...costOfVoice(LIMITS.voiceReserveMs) });
      } else {
        const refused = failed?.status === 400 || failed?.status === 422;
        await finishCommand(d, id, { outcome: refused && !failed.reason ? "provider_error" : "unavailable" });
        await d.db.unspend(spent).catch((x) => console.error("refund", x instanceof Error ? x.message : "unknown"));
      }
      return c.json({ error: failed?.reason === "quota" ? "voice_quota" : "voice_unavailable" }, 502);
    }
    const reported = (result.raw as { audio_duration_secs?: unknown } | null)?.audio_duration_secs;
    const audioMs = Math.round(typeof reported === "number" ? reported * 1000 : result.words[result.words.length - 1]?.endMs ?? 0);
    if (audioMs > LIMITS.voiceReserveMs) {
      // The browser stops at 15 s, so this did not come from it. It was billed: all of it counts, and none of it is used.
      await d.db.spend(project.owner_id, "voice_ms", audioMs - LIMITS.voiceReserveMs, Number.MAX_SAFE_INTEGER).catch(() => null);
      await finishCommand(d, id, { outcome: "refused", ...costOfVoice(audioMs) });
      return c.json({ error: "voice_too_long" }, 413);
    }
    const text = cutUnits(result.words.map((w) => w.text).join(" ").trim(), COMMAND_LIMITS.maxCommandChars);
    await finishCommand(d, id, { outcome: text ? "ok" : "refused", ...costOfVoice(audioMs) });
    return c.json({ text });
  });

  // ---- Session 8: export ----

  /** A container's own report of how far it is, if it has written one. */
  const percentIn = async (d: Deps, key: string): Promise<number | null> => {
    try {
      const bytes = await d.storage.getBytes(key);
      const percent = bytes ? (JSON.parse(new TextDecoder().decode(bytes)) as { percent?: unknown }).percent : null;
      return typeof percent === "number" && percent >= 0 && percent <= 100 ? Math.floor(percent) : null;
    } catch { return null; }
  };
  const progressOf = (d: Deps, e: { id: string; project_id: string; owner_id: string }): Promise<number | null> =>
    percentIn(d, keys.exportProgress(exportPrefix(e.owner_id, e.project_id, e.id)));

  // How far the processing of one upload, or the search for faces in a finished clip, is.
  app.get("/api/assets/:assetId/progress", async (c) => {
    const d = getDeps();
    const assetId = c.req.param("assetId");
    if (!isUuid(assetId)) return c.json({ error: "not_found" }, 404);
    const asset = await d.db.userAsset(c.get("token"), assetId);
    if (!asset || asset.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    const busy = asset.status === "processing" || (asset.status === "ready" && !!((await d.db.liveJob(asset.id, "process_media")) ?? (await d.db.liveJob(asset.id, "faces"))));
    if (!busy) return c.json({ percent: null });
    return c.json({ percent: await percentIn(d, keys.mediaProgress(assetPrefix(asset.owner_id, asset.project_id, asset.id))) });
  });

  const exportView = (e: { id: string; status: string; attempts: number; attempt_base?: number; error: string | null; doc_version: number; ratio: string; opening: string | null; duration_ms: number | null; video_bytes: number | null; created_at: string; finished_at: string | null; files_removed_at?: string | null }) => ({
    id: e.id, status: e.status, attempts: e.attempts - (e.attempt_base ?? 0), error: e.error, docVersion: e.doc_version, ratio: e.ratio, opening: e.opening ?? null,
    durationMs: e.duration_ms, videoBytes: e.video_bytes, createdAt: e.created_at, finishedAt: e.finished_at, expired: !!e.files_removed_at,
  });

  // Start an export of the SAVED document. `expectedVersion` (what the editor last saved) guards against exporting something older or newer than the person sees.
  app.post("/api/projects/:projectId/exports", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const raw = await readLimited(c.req.raw, 2048);
    if (raw === "too_large") return c.json({ error: "bad_request" }, 400);
    let expected: number | undefined;
    let ratio: Ratio = "9:16";
    let opening: OpeningChoice | null = null;
    let clip: string | null = null;
    if (raw.trim() !== "") {
      let body: { expectedVersion?: unknown; ratio?: unknown; opening?: unknown; clip?: unknown };
      try { body = JSON.parse(raw); } catch { return c.json({ error: "bad_request" }, 400); }
      if (typeof body !== "object" || body === null || Array.isArray(body)) return c.json({ error: "bad_request" }, 400);
      if (body.expectedVersion !== undefined) {
        const v = body.expectedVersion;
        if (!(typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= DOCUMENT_LIMITS.maxVersion)) return c.json({ error: "bad_request" }, 400);
        expected = v;
      }
      if (body.ratio !== undefined) {
        if (!isRatio(body.ratio)) return c.json({ error: "bad_request" }, 400);
        ratio = body.ratio;
      }
      if (body.opening !== undefined) {
        opening = parseOpeningChoice(body.opening);
        if (!opening) return c.json({ error: "bad_request" }, 400);
      }
      if (body.clip !== undefined) {
        if (!isSavedId(body.clip) || opening) return c.json({ error: "bad_request" }, 400);
        clip = body.clip;
      }
    }
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    const row = await d.db.userDocument(c.get("token"), projectId);
    if (!row || row.owner_id !== c.get("userId")) return c.json({ error: "no_document" }, 409);
    if (expected !== undefined && row.version !== expected) return c.json({ error: "document_changed", version: row.version }, 409);

    // Refuse what could never render, now, so the person is told at once and not after a queue wait.
    // Nor render a project from a newer version of the app with parts of it silently missing.
    if (unknownFields(row.document).length) return c.json({ error: "newer_app" }, 422);
    const parsed = parseDocument(row.document);
    if (!parsed.ok) return c.json({ error: "invalid_project" }, 422);
    // Session 24: an opening from the Hook lab is built HERE from the saved project, never sent by the browser, and the
    // result is the snapshot that is rendered (and rendered again on a retry).
    let toRender = parsed.project;
    let document: unknown = row.document;
    if (opening) {
      const made = buildOpening(parsed.project, opening);
      if (!made.ok || !made.changed) return c.json({ error: "opening_unavailable" }, 422);
      const checked = parseDocument(JSON.parse(JSON.stringify(serializeDocument(made.project))));
      if (!checked.ok) return c.json({ error: "opening_unavailable" }, 422);
      toRender = checked.project;
      document = serializeDocument(toRender);
    }
    // Exports of openings are told apart by kind only, so one made from a saved clip would take the whole video's place.
    if (opening && parsed.project.saved?.open !== undefined) return c.json({ error: "opening_in_clip" }, 422);
    // A saved clip is likewise cut out of the saved project here.
    if (clip) {
      const view = viewSaved(parsed.project, clip);
      if (!view) return c.json({ error: "clip_unavailable" }, 422);
      toRender = view;
      document = serializeDocument(view);
    }
    const kind = opening ? opening.kind : clip ? `clip:${clip}` : null;
    const built = planFor(toRender, ratio);
    if (!built.ok) return c.json({ error: built.error }, 422);
    for (const id of planAssetIds(built.plan)) {
      const a = await d.db.getAsset(id);
      if (!a || a.project_id !== projectId || a.owner_id !== project.owner_id || a.status !== "ready") return c.json({ error: "asset_not_ready" }, 409);
      const sfx = planSfxAssetIds(built.plan).includes(id);
      if ((a.kind ?? "video") !== (sfx || id === built.plan.music?.assetId ? "audio" : "video")) return c.json({ error: "asset_not_ready" }, 409);
      if (sfx && (a.duration_ms ?? 0) > SFX_MAX_FILE_MS) return c.json({ error: "sfx_too_long" }, 409);
    }

    // A deleted font is said now, not drawn as something else in the video.
    const wanted = userFontsIn([built.plan.captionStyle, ...(built.plan.titles ?? []).map((t) => t.style)]);
    if (wanted.length) {
      const have = new Set((await d.db.fonts(project.owner_id)).map((f) => f.id));
      if (!wanted.every((id) => have.has(id))) return c.json({ error: "font_missing" }, 422);
    }
    const reserveBytes = exportReserve(built.plan.durationMs, ratio);
    const spent = await d.db.spend(project.owner_id, "export", 1, LIMITS.maxExportsPerDay);
    if (!spent) return c.json({ error: "daily_limit" }, 429);
    let created: ExportRow | null;
    try { created = await refundOnError(d, spent, () => d.db.createExportIfNone({ projectId, ownerId: project.owner_id, docVersion: row.version, document, ratio, ...(kind ? { opening: kind } : {}), spendId: spent, reserveBytes })); } catch (e) {
      if (e instanceof StorageFull) return c.json({ error: "storage_quota" }, 403);
      throw e;
    }
    if (!created) {
      await d.db.unspend(spent);
      return c.json({ error: "already_running" }, 409);
    }
    await dispatch(d, { exportId: created.id });
    // `opening` and `clip` are echoed so a new web app can tell it is not talking to an older Worker, which would ignore them.
    return c.json({ exportId: created.id, status: created.status, ...(opening ? { opening: opening.kind } : {}), ...(clip ? { clip } : {}) }, 202);
  });

  app.get("/api/projects/:projectId/exports", async (c) => {
    const d = getDeps();
    const projectId = c.req.param("projectId");
    if (!isUuid(projectId)) return c.json({ error: "not_found" }, 404);
    const project = await d.db.userProject(c.get("token"), projectId);
    if (!project || project.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    // `postable`: every finished 9:16 video, for typing in how one did weeks later, however many renders came after it.
    const postable = c.req.query("postable") === "1";
    // The newest attempts, and with them every finished video still kept: one must never drop out of reach.
    const [recent, kept] = await Promise.all([
      d.db.userExports(c.get("token"), projectId, postable ? 200 : 30, postable),
      postable ? [] : d.db.userKeptExports(c.get("token"), projectId),
    ]);
    const list = [...new Map([...recent, ...kept].map((e) => [e.id, e])).values()]
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .filter((e) => e.owner_id === c.get("userId") && e.project_id === projectId);
    const views = await Promise.all(list.map(async (e) => ({ ...exportView(e), progress: e.status === "running" ? await progressOf(d, e) : null })));
    return c.json({ exports: views });
  });

  // Failed -> queued again with the same snapshot.
  // Stop an export that is waiting or running. It ends as `failed: cancelled`, so Retry works as for any failure.
  app.post("/api/exports/:exportId/cancel", async (c) => {
    const d = getDeps();
    const exportId = c.req.param("exportId");
    if (!isUuid(exportId)) return c.json({ error: "not_found" }, 404);
    const seen = await d.db.userExport(c.get("token"), exportId);
    if (!seen || seen.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    const patch = { status: "failed" as const, error: "cancelled", finished_at: new Date(d.now()).toISOString() };
    // The row can move (queued -> running) between reading and writing, so look again rather than guess.
    for (let i = 0; i < 3; i++) {
      const row = await d.db.getExport(exportId);
      if (!row) return c.json({ error: "not_found" }, 404);
      if (row.status !== "queued" && row.status !== "running") break;
      if (await d.db.updateIfUnchanged("exports", row, patch)) {
        if (neverRan(row)) await refund(d, row.spend_id);
        await stopContainer(d, exportId);
        await dropVideo(d, row);
        return c.json({ exportId, status: "failed" }, 200);
      }
    }
    return c.json({ error: "not_running" }, 409);
  });

  app.post("/api/exports/:exportId/retry", async (c) => {
    const d = getDeps();
    const exportId = c.req.param("exportId");
    if (!isUuid(exportId)) return c.json({ error: "not_found" }, 404);
    const e = await d.db.userExport(c.get("token"), exportId);
    if (!e || e.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (e.status !== "failed") return c.json({ error: "not_failed" }, 409);
    if (e.files_removed_at) return c.json({ error: "export_expired" }, 410);
    const snapshot = await d.db.getExport(exportId);
    const parsed = snapshot ? parseDocument(snapshot.document) : null;
    const made = parsed?.ok ? planFor(parsed.project, isRatio(e.ratio) ? e.ratio : "9:16") : null;
    // A font deleted since is said now, as for a new export, and not as trouble with a clip.
    const wanted = made?.ok ? userFontsIn([made.plan.captionStyle, ...(made.plan.titles ?? []).map((t) => t.style)]) : [];
    if (wanted.length) {
      const have = new Set((await d.db.fonts(e.owner_id)).map((f) => f.id));
      if (!wanted.every((id) => have.has(id))) return c.json({ error: "font_missing" }, 422);
    }
    // A snapshot that no longer plans fails again in the consumer, with its own words: a full account still says so.
    const reserveBytes = made?.ok ? exportReserve(made.plan.durationMs, e.ratio) : 1;
    const spent = await d.db.spend(e.owner_id, "export", 1, LIMITS.maxExportsPerDay);
    if (!spent) return c.json({ error: "daily_limit" }, 429);
    let row: ExportRow | null;
    try { row = await refundOnError(d, spent, () => d.db.requeueFailedExport(exportId, e.attempts, spent, reserveBytes)); } catch (e) {
      if (e instanceof StorageFull) return c.json({ error: "storage_quota" }, 403);
      throw e;
    }
    if (!row) {
      await d.db.unspend(spent);
      return c.json({ error: "already_running" }, 409);
    }
    await dispatch(d, { exportId });
    return c.json({ exportId, status: "queued" }, 202);
  });

  // Delete a finished or failed export's files, to free space. The row stays, so saved post results keep their video.
  app.delete("/api/exports/:exportId", async (c) => {
    const d = getDeps();
    const exportId = c.req.param("exportId");
    if (!isUuid(exportId)) return c.json({ error: "not_found" }, 404);
    const e = await d.db.userExport(c.get("token"), exportId);
    if (!e || e.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (e.status !== "done" && e.status !== "failed") return c.json({ error: "still_running" }, 409);
    // Already removed (a second click, or retention got there first) is what was asked for.
    if (!e.files_removed_at && !(await d.db.removeExport(exportId, e.owner_id))) {
      const now = await d.db.userExport(c.get("token"), exportId);
      if (now && !now.files_removed_at) return c.json({ error: "still_running" }, 409);
    }
    return c.json({ deleted: true });
  });

  // The person's own caption fonts.
  app.get("/api/fonts", async (c) => {
    const rows = await getDeps().db.fonts(c.get("userId"));
    return c.json({ fonts: rows.map((f) => ({ id: f.id, name: f.name, bytes: f.bytes })) });
  });

  app.post("/api/fonts", async (c) => {
    const d = getDeps();
    const name = (c.req.query("name") ?? "").normalize("NFC").replace(/[\p{Cc}]/gu, "").trim().slice(0, FONT_UPLOAD.maxNameChars);
    if (!name) return c.json({ error: "bad_request" }, 400);
    const bytes = await readLimitedBytes(c.req.raw, FONT_UPLOAD.maxBytes);
    if (bytes === "too_large") return c.json({ error: "too_large" }, 413);
    if (!isFontFile(bytes)) return c.json({ error: "not_a_font" }, 400);
    const userId = c.get("userId");
    const row = await d.db.addFont({ ownerId: userId, name, bytes: bytes.byteLength });
    if (row === "full") return c.json({ error: "too_many_fonts" }, 403);
    try { await d.storage.putBytes(keys.font(userId, row.id), bytes, "font/ttf"); } catch (e) {
      // No record without its file.
      await d.db.deleteFont(row.id, userId);
      throw e;
    }
    return c.json({ font: { id: row.id, name: row.name, bytes: row.bytes } }, 201);
  });

  app.get("/api/fonts/:fontId/file", async (c) => {
    const d = getDeps();
    const id = c.req.param("fontId");
    const userId = c.get("userId");
    if (!isUuid(id) || !(await d.db.fonts(userId)).some((f) => f.id === id)) return c.json({ error: "not_found" }, 404);
    const bytes = await d.storage.getBytes(keys.font(userId, id));
    if (!bytes) return c.json({ error: "not_found" }, 404);
    return new Response(bytes, { headers: { "content-type": "font/ttf", "x-content-type-options": "nosniff" } });
  });

  app.delete("/api/fonts/:fontId", async (c) => {
    const d = getDeps();
    const id = c.req.param("fontId");
    // The file follows from the database: deleting the row queues its folder.
    if (!isUuid(id) || !(await d.db.deleteFont(id, c.get("userId")))) return c.json({ error: "not_found" }, 404);
    return c.json({ deleted: true });
  });

  // Saved caption styles, usable in any of the person's projects.
  app.get("/api/presets", async (c) => {
    const rows = await getDeps().db.presets(c.get("userId"));
    return c.json({ presets: rows.map((p) => ({ id: p.id, name: p.name, style: p.style })) });
  });

  app.put("/api/presets", async (c) => {
    const raw = await readLimited(c.req.raw, 3 * DOCUMENT_LIMITS.maxCaptionStyleChars);
    if (raw === "too_large") return c.json({ error: "bad_request" }, 413);
    let body: { name?: unknown; style?: unknown } | null;
    try { body = JSON.parse(raw); } catch { return c.json({ error: "bad_request" }, 400); }
    const name = typeof body?.name === "string" ? body.name.normalize("NFC").replace(/[\p{Cc}]/gu, "").trim() : "";
    const style = body?.style;
    if (!name || name.length > 40 || typeof style !== "object" || style === null || Array.isArray(style) || JSON.stringify(style).length > DOCUMENT_LIMITS.maxCaptionStyleChars) {
      return c.json({ error: "bad_request" }, 400);
    }
    const row = await getDeps().db.savePreset({ ownerId: c.get("userId"), name, style: style as Record<string, unknown> });
    if (row === "full") return c.json({ error: "too_many_presets" }, 403);
    return c.json({ preset: { id: row.id, name: row.name, style: row.style } });
  });

  app.delete("/api/presets/:presetId", async (c) => {
    const id = c.req.param("presetId");
    if (!isUuid(id) || !(await getDeps().db.deletePreset(id, c.get("userId")))) return c.json({ error: "not_found" }, 404);
    return c.json({ deleted: true });
  });

  // What the person has stored, against the allowance.
  app.get("/api/storage", async (c) => {
    const d = getDeps();
    const [usedBytes, projects] = await Promise.all([
      d.db.storageUsed(c.get("userId")),
      d.db.storageByProject(c.get("userId")).catch(() => []), // the total still shows without it
    ]);
    return c.json({ usedBytes, maxBytes: LIMITS.maxUserStorageBytes, projects });
  });

  // Short-lived signed links to the three files of a finished export.
  app.get("/api/exports/:exportId/downloads", async (c) => {
    const d = getDeps();
    const exportId = c.req.param("exportId");
    if (!isUuid(exportId)) return c.json({ error: "not_found" }, 404);
    const e = await d.db.userExport(c.get("token"), exportId);
    if (!e || e.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (e.status !== "done") return c.json({ error: "not_ready" }, 409);
    if (e.files_removed_at) return c.json({ error: "files_removed" }, 410);
    const prefix = exportPrefix(e.owner_id, e.project_id, e.id);
    const ttl = LIMITS.playbackTtlSec;
    const saved = e.opening?.startsWith("clip:") ? e.opening.slice(5) : null;
    const shape = `${e.opening && !saved ? `-${e.opening}-opening` : ""}${e.ratio === "9:16" ? "" : `-${e.ratio.replace(":", "x")}`}`;
    // Session 26: a fingerprint of what THIS video shows, so the browser can tell whether the project's picture or sound
    // has changed since (editing the post text has not). The snapshot is read with the service role, after the owner check above.
    const madeFrom = async (): Promise<string | null> => {
      if (e.opening && !saved) return null;
      const row = await d.db.getExport(exportId);
      const parsed = row ? parseDocument(row.document) : null;
      return parsed?.ok ? renderKey(parsed.project, isRatio(e.ratio) ? e.ratio : "9:16") || null : null;
    };
    // Named after the project, so that videos from different projects can be told apart once saved.
    // A saved clip's file carries the clip's name as it is now; a removed one, its id.
    const clipName = saved ? await d.db.userDocument(c.get("token"), e.project_id).then((row) => {
      const doc = row ? parseDocument(row.document) : null;
      return (doc?.ok ? doc.project.saved?.clips.find((x) => x.id === saved)?.name : undefined) ?? saved;
    }).catch(() => saved) : null;
    const stem = `${fileStem((await d.db.userProject(c.get("token"), e.project_id).catch(() => null))?.name)}${clipName ? `-${fileStem(clipName)}` : ""}${shape}`;
    const [videoUrl, srtUrl, vttUrl, loudBytes, key] = await Promise.all([
      d.storage.presignGet(keys.exportVideo(prefix), ttl, `${stem}.mp4`),
      d.storage.presignGet(keys.exportSrt(prefix), ttl, `${stem}.srt`),
      d.storage.presignGet(keys.exportVtt(prefix), ttl, `${stem}.vtt`),
      d.storage.getBytes(keys.exportLoudness(prefix)).catch(() => null),
      madeFrom().catch(() => null),
    ]);
    // What the finished file measures. Re-checked here: the browser never receives anything that is not a valid report; null = not measured.
    let loudness: ReturnType<typeof parseExportLoudness> = null;
    if (loudBytes) { try { loudness = parseExportLoudness(JSON.parse(new TextDecoder().decode(loudBytes))); } catch { loudness = null; } }
    return c.json({ videoUrl, srtUrl, vttUrl, expiresInSec: ttl, loudness, renderKey: key });
  });

  // ---- Session 29: results of posts, typed in by the owner, kept only with consent ----

  app.get("/api/results", async (c) => {
    const d = getDeps();
    const [consent, rows] = await Promise.all([d.db.userResultConsent(c.get("token")), d.db.userPostResults(c.get("token"))]);
    const results = rows.filter((r) => r.owner_id === c.get("userId")).flatMap((r) => {
      const features = parseFeatures(r.features);
      return features ? [{ id: r.id, projectId: r.project_id, exportId: r.export_id, platform: r.platform, postedOn: r.posted_on, views: r.views, avgWatchMs: r.avg_watch_ms, features, ...(r.counted_at ? { countedAt: r.counted_at } : {}) }] : [];
    });
    return c.json({ consent, results });
  });

  app.put("/api/results/consent", async (c) => {
    const d = getDeps();
    const raw = await readLimited(c.req.raw, 200);
    if (raw === "too_large") return c.json({ error: "bad_request" }, 400);
    let body: { consent?: unknown } | null;
    try { body = JSON.parse(raw); } catch { return c.json({ error: "bad_request" }, 400); }
    if (typeof body?.consent !== "boolean") return c.json({ error: "bad_request" }, 400);
    await (body.consent ? d.db.giveResultConsent(c.get("userId")) : d.db.withdrawResultConsent(c.get("userId")));
    return c.json({ consent: body.consent });
  });

  // The numbers come from the person; what the video was like is measured HERE from the export's saved snapshot.
  app.post("/api/results", async (c) => {
    const d = getDeps();
    const raw = await readLimited(c.req.raw, 1024);
    if (raw === "too_large") return c.json({ error: "bad_request" }, 400);
    let body: { exportId?: unknown } | null;
    try { body = JSON.parse(raw); } catch { return c.json({ error: "bad_request" }, 400); }
    const entry = parseResultEntry(body, new Date(d.now()).toISOString().slice(0, 10));
    const exportId = body?.exportId;
    if (!entry || typeof exportId !== "string" || !isUuid(exportId)) return c.json({ error: "bad_request" }, 400);
    if (!(await d.db.userResultConsent(c.get("token")))) return c.json({ error: "no_consent" }, 403);
    const e = await d.db.userExport(c.get("token"), exportId);
    if (!e || e.owner_id !== c.get("userId")) return c.json({ error: "not_found" }, 404);
    if (e.status !== "done" || e.ratio !== "9:16") return c.json({ error: "not_postable" }, 409);
    const snapshot = await d.db.getExport(exportId);
    // Kept when the video was made; an export from before that is measured from its saved document.
    const doc = snapshot ? parseDocument(snapshot.document) : null;
    let meta = parseResultsMeta(snapshot?.results_meta);
    if (!meta && doc?.ok) meta = await measuredMeta(doc.project, e.project_id, d);
    if (!meta) return c.json({ error: "invalid_project" }, 422);
    const { features } = meta;
    if (shareWatched(entry.avgWatchMs, features) > RESULT_RULES.maxShare) return c.json({ error: "watch_time_too_long" }, 422);
    // By today's rule where the saved project is still there; otherwise the fingerprint kept with the video.
    const key = (doc?.ok && renderKey(doc.project)) || meta.key;
    // The rule has changed between releases. A result saved for this same video under an older fingerprint is renamed,
    // so that it is updated, not doubled. Each saved result's own export says which video it was.
    const names = new Set([key, meta.key, meta.legacyKey]);
    const earlier = (await d.db.userPostResults(c.get("token"))).filter((r) => r.owner_id === e.owner_id && r.project_id === e.project_id && r.platform === entry.platform);
    let held = earlier.some((r) => r.render_key === key);
    // One small query for all of them: a saved document is megabytes, and there is one for every video posted.
    const unsure = earlier.filter((r) => r.render_key !== key && !names.has(r.render_key));
    const records = new Map(unsure.length ? (await d.db.resultExports([...new Set(unsure.map((r) => r.export_id))])).map((x) => [x.id, parseResultsMeta(x.results_meta)]) : []);
    const measured = JSON.stringify(features);
    for (const r of earlier) {
      if (r.render_key === key) continue;
      let same = names.has(r.render_key);
      if (!same) {
        const kept = records.get(r.export_id);
        same = [kept?.key, kept?.legacyKey].some((k) => !!k && names.has(k));
        // Only a video with no record, or one that measures exactly alike, can still be this one under an older rule.
        if (!same && (!kept || JSON.stringify(parseFeatures(r.features)) === measured)) {
          const of = r.export_id === e.id ? snapshot : await d.db.getExport(r.export_id);
          const was = of ? parseDocument(of.document) : null;
          same = !!was?.ok && names.has(renderKey(was.project));
        }
      }
      if (!same) continue;
      // A second old row for one video would only be counted twice.
      if (held) await d.db.deletePostResult(e.owner_id, r.id);
      else await d.db.rekeyPostResult(e.owner_id, e.project_id, entry.platform, r.render_key, key);
      held = true;
    }
    const saved = await d.db.savePostResult({
      owner_id: e.owner_id, project_id: e.project_id, export_id: e.id, platform: entry.platform, render_key: key,
      posted_on: entry.postedOn, views: entry.views, avg_watch_ms: entry.avgWatchMs, features,
    });
    if (saved === "no_consent") return c.json({ error: "no_consent" }, 403);
    return c.json({ saved: true }, 201);
  });

  app.delete("/api/results/:id", async (c) => {
    const d = getDeps();
    const id = c.req.param("id");
    if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
    await d.db.deletePostResult(c.get("userId"), id); // only ever the caller's own row
    return c.json({ deleted: true });
  });

  app.notFound((c) => c.json({ error: "not_found" }, 404));
  app.onError((e, c) => {
    console.error("unhandled", e instanceof Error ? e.message : "unknown");
    return c.json({ error: "internal" }, 500);
  });
  return app;
}

/** Still waiting, and no attempt of this request has used a container. */
const neverRan = (row: { status: string; attempts: number; attempt_base?: number }): boolean => row.status === "queued" && row.attempts - (row.attempt_base ?? 0) === 0;

/** What was taken from the day's allowance goes back when the work it paid for could not even be recorded. */
async function refundOnError<T>(d: Deps, spent: string, work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (e) {
    await d.db.unspend(spent).catch(() => {});
    throw e;
  }
}

/** A spoken command has a person waiting on it. */
const MOMENTS_TIMEOUT_MS = 150_000;
const VOICE_TIMEOUT_MS = 45_000;
/** What a minute of speech adds to a saved project, a little above what was measured (about 33 KB). */
const TRANSCRIPT_BYTES_PER_MINUTE = 35_000;

/**
 * Whether the project can still be saved with this clip's words in it. Transcripts that are on the way, or not yet in
 * the saved project, take their room too.
 */
/** Storage to set aside for a video while it is made: by its length and the size of its shape. */
export function exportReserve(durationMs: number, ratio: string): number {
  const size = RATIO_SIZE[isRatio(ratio) ? ratio : "9:16"];
  const share = (size.width * size.height) / (RATIO_SIZE["9:16"].width * RATIO_SIZE["9:16"].height);
  return Math.ceil((durationMs / 1000) * LIMITS.exportBytesPerSec * share);
}

async function hasRoomFor(d: Deps, token: string, projectId: string, assetId: string, durationMs: number): Promise<boolean> {
  const saved = await d.db.userDocument(token, projectId);
  const parsed = saved ? parseDocument(saved.document) : null;
  const inDocument = new Set(parsed?.ok ? parsed.project.tokens.map((t) => t.assetId) : []);
  // A video whose script was removed is not on its way in.
  const removed = new Set(parsed?.ok ? parsed.project.excluded : []);
  const pending = (await d.db.transcribedInProject(projectId)).filter((t) => t.assetId !== assetId && !inDocument.has(t.assetId) && !removed.has(t.assetId));
  const minutesOf = (ms: number) => Math.ceil(Math.min(ms, LIMITS.maxDurationSec * 1000) / 60_000); // no clip is longer
  const minutes = pending.reduce((n, t) => n + minutesOf(t.audioMs), minutesOf(durationMs));
  const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).byteLength;
  // This clip's present words are about to be replaced, so their room is free for the new ones.
  const replaced = parsed?.ok ? parsed.project.tokens.filter((t) => t.assetId === assetId) : [];
  const used = saved ? bytes(saved.document) - (replaced.length ? bytes(replaced) : 0) : 0;
  return used + minutes * TRANSCRIPT_BYTES_PER_MINUTE <= DOCUMENT_LIMITS.maxBytes;
}

/** Trimmed to 255 characters without cutting one in half; control characters, slashes and lone surrogates replaced. */
function cleanFilename(name: string): string {
  return Array.from(name.replace(/[\u0000-\u001f\u007f/\\]/g, "_").replace(LONE_SURROGATE, "_")).slice(0, 255).join("");
}

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Equal as JSON, whatever order the keys are in (jsonb does not keep it). */
function sameJson(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown => Array.isArray(v) ? v.map(norm)
    : typeof v === "object" && v !== null ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, norm(x)]))
    : v;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/** The project without an asset's leftover words; "in_use" if the asset is on screen or heard; null if it is not named. */
function withoutAsset(p: Project, assetId: string): Project | "in_use" | null {
  if (p.music?.assetId === assetId) return "in_use";
  // On screen or in any stored clip.
  const timelines = [p, ...(p.saved?.clips ?? []), ...(p.saved?.main ? [p.saved.main] : [])];
  if (timelines.some((t) => t.sequence.some((x) => x.assetId === assetId) || (t.overlays ?? []).some((x) => x.assetId === assetId) || (t.sfx ?? []).some((x) => x.assetId === assetId))) return "in_use";
  if (!documentAssetIds(p).includes(assetId)) return null;
  const next: Project = { ...p, tokens: p.tokens.filter((t) => t.assetId !== assetId), version: p.version + 1 };
  // A cover picked from this video points at nothing now: every line that showed it is gone.
  if (next.publish?.cover?.assetId === assetId) {
    const { cover: _c, ...publish } = next.publish;
    next.publish = publish;
  }
  return documentAssetIds(next).includes(assetId) ? "in_use" : next;
}

function cors(origin: string): Record<string, string> {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
    "access-control-max-age": "600",
    vary: "origin",
  };
}

/** Read a request body as text, refusing more than `max` bytes without buffering the rest. */
async function readLimited(req: Request, max: number): Promise<string | "too_large"> {
  const bytes = await readLimitedBytes(req, max);
  return bytes === "too_large" ? bytes : new TextDecoder().decode(bytes);
}

/** The body, given up on as soon as it passes `max`, whatever length the request declared. */
async function readLimitedBytes(req: Request, max: number): Promise<Uint8Array | "too_large"> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > max) return "too_large";
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel(); return "too_large"; }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const ch of chunks) { all.set(ch, at); at += ch.byteLength; }
  return all;
}
