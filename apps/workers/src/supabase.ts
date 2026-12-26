import type { AssetRow, Db, DocumentRow, ExportRow, ExportStatusRow, JobRow, PostResultRow, ProjectRow, TranscriptRow } from "./env";

/** The columns of `exports` the browser may select (not `document`). */
const EXPORT_STATUS_COLUMNS = "id,project_id,owner_id,status,attempts,error,doc_version,ratio,opening,duration_ms,video_bytes,created_at,started_at,finished_at";

/** Minimal PostgREST client (no SDK) so the Worker stays small and every request is explicit. */
export function createDb(url: string, anonKey: string, serviceKey: string, fetchImpl: typeof fetch = fetch): Db & { verifyUser(token: string): Promise<string | null> } {
  const rest = (path: string) => `${url}/rest/v1/${path}`;
  const user = (token: string): HeadersInit => ({ apikey: anonKey, authorization: `Bearer ${token}` });
  const svc: HeadersInit = { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, "content-type": "application/json" };
  const enc = encodeURIComponent;

  async function one<T>(res: Response): Promise<T | null> {
    if (!res.ok) throw new Error(`db_${res.status}`);
    const rows = (await res.json()) as T[];
    return rows[0] ?? null;
  }

  return {
    async verifyUser(token) {
      const r = await fetchImpl(`${url}/auth/v1/user`, { headers: user(token) });
      if (!r.ok) return null;
      const j = (await r.json()) as { id?: string };
      return typeof j.id === "string" ? j.id : null;
    },
    async userProject(token, id) {
      return one<ProjectRow>(await fetchImpl(rest(`projects?id=eq.${enc(id)}&select=id,owner_id,name`), { headers: user(token) }));
    },
    async userAsset(token, id) {
      return one<AssetRow>(await fetchImpl(rest(`assets?id=eq.${enc(id)}&select=*`), { headers: user(token) }));
    },
    async usage(ownerId) {
      const r = await fetchImpl(rest(`assets?owner_id=eq.${enc(ownerId)}&status=neq.failed&select=size_bytes&limit=10000`), { headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
      const rows = (await r.json()) as { size_bytes: number }[];
      return { bytes: rows.reduce((a, b) => a + Number(b.size_bytes), 0) };
    },
    async assetCountInProject(projectId) {
      const r = await fetchImpl(rest(`assets?project_id=eq.${enc(projectId)}&select=id&limit=1000`), { headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as unknown[]).length;
    },
    async createAsset(a) {
      const r = await fetchImpl(rest("assets"), { method: "POST", headers: { ...svc, prefer: "return=representation" }, body: JSON.stringify(a) });
      const row = await one<AssetRow>(r);
      if (!row) throw new Error("db_empty");
      return row;
    },
    async getAsset(id) {
      return one<AssetRow>(await fetchImpl(rest(`assets?id=eq.${enc(id)}&select=*`), { headers: svc }));
    },
    async updateAsset(id, patch) {
      const r = await fetchImpl(rest(`assets?id=eq.${enc(id)}`), { method: "PATCH", headers: svc, body: JSON.stringify(patch) });
      if (!r.ok) throw new Error(`db_${r.status}`);
    },
    async createJobIfNone(assetId, ownerId, kind = "process_media", params) {
      const r = await fetchImpl(rest("jobs"), {
        method: "POST", headers: { ...svc, prefer: "return=representation" },
        body: JSON.stringify({ asset_id: assetId, owner_id: ownerId, kind, ...(params ? { params } : {}) }),
      });
      if (r.status === 409) return null; // unique index: a live job already exists
      return one<JobRow>(r);
    },
    async getJob(id) {
      return one<JobRow>(await fetchImpl(rest(`jobs?id=eq.${enc(id)}&select=*`), { headers: svc }));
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
      return one<DocumentRow>(await fetchImpl(rest(`project_documents?project_id=eq.${enc(projectId)}&select=*`), { headers: user(token) }));
    },
    async hasTranscript(assetId) {
      const r = await fetchImpl(rest(`transcripts?asset_id=eq.${enc(assetId)}&select=id&limit=1`), { headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as unknown[]).length > 0;
    },
    async createTranscript(t) {
      const r = await fetchImpl(rest("transcripts"), {
        method: "POST", headers: { ...svc, prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify(t),
      });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as unknown[]).length > 0 ? "created" : "exists";
    },
    async assetIdsInProject(projectId) {
      const r = await fetchImpl(rest(`assets?project_id=eq.${enc(projectId)}&select=id&limit=1000`), { headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as { id: string }[]).map((x) => x.id);
    },
    async audioAssetIdsInProject(projectId) {
      const r = await fetchImpl(rest(`assets?project_id=eq.${enc(projectId)}&kind=eq.audio&select=id&limit=1000`), { headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as { id: string }[]).map((x) => x.id);
    },
    // ---- Session 8 ----
    async createExportIfNone(a) {
      const r = await fetchImpl(rest("exports"), {
        method: "POST", headers: { ...svc, prefer: "return=representation" },
        body: JSON.stringify({ project_id: a.projectId, owner_id: a.ownerId, doc_version: a.docVersion, document: a.document, ratio: a.ratio, ...(a.opening ? { opening: a.opening } : {}) }),
      });
      if (r.status === 409) return null; // unique index: this project already has a live export
      return one<ExportRow>(r);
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
    async userExports(token, projectId, limit) {
      const r = await fetchImpl(rest(`exports?project_id=eq.${enc(projectId)}&select=${EXPORT_STATUS_COLUMNS}&order=created_at.desc&limit=${Math.max(1, Math.min(50, Math.floor(limit)))}`), { headers: user(token) });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return (await r.json()) as ExportStatusRow[];
    },
    async requeueFailedExport(id) {
      // One statement: only a row that is still failed changes. The unique index refuses it if another export of the project is live (409).
      const r = await fetchImpl(rest(`exports?id=eq.${enc(id)}&status=eq.failed`), {
        method: "PATCH", headers: { ...svc, prefer: "return=representation" },
        body: JSON.stringify({ status: "queued", error: null, attempts: 0, started_at: null, finished_at: null }),
      });
      if (r.status === 409) return null;
      return one<ExportRow>(r);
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
    async commandCountSince(ownerId, since) {
      const r = await fetchImpl(rest(`command_log?owner_id=eq.${enc(ownerId)}&created_at=gte.${enc(since)}&outcome=neq.limit&select=id&limit=1000`), { headers: svc });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as unknown[]).length;
    },
    // ---- Session 29 ----
    async userResultConsent(token) {
      return (await one<{ owner_id: string }>(await fetchImpl(rest("result_consent?select=owner_id&limit=1"), { headers: user(token) }))) !== null;
    },
    async userPostResults(token) {
      const r = await fetchImpl(rest("post_results?select=id,owner_id,project_id,export_id,platform,render_key,posted_on,views,avg_watch_ms,features&order=posted_on.desc,id&limit=1000"), { headers: user(token) });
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
        : { version: a.version, document: a.document });
      // One statement either way, so the check and the write cannot be separated by another writer.
      const r = a.expectedVersion === null
        ? await fetchImpl(rest("project_documents"), { method: "POST", headers: { ...svc, prefer: "resolution=ignore-duplicates,return=representation" }, body })
        : await fetchImpl(rest(`project_documents?project_id=eq.${enc(a.projectId)}&owner_id=eq.${enc(a.ownerId)}&version=eq.${a.expectedVersion}`), { method: "PATCH", headers: { ...svc, prefer: "return=representation" }, body });
      if (!r.ok) throw new Error(`db_${r.status}`);
      return ((await r.json()) as unknown[]).length > 0 ? "saved" : "conflict";
    },
  };
}
