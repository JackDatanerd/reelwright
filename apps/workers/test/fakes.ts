import type { AssetRow, CommandLog, Db, Deps, DocumentRow, ExportRow, JobRow, ObjectStore, PostResultRow, ProjectRow, TranscriptRow } from "../src/env";
import type { ExportRequest, ExportRunResult, FacesRequest, FacesRunResult, QueueMessage, RunRequest, RunResult } from "@reelwright/media";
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
  const exportRows: ExportRow[] = [];
  const deleted: string[] = [];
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
  const consents = new Set<string>();
  const postResults: PostResultRow[] = [];
  const db: Db = {
    async userResultConsent(token) { return consents.has(uidOf(token)!); },
    async userPostResults(token) { return postResults.filter((r) => r.owner_id === uidOf(token)); },
    async giveResultConsent(owner) { consents.add(owner); },
    async withdrawResultConsent(owner) {
      consents.delete(owner);
      for (let i = postResults.length - 1; i >= 0; i--) if (postResults[i]!.owner_id === owner) postResults.splice(i, 1); // the cascade
    },
    async savePostResult(r) {
      if (!consents.has(r.owner_id)) return "no_consent";
      const old = postResults.find((x) => x.project_id === r.project_id && x.platform === r.platform && x.render_key === r.render_key);
      if (old) Object.assign(old, r); else postResults.push({ ...r, id: id() });
      return "saved";
    },
    async deletePostResult(owner, rid) { const i = postResults.findIndex((r) => r.id === rid && r.owner_id === owner); if (i >= 0) postResults.splice(i, 1); },
    async addCommandLog(a, createdAt) { const row = { ...a, id: id(), created_at: createdAt }; commandLog.push(row); return row.id; },
    async updateCommandLog(rowId, patch) { Object.assign(commandLog.find((x) => x.id === rowId)!, patch); },
    async commandCountSince(owner, since) { return commandLog.filter((x) => x.owner_id === owner && x.created_at >= since && x.outcome !== "limit").length; },
    // Stand-in for row-level security: the user token decides which rows exist.
    async userProject(token, pid) { const u = uidOf(token); return projects.find((p) => p.id === pid && p.owner_id === u) ?? null; },
    async userAsset(token, aid) { const u = uidOf(token); return assets.find((a) => a.id === aid && a.owner_id === u) ?? null; },
    async usage(owner) { return { bytes: assets.filter((a) => a.owner_id === owner && a.status !== "failed").reduce((s, a) => s + a.size_bytes, 0) }; },
    async assetCountInProject(pid) { return assets.filter((a) => a.project_id === pid).length; },
    async createAsset(a) {
      const row: AssetRow = { ...a, kind: a.kind ?? "video", id: id(), status: "uploading", ext: a.ext as AssetRow["ext"], duration_ms: null, width: null, height: null, fps: null, has_audio: null, error: null };
      assets.push(row); return row;
    },
    async getAsset(aid) { return assets.find((a) => a.id === aid) ?? null; },
    async updateAsset(aid, patch) { Object.assign(assets.find((a) => a.id === aid)!, patch); },
    async createJobIfNone(aid, owner, kind = "process_media", params) {
      if (jobs.some((j) => j.asset_id === aid && j.kind === kind && (j.status === "queued" || j.status === "running"))) return null;
      const j: JobRow = { id: id(), asset_id: aid, owner_id: owner, kind, status: "queued", attempts: 0, params: params ?? {} };
      jobs.push(j); return j;
    },
    async getJob(jid) { return jobs.find((j) => j.id === jid) ?? null; },
    async updateJob(jid, patch) { Object.assign(jobs.find((j) => j.id === jid)!, patch); },

    // Stand-ins for row-level security: the user token decides which rows exist.
    async userTranscript(token, aid) { const u = uidOf(token); return transcripts.find((t) => t.asset_id === aid && t.owner_id === u) ?? null; },
    async userDocument(token, pid) { const u = uidOf(token); return documents.find((x) => x.project_id === pid && x.owner_id === u) ?? null; },
    async hasTranscript(aid) { return transcripts.some((t) => t.asset_id === aid); },
    async createTranscript(t) {
      if (transcripts.some((x) => x.asset_id === t.asset_id)) return "exists";
      transcripts.push({ ...t, id: id() }); return "created";
    },
    async audioAssetIdsInProject(pid) { return assets.filter((a) => a.project_id === pid && a.kind === "audio").map((a) => a.id); },
    async assetIdsInProject(pid) { return assets.filter((a) => a.project_id === pid).map((a) => a.id); },
    // Session 8. The unique index "one live export per project" is mirrored here.
    async createExportIfNone(a) {
      if (exportRows.some((e) => e.project_id === a.projectId && (e.status === "queued" || e.status === "running"))) return null;
      const row: ExportRow = { id: id(), project_id: a.projectId, owner_id: a.ownerId, status: "queued", attempts: 0, error: null, doc_version: a.docVersion, ratio: a.ratio, opening: a.opening ?? null, document: a.document, duration_ms: null, video_bytes: null, created_at: "2026-12-14T08:00:00Z", started_at: null, finished_at: null };
      exportRows.push(row); return { ...row };
    },
    async getExport(eid) { const e = exportRows.find((x) => x.id === eid); return e ? { ...e } : null; },
    async updateExport(eid, patch) { Object.assign(exportRows.find((x) => x.id === eid)!, patch); },
    async userExport(token, eid) { const u = uidOf(token); const e = exportRows.find((x) => x.id === eid && x.owner_id === u); return e ? statusOf(e) : null; },
    async userExports(token, pid, limit) { const u = uidOf(token); return exportRows.filter((x) => x.project_id === pid && x.owner_id === u).slice(-limit).reverse().map(statusOf); },
    async requeueFailedExport(eid) {
      const e = exportRows.find((x) => x.id === eid);
      if (!e || e.status !== "failed") return null;
      if (exportRows.some((x) => x.project_id === e.project_id && (x.status === "queued" || x.status === "running"))) return null;
      Object.assign(e, { status: "queued", error: null, attempts: 0, started_at: null, finished_at: null });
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
      return "saved";
    },
  };
  const storage: ObjectStore = {
    async head(key) { const s = objects.get(key); return s === undefined ? null : { size: s }; },
    async delete(key) { objects.delete(key); blobs.delete(key); deleted.push(key); },
    async getBytes(key) { reads.push(key); return blobs.get(key) ?? null; },
    async putBytes(key, data) {
      if (failPut) throw new Error("r2 down");
      const b = typeof data === "string" ? new TextEncoder().encode(data) : data;
      blobs.set(key, b); objects.set(key, b.byteLength); writes.push(key);
    },
    async presignPut(key, _ct, ttl) { signed.push({ op: "put", key, ttl }); return `https://r2.test/${key}?sig=put`; },
    async presignGet(key, ttl, name) { signed.push({ op: "get", key, ttl }); return `https://r2.test/${key}?sig=get${name ? `&name=${name}` : ""}`; },
  };
  const runs: RunRequest[] = [];
  let runner: (r: RunRequest) => Promise<RunResult> = async () => { throw new Error("no runner"); };
  const exportRuns: ExportRequest[] = [];
  let exportRunner: (r: ExportRequest) => Promise<ExportRunResult> = async () => { throw new Error("no export runner"); };
  const faceRuns: FacesRequest[] = [];
  let faceRunner: (r: FacesRequest) => Promise<FacesRunResult> = async () => { throw new Error("no faces runner"); };
  const deps: Deps = {
    now: () => 1_700_000_000_000,
    verifyUser: async (t) => uidOf(t),
    db, storage,
    enqueue: async (m) => { queue.push(m); },
    runMedia: (r) => { runs.push(r); return runner(r); },
    runExport: (r) => { exportRuns.push(r); return exportRunner(r); },
    runFaces: (r) => { faceRuns.push(r); return faceRunner(r); },
    transcriber: { transcribe: (r) => { transcribeCalls.push(r); return transcribeImpl(r); } },
    planner: null,
  };
  return {
    consents, postResults, commandLog, deps, projects, assets, jobs, queue, objects, blobs, deleted, signed, runs, transcripts, documents, reads, writes, transcribeCalls,
    exportRows, exportRuns, faceRuns,
    setFaceRunner: (f: typeof faceRunner) => { faceRunner = f; },
    setRunner: (f: typeof runner) => { runner = f; },
    setExportRunner: (f: typeof exportRunner) => { exportRunner = f; },
    setTranscriber: (f: typeof transcribeImpl) => { transcribeImpl = f; },
    failStoragePuts: (v: boolean) => { failPut = v; },
  };
}
