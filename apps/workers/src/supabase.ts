import { LIMITS } from "@reelwright/media";
import { type FontRow, type PresetRow, StorageFull, type AssetRow, type Db, type DocumentBackupRow, SetAsideRow, type DocumentRow, type ExportRow, type ExportStatusRow, type JobRow, type MomentsRow, type PostResultRow, type ProjectRow, type TranscriptRow } from "./env";

/** What create_export and requeue_export answer. */
const exportOutcome = (r: unknown): ExportRow | null => {
  const o = r as { code: string; export?: ExportRow };
  if (o.code === "storage_quota") throw new StorageFull();
  return o.code === "ok" ? o.export! : null;
};

/** The columns of `exports` the browser may select (not `document`). */
const EXPORT_STATUS_COLUMNS = "id,project_id,owner_id,status,attempts,error,doc_version,ratio,opening,duration_ms,video_bytes,created_at,started_at,finished_at,files_removed_at,attempt_base";

export const DB_TIMEOUT_MS = 30_000;
/** Every signed-in request waits on this one, so it is given less. */
export const AUTH_TIMEOUT_MS = 10_000;

/** The sign-in service could not be asked. */
export class AuthUnavailable extends Error {
  constructor() { super("auth_unavailable"); }
}

/** Minimal PostgREST client (no SDK) so the Worker stays small and every request is explicit. */
export function createDb(url: string, anonKey: string, serviceKey: string, send: typeof fetch = fetch): Db & { verifyUser(token: string): Promise<string | null> } {
  // No call waits for ever: one that never answers would hold its request, or a queue slot, until the platform gave up.
  const fetchImpl = (input: string, init: RequestInit = {}) => send(input, { signal: AbortSignal.timeout(DB_TIMEOUT_MS), ...init });
  const rest = (path: string) => `${url}/rest/v1/${path}`;
  const user = (token: string): HeadersInit => ({ apikey: anonKey, authorization: `Bearer ${token}` });
  // The new secret keys (sb_secret_...) are not tokens: Supabase wants them on `apikey` alone. Legacy keys need both.
  const svc: HeadersInit = { apikey: serviceKey, ...(serviceKey.startsWith("sb_") ? {} : { authorization: `Bearer ${serviceKey}` }), "content-type": "application/json" };
  const enc = encodeURIComponent;
  const quoted = (v: string) => enc(`"${v}"`);

  async function one<T>(res: Response): Promise<T | null> {
    if (!res.ok) throw new Error(`db_${res.status}`);
    const rows = (await res.json()) as T[];
    return rows[0] ?? null;
  }

  async function ok(res: Response): Promise<Response> {
    if (!res.ok) throw new Error(`db_${res.status}`);
    return res;
  }
  const list = async <T>(path: string): Promise<T[]> => (await (await ok(await fetchImpl(rest(path), { headers: svc }))).json()) as T[];
  const rpc = async <T>(name: string, args: unknown): Promise<T> => (await (await ok(await fetchImpl(rest(`rpc/${name}`), { method: "POST", headers: svc, body: JSON.stringify(args) }))).json()) as T;
  const remove = async (path: string) => { await ok(await fetchImpl(rest(path), { method: "DELETE", headers: svc })); };
  /** True when a row was really there to delete. */
  const removed = async (path: string) => ((await (await ok(await fetchImpl(rest(path), { method: "DELETE", headers: { ...svc, prefer: "return=representation" } }))).json()) as unknown[]).length > 0;
  /** A conditional PATCH: true when a row matched. */
  const patched = async (path: string, body: unknown) => ((await (await ok(await fetchImpl(rest(path), { method: "PATCH", headers: { ...svc, prefer: "return=representation" }, body: JSON.stringify(body) }))).json()) as unknown[]).length > 0;
  // A function, never a filtered PATCH: PostgREST applies an `or=` filter to the returned row as well, which no longer
  // matches once claimed, so a claim that worked was reported as lost and nothing was ever processed.
  const claim = (fn: "claim_job" | "claim_export", id: string, attempts: number, leaseBefore: string, startedAt: string) =>
    rpc<boolean>(fn, { p_id: id, p_attempts: attempts, p_lease_before: leaseBefore, p_started_at: startedAt });
  const stale = (queuedBefore: string, runningBefore: string) => `or=(and(status.eq.queued,touched_at.lt.${quoted(queuedBefore)}),and(status.eq.running,touched_at.lt.${quoted(runningBefore)}))&order=touched_at`;
  /** Uploads that began before this and have not been worked on since. */
  const abandoned = (before: string) => `status=eq.uploading&created_at=lt.${enc(before)}&or=(upload_seen_at.is.null,upload_seen_at.lt.${enc(before)})`;

  return {
    async verifyUser(token) {
      // "Cannot say" is not "not signed in": the caller answers 503, not 401.
      const r = await fetchImpl(`${url}/auth/v1/user`, { headers: user(token), signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) }).catch(() => { throw new AuthUnavailable(); });
      if (r.status === 408 || r.status === 429 || r.status >= 500) throw new AuthUnavailable();
      if (!r.ok) return null;
      const j = (await r.json().catch(() => { throw new AuthUnavailable(); })) as { id?: string };
      return typeof j.id === "string" ? j.id : null;
    },
    async userProject(token, id) {
      return one<ProjectRow>(await fetchImpl(rest(`projects?id=eq.${enc(id)}&select=id,owner_id,name`), { headers: user(token) }));
    },
    async userAsset(token, id) {
      return one<AssetRow>(await fetchImpl(rest(`assets?id=eq.${enc(id)}&select=*`), { headers: user(token) }));
    },
    async fonts(ownerId) { return list<FontRow>(`user_fonts?owner_id=eq.${enc(ownerId)}&select=*&order=created_at.asc&limit=100`); },
    async addFont(f) {
      const r = await fetchImpl(rest("user_fonts"), { method: "POST", headers: { ...svc, prefer: "return=representation" }, body: JSON.stringify({ owner_id: f.ownerId, name: f.name, bytes: f.bytes }) });
      if (!r.ok) { if ((await r.text()).includes("too_many_fonts")) return "full"; throw new Error(`db_${r.status}`); }
      return ((await r.json()) as FontRow[])[0]!;
    },
    async deleteFont(id, ownerId) { return removed(`user_fonts?id=eq.${enc(id)}&owner_id=eq.${enc(ownerId)}`); },
    async presets(ownerId) { return list<PresetRow>(`caption_presets?owner_id=eq.${enc(ownerId)}&select=*&order=name.asc&limit=100`); },
    async savePreset(p) {
      const r = await fetchImpl(rest("caption_presets?on_conflict=owner_id,name"), {
        method: "POST", headers: { ...svc, prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify({ owner_id: p.ownerId, name: p.name, style: p.style, updated_at: new Date().toISOString() }),
      });
      if (!r.ok) { if ((await r.text()).includes("too_many_presets")) return "full"; throw new Error(`db_${r.status}`); }
      return ((await r.json()) as PresetRow[])[0]!;
    },
    async deletePreset(id, ownerId) { return removed(`caption_presets?id=eq.${enc(id)}&owner_id=eq.${enc(ownerId)}`); },
    async reserveAsset(a) {
      return rpc("reserve_asset", {
        p_project: a.project_id, p_owner: a.owner_id, p_filename: a.filename, p_content_type: a.content_type, p_size: a.size_bytes, p_ext: a.ext,
        p_kind: a.kind ?? "video", p_max_bytes: LIMITS.maxUserStorageBytes, p_max_assets: LIMITS.maxAssetsPerProject,
      });
    },
    async markUploaded(id, etag) { return patched(`assets?id=eq.${enc(id)}&status=eq.uploading`, { status: "uploaded", source_etag: etag }); },
    async retryAsset(id) { return patched(`assets?id=eq.${enc(id)}&status=eq.failed`, { status: "uploaded", error: null }); },
    async deleteAsset(id) { return rpc<"deleted" | "in_use">("delete_asset", { p_asset: id }); },
    async logTranscribeCost(c) {
      const post = (project_id: string | null) => fetchImpl(rest("usage_log"), { method: "POST", headers: svc, body: JSON.stringify({ ...c, project_id, kind: "transcribe" }) });
      let r = await post(c.project_id);
      if (r.status === 409) r = await post(null); // the project was deleted while the provider worked; the money was still spent
      if (!r.ok) throw new Error(`db_${r.status}`);
    },
    async liveContainerIds(ownerId) {
      const live = `owner_id=eq.${enc(ownerId)}&status=in.(queued,running)&select=id&limit=1000`;
      const [jobs, exports] = await Promise.all([list<{ id: string }>(`jobs?kind=neq.transcribe&${live}`), list<{ id: string }>(`exports?${live}`)]);
      return [...jobs, ...exports].map((x) => x.id);
    },
    async storageUsed(ownerId) { return Number(await rpc<number>("storage_used", { p_owner: ownerId })); },
    async storageByProject(ownerId) { return rpc<{ projectId: string; bytes: number }[]>("storage_by_project", { p_owner: ownerId }); },
    async findUpload(u) {
      return one<AssetRow>(await fetchImpl(rest(`assets?owner_id=eq.${enc(u.ownerId)}&project_id=eq.${enc(u.projectId)}&fingerprint=eq.${enc(u.fingerprint)}&size_bytes=eq.${u.size}&kind=eq.${u.kind}&status=eq.uploading&upload_id=not.is.null&select=*&order=created_at.desc&limit=1`), { headers: svc }));
    },
    async userKeptExports(token, projectId) {
      const r = await fetchImpl(rest(`exports?project_id=eq.${enc(projectId)}&select=${EXPORT_STATUS_COLUMNS}&status=eq.done&files_removed_at=is.null&order=created_at.desc&limit=50`), { headers: user(token) });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return (await r.json()) as ExportStatusRow[];
    },
    async removeExport(id, ownerId) { return rpc<boolean>("remove_export", { p_id: id, p_owner: ownerId }); },
    async deleteUser(id) {
      const r = await fetchImpl(`${url}/auth/v1/admin/users/${enc(id)}`, { method: "DELETE", headers: svc });
      if (!r.ok && r.status !== 404) throw new Error(`auth_${r.status}`);
    },
    async spend(ownerId, kind, amount, limit) { return rpc<string | null>("spend", { p_owner: ownerId, p_kind: kind, p_amount: amount, p_limit: limit }); },
    async unspend(id) { await remove(`usage_events?id=eq.${enc(id)}`); },
    async claimJob(id, attempts, leaseBefore, startedAt) { return claim("claim_job", id, attempts, leaseBefore, startedAt); },
    async startContainerWork(table, id, attempts, leaseBefore, startedAt, max, maxPerOwner) {
      return rpc<"claimed" | "taken" | "full">("start_container_work", { p_table: table, p_id: id, p_attempts: attempts, p_lease_before: leaseBefore, p_started_at: startedAt, p_max: max, p_max_per_owner: maxPerOwner });
    },
    async touchUploaded(id) { await patched(`assets?id=eq.${enc(id)}&status=eq.uploaded`, { status: "uploaded" }); },
    async updateIfUnchanged(table, row, patch) {
      // "Is it still mine?" is asked with nothing to change. PostgREST writes nothing and returns nothing for an empty
      // body, so write the status it already has: that also marks the row as alive.
      const body = Object.values(patch).some((v) => v !== undefined) ? patch : { status: row.status };
      return patched(`${table}?id=eq.${enc(row.id)}&status=eq.${row.status}&attempts=eq.${row.attempts}&select=id`, body);
    },
    async passOn(table, id, attempt, hop, status = "running") {
      return patched(`${table}?id=eq.${enc(id)}&status=eq.${status}&attempts=eq.${attempt}&hop=eq.${hop}&select=id`, { hop: hop + 1 });
    },
    async assetInLiveExport(assetId) { return rpc<boolean>("asset_in_live_export", { p_asset: assetId }); },
    async failUnfinishedAsset(id, error) { await patched(`assets?id=eq.${enc(id)}&status=in.(uploaded,processing)`, { status: "failed", error }); },
    async staleJobs(q, r, limit) { return list(`jobs?${stale(q, r)}&select=*&limit=${limit}`); },
    async staleExports(q, r, limit) { return list(`exports?${stale(q, r)}&select=id,status,attempts,attempt_base,spend_id&limit=${limit}`); },
    async uploadedAssets(before, limit) { return list(`assets?status=eq.uploaded&updated_at=lt.${enc(before)}&order=updated_at&select=*&limit=${limit}`); },
    async processingAssets(before, limit) { return list(`assets?status=eq.processing&updated_at=lt.${enc(before)}&order=updated_at&select=*&limit=${limit}`); },
    async uploadingAssets(before, limit) { return list(`assets?status=eq.uploading&created_at=lt.${enc(before)}&order=created_at.desc&select=*&limit=${limit}`); },
    async abandonedUploads(before, limit) { return list(`assets?${abandoned(before)}&order=created_at&select=*&limit=${limit}`); },
    async deleteAbandonedUpload(id, before) {
      const r = await ok(await fetchImpl(rest(`assets?id=eq.${enc(id)}&${abandoned(before)}`), { method: "DELETE", headers: { ...svc, prefer: "return=representation" } }));
      return ((await r.json()) as unknown[]).length > 0;
    },
    async dueDeletions(now, limit) { return list(`storage_deletions?not_before=lte.${enc(now)}&order=not_before&select=id,prefix,upload_key,upload_id&limit=${limit}`); },
    async deferDeletion(id, until) {
      const r = await fetchImpl(rest(`storage_deletions?id=eq.${id}`), { method: "PATCH", headers: svc, body: JSON.stringify({ not_before: until }) });
      if (!r.ok) throw new Error(`db_${r.status}`);
    },
    async finishDeletion(id) { await remove(`storage_deletions?id=eq.${id}`); },
    async pruneExports(supersededBefore, failedBefore, limit) {
      await rpc("prune_exports", { p_superseded_before: supersededBefore, p_failed_before: failedBefore, p_limit: limit });
    },
    async deleteUsageBefore(before) { await remove(`usage_events?created_at=lt.${enc(before)}`); },
    async getAsset(id) {
      return one<AssetRow>(await fetchImpl(rest(`assets?id=eq.${enc(id)}&select=*`), { headers: svc }));
    },
    async updateAsset(id, patch) {
      const r = await fetchImpl(rest(`assets?id=eq.${enc(id)}`), { method: "PATCH", headers: svc, body: JSON.stringify(patch) });
      if (!r.ok) throw new Error(`db_${r.status}`);
    },
    async createJobIfNone(assetId, ownerId, kind = "process_media", params, spendId) {
      const r = await fetchImpl(rest("jobs"), {
        method: "POST", headers: { ...svc, prefer: "return=representation" },
        body: JSON.stringify({ asset_id: assetId, owner_id: ownerId, kind, ...(params ? { params } : {}), ...(spendId ? { spend_id: spendId } : {}) }),
      });
      if (r.status === 409) return null; // unique index: a live job already exists
      return one<JobRow>(r);
    },
    async getJob(id) {
      return one<JobRow>(await fetchImpl(rest(`jobs?id=eq.${enc(id)}&select=*`), { headers: svc }));
    },
    async liveJob(assetId, kind) {
      return one<JobRow>(await fetchImpl(rest(`jobs?asset_id=eq.${enc(assetId)}&kind=eq.${kind}&status=in.(queued,running)&select=*&limit=1`), { headers: svc }));
    },
    async updateJob(id, patch) {
      const r = await fetchImpl(rest(`jobs?id=eq.${enc(id)}`), { method: "PATCH", headers: svc, body: JSON.stringify(patch) });
      if (!r.ok) throw new Error(`db_${r.status}`);
    },

    // ---- Session 5 ----
    async userTranscript(token, assetId) {
      return one<TranscriptRow>(await fetchImpl(rest(`transcripts?asset_id=eq.${enc(assetId)}&select=*`), { headers: user(token) }));
    },
    async userDocument(token, projectId) {
      return one<DocumentRow>(await fetchImpl(rest(`project_documents?project_id=eq.${enc(projectId)}&select=project_id,owner_id,version,document`), { headers: user(token) }));
    },
    async userDocumentBackup(token, projectId) {
      return one<DocumentBackupRow>(await fetchImpl(rest(`project_documents?project_id=eq.${enc(projectId)}&select=previous_document,previous_saved_at`), { headers: user(token) }));
    },
    async userSetAsideAt(token, projectId) {
      const row = await one<{ set_aside_at: string | null }>(await fetchImpl(rest(`project_documents?project_id=eq.${enc(projectId)}&select=set_aside_at`), { headers: user(token) }));
      return row?.set_aside_at ?? null;
    },
    async userSetAside(token, projectId) {
      return one<SetAsideRow>(await fetchImpl(rest(`project_documents?project_id=eq.${enc(projectId)}&select=set_aside_document,set_aside_at,set_aside_previous_document,set_aside_previous_saved_at`), { headers: user(token) }));
    },
    async userSetAsideOlder(token, projectId) {
      const r = await fetchImpl(rest(`set_aside_history?project_id=eq.${enc(projectId)}&select=id,set_aside_at&order=id.desc`), { headers: user(token) });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as { id: number; set_aside_at: string }[]).map((x) => ({ id: x.id, at: x.set_aside_at }));
    },
    async userSetAsideCopy(token, projectId, id) {
      return one<SetAsideRow>(await fetchImpl(rest(`set_aside_history?project_id=eq.${enc(projectId)}&id=eq.${id}&select=set_aside_document:document,set_aside_at,set_aside_previous_document:previous_document,set_aside_previous_saved_at:previous_saved_at`), { headers: user(token) }));
    },
    async hasTranscript(assetId) {
      const r = await fetchImpl(rest(`transcripts?asset_id=eq.${enc(assetId)}&select=id&limit=1`), { headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as unknown[]).length > 0;
    },
    async transcriptLanguages(where) {
      const by = "assetId" in where ? `asset_id=eq.${enc(where.assetId)}` : `project_id=eq.${enc(where.projectId)}&order=created_at.desc`;
      return one<{ main_language: string | null; secondary_languages: string[]; sound_track?: number | null }>(await fetchImpl(rest(`transcripts?${by}&select=main_language,secondary_languages,sound_track&limit=1`), { headers: svc }));
    },
    async createTranscript(t, replace) {
      const r = await fetchImpl(rest("transcripts?on_conflict=asset_id"), {
        method: "POST", headers: { ...svc, prefer: `resolution=${replace ? "merge" : "ignore"}-duplicates,return=representation` }, body: JSON.stringify(t),
      });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as unknown[]).length > 0 ? "created" : "exists";
    },
    async assetIdsInProject(projectId) {
      const r = await fetchImpl(rest(`assets?project_id=eq.${enc(projectId)}&select=id&limit=1000`), { headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as { id: string }[]).map((x) => x.id);
    },
    async transcribedInProject(projectId) {
      const [done, live] = await Promise.all([
        list<{ asset_id: string; audio_ms: number }>(`transcripts?project_id=eq.${enc(projectId)}&select=asset_id,audio_ms`),
        list<{ asset_id: string; assets: { duration_ms: number | null } }>(`jobs?kind=eq.transcribe&status=in.(queued,running)&select=asset_id,assets!inner(duration_ms)&assets.project_id=eq.${enc(projectId)}`),
      ]);
      const byAsset = new Map(live.map((j) => [j.asset_id, j.assets.duration_ms ?? 0]));
      for (const t of done) byAsset.set(t.asset_id, t.audio_ms);
      return [...byAsset].map(([assetId, audioMs]) => ({ assetId, audioMs }));
    },
    async audioAssetIdsInProject(projectId) {
      const r = await fetchImpl(rest(`assets?project_id=eq.${enc(projectId)}&kind=eq.audio&select=id&limit=1000`), { headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as { id: string }[]).map((x) => x.id);
    },
    // ---- Session 8 ----
    async createExportIfNone(a) {
      return exportOutcome(await rpc("create_export", {
        p_project: a.projectId, p_owner: a.ownerId, p_doc_version: a.docVersion, p_document: a.document, p_ratio: a.ratio,
        p_opening: a.opening ?? null, p_spend: a.spendId ?? null, p_bytes: a.reserveBytes ?? 0, p_max_bytes: LIMITS.maxUserStorageBytes,
      }));
    },
    async getExport(id) {
      return one<ExportRow>(await fetchImpl(rest(`exports?id=eq.${enc(id)}&select=*`), { headers: svc }));
    },
    async updateExport(id, patch) {
      const r = await fetchImpl(rest(`exports?id=eq.${enc(id)}`), { method: "PATCH", headers: svc, body: JSON.stringify(patch) });
      if (!r.ok) throw new Error(`db_${r.status}`);
    },
    async userExport(token, id) {
      return one<ExportStatusRow>(await fetchImpl(rest(`exports?id=eq.${enc(id)}&select=${EXPORT_STATUS_COLUMNS}`), { headers: user(token) }));
    },
    async userExports(token, projectId, limit, postable) {
      const r = await fetchImpl(rest(`exports?project_id=eq.${enc(projectId)}&select=${EXPORT_STATUS_COLUMNS}${postable ? "&status=eq.done&ratio=eq.9%3A16" : ""}&order=created_at.desc&limit=${Math.max(1, Math.min(postable ? 200 : 50, Math.floor(limit)))}`), { headers: user(token) });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return (await r.json()) as ExportStatusRow[];
    },
    async requeueFailedExport(id, attempts, spendId, reserveBytes) {
      // One locked step: only a row that is still failed changes, and only if there is room for its video.
      return exportOutcome(await rpc("requeue_export", { p_id: id, p_attempts: attempts, p_spend: spendId ?? null, p_bytes: reserveBytes ?? 0, p_max_bytes: LIMITS.maxUserStorageBytes }));
    },
    async orphanPrefixes(prefixes, remove_) {
      return (await rpc("orphan_prefixes", { p_prefixes: prefixes, p_delete: remove_ })) as string[];
    },
    async sweepCursor(name) {
      return (await one<{ cursor: string }>(await fetchImpl(rest(`sweep_state?name=eq.${enc(name)}&select=cursor`), { headers: svc })))?.cursor ?? "";
    },
    async setSweepCursor(name, cursor) {
      const r = await fetchImpl(rest("sweep_state?on_conflict=name"), { method: "POST", headers: { ...svc, prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ name, cursor }) });
      if (!r.ok) throw new Error(`db_${r.status}`);
    },
    async addCommandLog(a, createdAt) {
      const r = await fetchImpl(rest("command_log"), { method: "POST", headers: { ...svc, prefer: "return=representation" }, body: JSON.stringify({ ...a, created_at: createdAt }) });
      const row = await one<{ id: string }>(r);
      if (!row) throw new Error("db_no_row");
      return row.id;
    },
    async updateCommandLog(id, patch) {
      const r = await fetchImpl(rest(`command_log?id=eq.${enc(id)}`), { method: "PATCH", headers: svc, body: JSON.stringify(patch) });
      if (!r.ok) throw new Error(`db_${r.status}`);
    },
    async commandCountSince(ownerId, kind, since) {
      const r = await fetchImpl(rest(`command_log?owner_id=eq.${enc(ownerId)}&kind=eq.${kind}&created_at=gte.${enc(since)}&outcome=not.in.(limit,unavailable)&select=id&limit=1000`), { headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as unknown[]).length;
    },
    async saveMoments(row, createdAt) {
      const r = await fetchImpl(rest("moments?on_conflict=asset_id"), { method: "POST", headers: { ...svc, prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ ...row, created_at: createdAt }) });
      if (!r.ok) throw new Error(`db_${r.status}`);
    },
    async projectMoments(projectId) {
      const r = await fetchImpl(rest(`moments?project_id=eq.${enc(projectId)}&select=asset_id,owner_id,project_id,length,items&order=created_at.desc&limit=100`), { headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return (await r.json()) as MomentsRow[];
    },
    // ---- Session 29 ----
    async userResultConsent(token) {
      return (await one<{ owner_id: string }>(await fetchImpl(rest("result_consent?select=owner_id&limit=1"), { headers: user(token) }))) !== null;
    },
    async userPostResults(token) {
      const r = await fetchImpl(rest("post_results?select=id,owner_id,project_id,export_id,platform,render_key,posted_on,views,avg_watch_ms,features,counted_at&order=posted_on.desc,id&limit=1000"), { headers: user(token) });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return (await r.json()) as PostResultRow[];
    },
    async giveResultConsent(ownerId) {
      const r = await fetchImpl(rest("result_consent"), { method: "POST", headers: { ...svc, prefer: "resolution=ignore-duplicates" }, body: JSON.stringify({ owner_id: ownerId }) });
      if (!r.ok) throw new Error(`db_${r.status}`);
    },
    async withdrawResultConsent(ownerId) {
      const r = await fetchImpl(rest(`result_consent?owner_id=eq.${enc(ownerId)}`), { method: "DELETE", headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
    },
    async rekeyPostResult(ownerId, projectId, platform, from, to) {
      const r = await fetchImpl(rest(`post_results?owner_id=eq.${enc(ownerId)}&project_id=eq.${enc(projectId)}&platform=eq.${enc(platform)}&render_key=eq.${enc(from)}`), { method: "PATCH", headers: svc, body: JSON.stringify({ render_key: to }) });
      // 409 = a result under the new fingerprint exists already; the save that follows updates that one.
      if (!r.ok && r.status !== 409) throw new Error(`db_${r.status}`);
    },
    async resultExports(ids) {
      const out: { id: string; results_meta: unknown }[] = [];
      // In pages, to keep the address short enough.
      for (let i = 0; i < ids.length; i += 100) out.push(...(await list<{ id: string; results_meta: unknown }>(`exports?id=in.(${ids.slice(i, i + 100).map(enc).join(",")})&select=id,results_meta`)));
      return out;
    },
    async savePostResult(row) {
      const r = await fetchImpl(rest("post_results?on_conflict=project_id,platform,render_key"), {
        method: "POST", headers: { ...svc, prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ ...row, updated_at: new Date().toISOString() }),
      });
      // 409 = the foreign key to result_consent: consent was withdrawn while this request ran.
      if (r.status === 409) return "no_consent";
      if (!r.ok) throw new Error(`db_${r.status}`);
      return "saved";
    },
    async deletePostResult(ownerId, id) {
      const r = await fetchImpl(rest(`post_results?id=eq.${enc(id)}&owner_id=eq.${enc(ownerId)}`), { method: "DELETE", headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
    },
    async saveDocument(a) {
      const body = JSON.stringify(a.expectedVersion === null
        ? { project_id: a.projectId, owner_id: a.ownerId, version: a.version, document: a.document }
        : { version: a.version, document: a.document, ...(a.setAside === undefined ? {} : { set_aside_document: a.setAside, set_aside_at: new Date().toISOString() }) });
      // One statement either way, so the check and the write cannot be separated by another writer.
      const r = a.expectedVersion === null
        ? await fetchImpl(rest("project_documents?select=project_id"), { method: "POST", headers: { ...svc, prefer: "resolution=ignore-duplicates,return=representation" }, body })
        : await fetchImpl(rest(`project_documents?project_id=eq.${enc(a.projectId)}&owner_id=eq.${enc(a.ownerId)}&version=eq.${a.expectedVersion}&select=project_id`), { method: "PATCH", headers: { ...svc, prefer: "return=representation" }, body });
      // A failed check or unstorable text: the database will not hold this document, and sending it again cannot work.
      // The caller has to be able to say so instead of retrying a "server error" for ever.
      // A clip this document names was deleted after it was checked (project_documents_assets).
      if (r.status === 409) {
        const { message } = (await r.json().catch(() => ({}))) as { message?: string };
        if (message === "unknown_asset") return "unknown_asset";
        throw new Error("db_409");
      }
      if (r.status === 400) {
        const { code, message } = (await r.json().catch(() => ({}))) as { code?: string; message?: string };
        if (message === "unknown_asset") return "unknown_asset";
        if (code === "23514" || code === "22P05") return "refused";
      }
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as unknown[]).length > 0 ? "saved" : "conflict";
    },
  };
}
