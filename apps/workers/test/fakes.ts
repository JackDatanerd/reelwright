import { type FontRow, type PresetRow, StorageFull } from "../src/env";
import type { AssetRow, NewAsset, CommandLog, MomentsRow, Db, Deps, DocumentBackupRow, DocumentRow, ExportRow, JobRow, ObjectStore, PostResultRow, ProjectRow, TranscriptRow } from "../src/env";
import type { ExportRequest, ExportRunResult, FacesRequest, FacesRunResult, QueueMessage, RunRequest, RunResult, Pending } from "@reelwright/media";
import { LIMITS, TRANSIENT_JOB_ERRORS } from "@reelwright/media";
import type { TranscribeRequest, TranscriptResult } from "@reelwright/core";

export const U1 = "11111111-1111-4111-8111-111111111111";
export const U2 = "22222222-2222-4222-8222-222222222222";
export const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // owned by U1
export const P2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // owned by U2
export const tok = (uid: string) => `tok-${uid}`;
export const auth = (uid: string) => ({ authorization: `Bearer ${tok(uid)}`, "content-type": "application/json" });

const statusOf = (e: ExportRow) => { const { document: _d, ...rest } = e; return rest; };

export function makeWorld() {
  const projects: ProjectRow[] = [{ id: P1, owner_id: U1, name: "one" }, { id: P2, owner_id: U2, name: "two" }];
  const assets: AssetRow[] = [];
  const jobs: JobRow[] = [];
  const queue: QueueMessage[] = [];
  const objects = new Map<string, number>(); // key -> size
  const blobs = new Map<string, Uint8Array>(); // key -> bytes (only for objects read or written by the Worker itself)
  const transcripts: TranscriptRow[] = [];
  const documents: DocumentRow[] = [];
  /** The earlier copies the database trigger keeps, by project. A test fills them in. */
  const backups = new Map<string, DocumentBackupRow>();
  const setAside = new Map<string, unknown>();
  /** The rest of what a set-aside keeps: when, and the earlier copy of that time (the database trigger). */
  const setAsideInfo = new Map<string, { at: string; previous: unknown; previousSavedAt: string | null }>();
  /** Earlier set-asides, newest first (the database trigger keeps five). */
  const setAsideOlder = new Map<string, { id: number; document: unknown; at: string; previous: unknown; previousSavedAt: string | null }[]>();
  let setAsideIds = 0;
  const exportRows: ExportRow[] = [];
  const deleted: string[] = [];
  const costs: { owner_id: string; project_id: string; duration_ms: number }[] = [];
  const signed: { op: string; key: string; ttl: number }[] = [];
  const reads: string[] = [];
  const writes: string[] = [];
  let failPut = false;
  const transcribeCalls: TranscribeRequest[] = [];
  let transcribeImpl: (r: TranscribeRequest) => Promise<TranscriptResult> = async () => { throw new Error("no transcriber"); };
  let n = 0;
  const id = () => `${(++n).toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
  const uidOf = (token: string) => (token.startsWith("tok-") ? token.slice(4) : null);

  const commandLog: Array<CommandLog & { id: string; created_at: string }> = [];
  const moments: MomentsRow[] = [];
  const consents = new Set<string>();
  const postResults: PostResultRow[] = [];
  const spends: { id: string; owner: string; kind: string; amount: number }[] = [];
  const stale = new Set<string>();
  /** Uploading long enough for the sweeper to look whether the file arrived. */
  const arrivals = new Set<string>();
  const deletions: { id: number; prefix: string; upload_key?: string; upload_id?: string; not_before?: string }[] = [];
  const listed: { key: string; uploadedMs: number }[] = [];
  const claimed = new Set<string>(); // folders the database knows
  const cursors = new Map<string, string>();
  const deletedUsers: string[] = [];
  const prunes: { superseded: string; failed: string; limit: number }[] = [];
  const stopped: string[] = [];
  /** Puts a row straight in, as tests that need existing assets do. */
  const addAsset = (a: NewAsset): AssetRow => {
    const row: AssetRow = { ...a, kind: a.kind ?? "video", id: id(), status: "uploading", ext: a.ext as AssetRow["ext"], duration_ms: null, width: null, height: null, fps: null, has_audio: null, error: null };
    assets.push(row); return row;
  };
  const fontRows: FontRow[] = [];
  const presetRows: PresetRow[] = [];
  const db: Db = {
    async fonts(owner) { return fontRows.filter((f) => f.owner_id === owner).map((f) => ({ ...f })); },
    async addFont(f) {
      if (fontRows.filter((x) => x.owner_id === f.ownerId).length >= 20) return "full";
      const row = { id: crypto.randomUUID(), owner_id: f.ownerId, name: f.name, bytes: f.bytes, created_at: new Date().toISOString() };
      fontRows.push(row); return { ...row };
    },
    async deleteFont(id, owner) { const i = fontRows.findIndex((f) => f.id === id && f.owner_id === owner); if (i < 0) return false; fontRows.splice(i, 1); return true; },
    async presets(owner) { return presetRows.filter((p) => p.owner_id === owner).map((p) => ({ ...p })); },
    async savePreset(p) {
      let row = presetRows.find((x) => x.owner_id === p.ownerId && x.name === p.name);
      if (!row) {
        if (presetRows.filter((x) => x.owner_id === p.ownerId).length >= 50) return "full";
        presetRows.push((row = { id: crypto.randomUUID(), owner_id: p.ownerId, name: p.name, style: p.style, updated_at: "" }));
      }
      row.style = p.style; return { ...row };
    },
    async deletePreset(id, owner) { const i = presetRows.findIndex((p) => p.id === id && p.owner_id === owner); if (i < 0) return false; presetRows.splice(i, 1); return true; },
    async userResultConsent(token) { return consents.has(uidOf(token)!); },
    async userPostResults(token) { return postResults.filter((r) => r.owner_id === uidOf(token)); },
    async giveResultConsent(owner) { consents.add(owner); },
    async withdrawResultConsent(owner) {
      consents.delete(owner);
      for (let i = postResults.length - 1; i >= 0; i--) if (postResults[i]!.owner_id === owner) postResults.splice(i, 1); // the cascade
    },
    async rekeyPostResult(owner, projectId, platform, from, to) {
      const same = (x: (typeof postResults)[number]) => x.owner_id === owner && x.project_id === projectId && x.platform === platform;
      const old = postResults.find((x) => same(x) && x.render_key === from);
      if (old && !postResults.some((x) => same(x) && x.render_key === to)) old.render_key = to;
    },
    async resultExports(ids) { return exportRows.filter((x) => ids.includes(x.id)).map((x) => ({ id: x.id, results_meta: x.results_meta ?? null })); },
    async savePostResult(r) {
      if (!consents.has(r.owner_id)) return "no_consent";
      const old = postResults.find((x) => x.project_id === r.project_id && x.platform === r.platform && x.render_key === r.render_key);
      if (old) Object.assign(old, r); else postResults.push({ ...r, id: id() });
      return "saved";
    },
    async deletePostResult(owner, rid) { const i = postResults.findIndex((r) => r.id === rid && r.owner_id === owner); if (i >= 0) postResults.splice(i, 1); },
    async addCommandLog(a, createdAt) { const row = { ...a, id: id(), created_at: createdAt }; commandLog.push(row); return row.id; },
    async updateCommandLog(rowId, patch) { Object.assign(commandLog.find((x) => x.id === rowId)!, patch); },
    async saveMoments(row) { const i = moments.findIndex((x) => x.asset_id === row.asset_id); if (i >= 0) moments.splice(i, 1); moments.unshift(structuredClone(row)); },
    async projectMoments(pid) { return moments.filter((x) => x.project_id === pid); },
    async commandCountSince(owner, kind, since) { return commandLog.filter((x) => x.owner_id === owner && x.kind === kind && x.created_at >= since && x.outcome !== "limit" && x.outcome !== "unavailable").length; },
    // Stand-in for row-level security: the user token decides which rows exist.
    async userProject(token, pid) { const u = uidOf(token); return projects.find((p) => p.id === pid && p.owner_id === u) ?? null; },
    async userAsset(token, aid) { const u = uidOf(token); return assets.find((a) => a.id === aid && a.owner_id === u) ?? null; },
    // Stand-in for the reserve_asset function: check and insert with nothing in between.
    async reserveAsset(a) {
      const used = assets.filter((x) => x.owner_id === a.owner_id && (x.status !== "failed" || (TRANSIENT_JOB_ERRORS as readonly string[]).includes(x.error ?? ""))).reduce((n, x) => n + x.size_bytes, 0);
      if (used + a.size_bytes > LIMITS.maxUserStorageBytes) return { code: "storage_quota" };
      if (assets.filter((x) => x.project_id === a.project_id).length >= LIMITS.maxAssetsPerProject) return { code: "too_many_assets" };
      return { code: "ok", asset: addAsset(a) };
    },
    async markUploaded(aid, etag) { const a = assets.find((x) => x.id === aid); if (a?.status !== "uploading") return false; a.status = "uploaded"; a.source_etag = etag; return true; },
    async retryAsset(aid) { const a = assets.find((x) => x.id === aid); if (a?.status !== "failed") return false; a.status = "uploaded"; a.error = null; return true; },
    async deleteAsset(aid) {
      // Mirrors delete_asset(): a clip the saved project names stays.
      const named = (v: unknown): boolean => typeof v === "object" && v !== null && Object.entries(v).some(([k, x]) => (k === "assetId" && x === aid) || named(x));
      const i = assets.findIndex((x) => x.id === aid);
      if (i < 0) return "deleted";
      if (documents.some((r) => r.project_id === assets[i]!.project_id && named(r.document)) || (await db.assetInLiveExport(aid))) return "in_use";
      assets.splice(i, 1); return "deleted";
    },
    async logTranscribeCost(c) { costs.push(c); },
    async liveContainerIds(owner) {
      const live = (s: string) => s === "queued" || s === "running";
      return [...jobs.filter((j) => j.owner_id === owner && j.kind !== "transcribe" && live(j.status)), ...exportRows.filter((e) => e.owner_id === owner && live(e.status))].map((x) => x.id);
    },
    async storageByProject(owner) {
      const per = new Map<string, number>();
      for (const a of assets.filter((x) => x.owner_id === owner)) per.set(a.project_id, (per.get(a.project_id) ?? 0) + a.size_bytes);
      return [...per].map(([projectId, bytes]) => ({ projectId, bytes }));
    },
    async findUpload(u) {
      return [...assets].reverse().find((a) => a.owner_id === u.ownerId && a.project_id === u.projectId && a.fingerprint === u.fingerprint && a.size_bytes === u.size && a.kind === u.kind && a.status === "uploading" && !!a.upload_id) ?? null;
    },
    async userKeptExports(token, pid) { const u = uidOf(token); return exportRows.filter((x) => x.project_id === pid && x.owner_id === u && x.status === "done" && !x.files_removed_at).slice(-50).reverse().map(statusOf); },
    async storageUsed(owner) {
      return assets.filter((a) => a.owner_id === owner && (a.status !== "failed" || (TRANSIENT_JOB_ERRORS as readonly string[]).includes(a.error ?? ""))).reduce((n, a) => n + a.size_bytes + (a.derived_bytes ?? 0), 0)
        + exportRows.filter((e) => e.owner_id === owner && e.status === "done" && !e.files_removed_at).reduce((n, e) => n + (e.video_bytes ?? 0), 0);
    },
    async removeExport(eid, owner) {
      const e = exportRows.find((x) => x.id === eid && x.owner_id === owner);
      if (!e || (e.status !== "done" && e.status !== "failed") || e.files_removed_at) return false;
      e.files_removed_at = "2026-12-27T00:00:00Z"; return true;
    },
    async deleteUser(uid) { deletedUsers.push(uid); },
    async spend(owner, kind, amount, limit) {
      if (spends.filter((x) => x.owner === owner && x.kind === kind).reduce((n, x) => n + x.amount, 0) + amount > limit) return null;
      const row = { id: id(), owner, kind, amount }; spends.push(row); return row.id;
    },
    async unspend(sid) { const i = spends.findIndex((x) => x.id === sid); if (i >= 0) spends.splice(i, 1); },
    async claimJob(jid, attempts, _lease, startedAt) { const j = jobs.find((x) => x.id === jid); if (!j || j.attempts !== attempts || (j.status !== "queued" && !stale.has(jid))) return false; stale.delete(jid); j.status = "running"; j.attempts = attempts + 1; j.started_at = startedAt; return true; },
    async startContainerWork(table, rid, attempts, _lease, startedAt, max, maxPerOwner) {
      const t: any = (table === "jobs" ? jobs : exportRows).find((x) => x.id === rid);
      if (!t || t.attempts !== attempts || (t.status !== "queued" && !stale.has(rid))) return "taken";
      const busy = [...jobs.filter((j) => j.kind !== "transcribe"), ...exportRows].filter((x) => x.status === "running" && !stale.has(x.id));
      if (busy.length >= max || busy.filter((x) => x.owner_id === t.owner_id).length >= maxPerOwner) return "full";
      stale.delete(rid); t.status = "running"; t.attempts = attempts + 1; t.started_at = startedAt; return "claimed";
    },
    async touchUploaded() {},
    async updateIfUnchanged(table, row, patch) {
      const t = (table === "jobs" ? jobs : exportRows).find((x) => x.id === row.id);
      if (!t || t.status !== row.status || t.attempts !== row.attempts) return false;
      Object.assign(t, patch); return true;
    },
    async passOn(table, rid, attempt, hop, status = "running") {
      const t = (table === "jobs" ? jobs : exportRows).find((x) => x.id === rid);
      if (!t || t.status !== status || t.attempts !== attempt || (t.hop ?? 0) !== hop) return false;
      t.hop = hop + 1; return true;
    },
    async assetInLiveExport(aid) {
      const reads = (doc: any) => [...(doc?.project?.sequence ?? []), ...(doc?.project?.overlays ?? []), ...(doc?.project?.sfx ?? []), doc?.project?.music].some((x) => x?.assetId === aid);
      return exportRows.some((e) => (e.status === "queued" || e.status === "running") && reads(e.document));
    },
    async failUnfinishedAsset(aid, error) { const a = assets.find((x) => x.id === aid); if (a && (a.status === "uploaded" || a.status === "processing")) Object.assign(a, { status: "failed", error }); },
    // `stale` stands in for touched_at being old.
    async staleJobs() { return jobs.filter((j) => stale.has(j.id) && (j.status === "queued" || j.status === "running")).map((j) => ({ ...j })); },
    async staleExports() { return exportRows.filter((e) => stale.has(e.id) && (e.status === "queued" || e.status === "running")).map((e) => ({ ...e })); },
    async uploadedAssets() { return assets.filter((a) => a.status === "uploaded" && stale.has(a.id)); },
    async processingAssets() { return assets.filter((a) => a.status === "processing" && stale.has(a.id)); },
    async uploadingAssets() { return assets.filter((a) => a.status === "uploading" && arrivals.has(a.id)); },
    async abandonedUploads(before) { return assets.filter((a) => a.status === "uploading" && stale.has(a.id) && !((a.upload_seen_at ?? "") >= before)); },
    async deleteAbandonedUpload(id, before) {
      const i = assets.findIndex((a) => a.id === id && a.status === "uploading" && !((a.upload_seen_at ?? "") >= before));
      if (i >= 0) assets.splice(i, 1);
      return i >= 0;
    },
    async dueDeletions() { return deletions.map((x) => ({ ...x })); },
    async deferDeletion(did, until) { const x = deletions.find((d) => d.id === did); if (x) x.not_before = until; },
    async finishDeletion(did) { const i = deletions.findIndex((x) => x.id === did); if (i >= 0) deletions.splice(i, 1); },
    async deleteUsageBefore() {},
    // The rule itself is SQL (orphan_prefixes) and is tested in db-tests.
    async orphanPrefixes(prefixes, remove) {
      const found = prefixes.filter((p) => !claimed.has(p));
      if (remove) for (const prefix of found) deletions.push({ id: deletions.length + 1000, prefix });
      return found;
    },
    async sweepCursor(name) { return cursors.get(name) ?? ""; },
    async setSweepCursor(name, c) { cursors.set(name, c); },
    // The rule itself is SQL (prune_exports) and is tested in db-tests.
    async pruneExports(superseded, failed, limit) { prunes.push({ superseded, failed, limit }); },
    async getAsset(aid) { return assets.find((a) => a.id === aid) ?? null; },
    async updateAsset(aid, patch) { Object.assign(assets.find((a) => a.id === aid)!, patch); },
    async createJobIfNone(aid, owner, kind = "process_media", params, spendId) {
      if (jobs.some((j) => j.asset_id === aid && j.kind === kind && (j.status === "queued" || j.status === "running"))) return null;
      const j: JobRow = { id: id(), asset_id: aid, owner_id: owner, kind, status: "queued", attempts: 0, params: params ?? {}, ...(spendId ? { spend_id: spendId } : {}) };
      jobs.push(j); return j;
    },
    async getJob(jid) { return jobs.find((j) => j.id === jid) ?? null; },
    async liveJob(aid, kind) { const j = jobs.find((x) => x.asset_id === aid && x.kind === kind && (x.status === "queued" || x.status === "running")); return j ? { ...j } : null; },
    async updateJob(jid, patch) { Object.assign(jobs.find((j) => j.id === jid)!, patch); },

    // Stand-ins for row-level security: the user token decides which rows exist.
    async userTranscript(token, aid) { const u = uidOf(token); return transcripts.find((t) => t.asset_id === aid && t.owner_id === u) ?? null; },
    async userDocumentBackup(token, pid) { const u = uidOf(token); const d = documents.find((x) => x.project_id === pid && x.owner_id === u); return d ? backups.get(pid) ?? { previous_document: null, previous_saved_at: null } : null; },
    async userSetAsideAt(token, pid) { const u = uidOf(token); return documents.some((x) => x.project_id === pid && x.owner_id === u) ? setAsideInfo.get(pid)?.at ?? null : null; },
    async userSetAside(token, pid) {
      const u = uidOf(token);
      if (!documents.some((x) => x.project_id === pid && x.owner_id === u)) return null;
      const info = setAsideInfo.get(pid);
      return { set_aside_document: setAside.get(pid) ?? null, set_aside_at: info?.at ?? null, set_aside_previous_document: info?.previous ?? null, set_aside_previous_saved_at: info?.previousSavedAt ?? null };
    },
    async userSetAsideOlder(token, pid) {
      const u = uidOf(token);
      return documents.some((x) => x.project_id === pid && x.owner_id === u) ? (setAsideOlder.get(pid) ?? []).map((x) => ({ id: x.id, at: x.at })) : [];
    },
    async userSetAsideCopy(token, pid, id) {
      const u = uidOf(token);
      const x = documents.some((d) => d.project_id === pid && d.owner_id === u) ? setAsideOlder.get(pid)?.find((o) => o.id === id) : undefined;
      return x ? { set_aside_document: x.document, set_aside_at: x.at, set_aside_previous_document: x.previous, set_aside_previous_saved_at: x.previousSavedAt } : null;
    },
    async userDocument(token, pid) { const u = uidOf(token); return documents.find((x) => x.project_id === pid && x.owner_id === u) ?? null; },
    async hasTranscript(aid) { return transcripts.some((t) => t.asset_id === aid); },
    async transcriptLanguages(where) {
      const found = "assetId" in where ? transcripts.find((t) => t.asset_id === where.assetId) : [...transcripts].reverse().find((t) => t.project_id === where.projectId);
      return found ? { main_language: found.main_language, secondary_languages: found.secondary_languages, sound_track: found.sound_track ?? null } : null;
    },
    async createTranscript(t, replace) {
      const at = transcripts.findIndex((x) => x.asset_id === t.asset_id);
      if (at >= 0 && replace) { transcripts[at] = { ...t, id: transcripts[at]!.id }; return "created"; }
      if (at >= 0) return "exists";
      transcripts.push({ ...t, id: id() }); return "created";
    },
    async transcribedInProject(pid) {
      const byAsset = new Map(jobs.filter((j) => j.kind === "transcribe" && (j.status === "queued" || j.status === "running"))
        .flatMap((j) => { const a = assets.find((x) => x.id === j.asset_id && x.project_id === pid); return a ? [[a.id, a.duration_ms ?? 0] as const] : []; }));
      for (const t of transcripts) if (t.project_id === pid) byAsset.set(t.asset_id, t.audio_ms);
      return [...byAsset].map(([assetId, audioMs]) => ({ assetId, audioMs }));
    },
    async audioAssetIdsInProject(pid) { return assets.filter((a) => a.project_id === pid && a.kind === "audio").map((a) => a.id); },
    async assetIdsInProject(pid) { return assets.filter((a) => a.project_id === pid).map((a) => a.id); },
    // Session 8. The unique index "one live export per project" is mirrored here.
    async createExportIfNone(a) {
      // Stand-in for create_export: room is checked before the row is made.
      if ((await db.storageUsed(a.ownerId)) + (a.reserveBytes ?? 0) > LIMITS.maxUserStorageBytes) throw new StorageFull();
      if (exportRows.some((e) => e.project_id === a.projectId && (e.status === "queued" || e.status === "running"))) return null;
      const row: ExportRow = { id: id(), project_id: a.projectId, owner_id: a.ownerId, status: "queued", attempts: 0, error: null, doc_version: a.docVersion, ratio: a.ratio, opening: a.opening ?? null, document: a.document, duration_ms: null, video_bytes: null, created_at: "2026-12-14T08:00:00Z", started_at: null, finished_at: null, ...(a.spendId ? { spend_id: a.spendId } : {}) };
      exportRows.push(row); return { ...row };
    },
    async getExport(eid) { const e = exportRows.find((x) => x.id === eid); return e ? { ...e } : null; },
    async updateExport(eid, patch) { Object.assign(exportRows.find((x) => x.id === eid)!, patch); },
    async userExport(token, eid) { const u = uidOf(token); const e = exportRows.find((x) => x.id === eid && x.owner_id === u); return e ? statusOf(e) : null; },
    async userExports(token, pid, limit, postable) { const u = uidOf(token); return exportRows.filter((x) => x.project_id === pid && x.owner_id === u && (!postable || (x.status === "done" && x.ratio === "9:16"))).slice(-limit).reverse().map(statusOf); },
    async requeueFailedExport(eid, attempts, spendId, reserveBytes) {
      const owner = exportRows.find((x) => x.id === eid)?.owner_id;
      if (owner && (await db.storageUsed(owner)) + (reserveBytes ?? 0) > LIMITS.maxUserStorageBytes) throw new StorageFull();
      const e = exportRows.find((x) => x.id === eid);
      if (!e || e.status !== "failed" || e.attempts !== attempts || e.files_removed_at) return null;
      if (exportRows.some((x) => x.project_id === e.project_id && (x.status === "queued" || x.status === "running"))) return null;
      Object.assign(e, { status: "queued", error: null, attempt_base: attempts, started_at: null, finished_at: null, spend_id: spendId ?? null, refused: 0 });
      return { ...e };
    },
    async saveDocument(a) {
      // Mirrors the database: one atomic compare-and-set, and the trigger that refuses a version that does not rise.
      const row = documents.find((x) => x.project_id === a.projectId);
      if (a.expectedVersion === null) {
        if (row) return "conflict";
        documents.push({ project_id: a.projectId, owner_id: a.ownerId, version: a.version, document: a.document });
        return "saved";
      }
      if (!row || row.owner_id !== a.ownerId || row.version !== a.expectedVersion) return "conflict";
      if (a.version <= row.version) throw new Error("document version must increase");
      row.version = a.version; row.document = a.document;
      if (a.setAside !== undefined) {
        const last = setAsideInfo.get(a.projectId);
        if (last) setAsideOlder.set(a.projectId, [{ id: ++setAsideIds, document: setAside.get(a.projectId), ...last }, ...(setAsideOlder.get(a.projectId) ?? [])].slice(0, 5));
        setAside.set(a.projectId, a.setAside);
        const kept = backups.get(a.projectId), before = setAsideInfo.get(a.projectId);
        setAsideInfo.set(a.projectId, { at: new Date().toISOString(), previous: kept?.previous_document ?? before?.previous ?? null, previousSavedAt: kept?.previous_saved_at ?? before?.previousSavedAt ?? null });
      }
      return "saved";
    },
  };
  const etags = new Map<string, string>();
  const multiparts = new Map<string, { key: string; parts: Map<number, number> }>();
  const storage: ObjectStore = {
    async list(startAfter, limit) {
      const all = listed.filter((o) => o.key > startAfter).sort((a, b) => (a.key < b.key ? -1 : 1));
      return { objects: all.slice(0, limit), more: all.length > limit };
    },
    async head(key) { const s = objects.get(key); return s === undefined ? null : { size: s, etag: etags.get(key) ?? `etag-${s}` }; },
    async deletePrefix(prefix) { for (const k of [...objects.keys()]) if (k.startsWith(prefix)) { objects.delete(k); blobs.delete(k); deleted.push(k); } },
    async delete(key) { objects.delete(key); blobs.delete(key); deleted.push(key); },
    async getBytes(key) { reads.push(key); return blobs.get(key) ?? null; },
    async putBytes(key, data) {
      if (failPut) throw new Error("r2 down");
      const b = typeof data === "string" ? new TextEncoder().encode(data) : data;
      blobs.set(key, b); objects.set(key, b.byteLength); writes.push(key);
    },
    async createMultipart(key) { const id = `mp-${multiparts.size + 1}`; multiparts.set(id, { key, parts: new Map() }); return id; },
    async presignPart(key, uploadId, n, size, ttl) { signed.push({ op: "put", key, ttl }); return `https://r2.test/${key}?uploadId=${uploadId}&partNumber=${n}&size=${size}`; },
    async listParts(_key, uploadId) { const m = multiparts.get(uploadId); return m ? [...m.parts].map(([number, size]) => ({ number, size, etag: `e${number}` })) : null; },
    async completeMultipart(key, uploadId, parts) { objects.set(key, parts.reduce((n, p) => n + p.size, 0)); multiparts.delete(uploadId); },
    async abortMultipart(_key, uploadId) { multiparts.delete(uploadId); },
    async presignPut(key, _ct, _size, ttl) { signed.push({ op: "put", key, ttl }); return `https://r2.test/${key}?sig=put`; },
    async presignGet(key, ttl, name) { signed.push({ op: "get", key, ttl }); return `https://r2.test/${key}?sig=get${name ? `&name=${name}` : ""}`; },
  };
  const runs: RunRequest[] = [];
  let runner: (r: RunRequest) => Promise<RunResult | Pending> = async () => { throw new Error("no runner"); };
  const exportRuns: ExportRequest[] = [];
  let exportRunner: (r: ExportRequest) => Promise<ExportRunResult | Pending> = async () => { throw new Error("no export runner"); };
  const faceRuns: FacesRequest[] = [];
  let faceRunner: (r: FacesRequest) => Promise<FacesRunResult | Pending> = async () => { throw new Error("no faces runner"); };
  const deps: Deps = {
    now: () => 1_700_000_000_000,
    verifyUser: async (t) => uidOf(t),
    db, storage,
    enqueue: async (m) => { queue.push(m); },
    stopTask: async (id) => { stopped.push(id); },
    // A container that answers "ok" has written its files first, as the real one does.
    runMedia: async (r) => {
      runs.push(r);
      const out = await runner(r);
      if ("ok" in out && out.ok) for (const f of ["proxy.mp4", "audio.m4a", "waveform.json"]) objects.set(`${r.prefix}${f}`, 1);
      return out;
    },
    runExport: (r) => { exportRuns.push(r); return exportRunner(r); },
    runFaces: async (r) => {
      faceRuns.push(r);
      const out = await faceRunner(r);
      if ("ok" in out && out.ok) objects.set(`${r.prefix}faces.json`, 1);
      return out;
    },
    transcriber: { transcribe: (r) => { transcribeCalls.push(r); return transcribeImpl(r); } },
    planner: null,
    momentsPlanner: null,
  };
  return {
    consents, postResults, commandLog, moments, deps, projects, assets, jobs, queue, objects, blobs, deleted, signed, runs, transcripts, documents, backups, setAside, reads, writes, transcribeCalls,
    costs, arrivals, multiparts, exportRows, exportRuns, faceRuns, addAsset, spends, stale, deletions, listed, claimed, cursors, deletedUsers, prunes, etags, stopped,
    setFaceRunner: (f: typeof faceRunner) => { faceRunner = f; },
    setRunner: (f: typeof runner) => { runner = f; },
    setExportRunner: (f: typeof exportRunner) => { exportRunner = f; },
    setTranscriber: (f: typeof transcribeImpl) => { transcribeImpl = f; },
    failStoragePuts: (v: boolean) => { failPut = v; },
  };
}
