import type { ExportRequest, ExportRunResult, FacesRequest, FacesRunResult, QueueMessage, RunRequest, RunResult, TranscribeParams, Pending, Unstarted, SoundChangeParams, SoundTrack } from "@reelwright/media";
import type { Planner, Token, Transcriber } from "@reelwright/core";

export interface Env {
  BUCKET: R2Bucket;
  MEDIA_QUEUE: Queue<QueueMessage>;
  MEDIA_CONTAINER: DurableObjectNamespace<import("./container").MediaContainer>;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string; // secret
  R2_ACCOUNT_ID: string;
  R2_BUCKET_NAME: string;
  /** "delete": files no record claims are removed. Anything else: they are only logged. */
  ORPHAN_CLEANUP?: string;
  R2_ACCESS_KEY_ID: string; // secret
  R2_SECRET_ACCESS_KEY: string; // secret
  ALLOWED_ORIGINS: string; // comma separated, exact origins
  ELEVENLABS_API_KEY: string; // secret
  /** Session 25: the command bar. All three, or it answers "not set up". */
  PLANNER_PROVIDER?: string;
  PLANNER_MODEL?: string;
  PLANNER_API_KEY?: string; // secret
  /** A stronger model of the same provider for finding moments. Absent: PLANNER_MODEL does it. */
  MOMENTS_MODEL?: string;
  /** Requests per caller address (wrangler "ratelimits"). Absent in local runs: nothing is limited. */
  RATE_LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> };
}

const REQUIRED = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "R2_ACCOUNT_ID", "R2_BUCKET_NAME", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "ALLOWED_ORIGINS", "ELEVENLABS_API_KEY"] as const;

/** Names (never values) of settings that are missing or still hold a placeholder. */
export function configProblems(env: Partial<Env>): string[] {
  const unset = REQUIRED.filter((k) => !env[k]?.trim() || env[k]!.includes("REPLACE"));
  const bindings = (["BUCKET", "MEDIA_QUEUE", "MEDIA_CONTAINER"] as const).filter((k) => !env[k]);
  return [...unset, ...bindings];
}

/** Everything the API and queue consumer need from the outside world; faked in tests. */
/** There is no room in the person's storage for what is about to be made. */
export class StorageFull extends Error {
  constructor() { super("storage_quota"); }
}

export interface Deps {
  /** The bucket scan removes what it finds. Off, it only reports. */
  removeOrphans?: boolean;
  now: () => number;
  /** Returns the user id for a valid access token, else null. */
  verifyUser(token: string): Promise<string | null>;
  db: Db;
  storage: ObjectStore;
  enqueue(msg: QueueMessage, delaySec?: number): Promise<void>;
  /** Destroy a job's or export's container, if it has one (cancelled, or given up on). */
  stopTask(id: string): Promise<void>;
  runMedia(req: RunRequest, attempt: number): Promise<RunResult | Pending | Unstarted>;
  /** Render an export in the sandboxed container (Session 8). */
  runExport(req: ExportRequest, attempt: number): Promise<ExportRunResult | Pending | Unstarted>;
  /** Find faces in a clip's proxy in the sandboxed container (Session 14, for Auto-reframe). */
  runFaces(req: FacesRequest, attempt: number): Promise<FacesRunResult | Pending | Unstarted>;
  /** The speech-to-text provider (ElevenLabs scribe_v3 in production, a mock in tests). */
  transcriber: Transcriber;
  /** Session 25: the command bar's model; null until the owner has chosen one. */
  planner: Planner | null;
  /** The model that finds moments: MOMENTS_MODEL when set, otherwise the planner. */
  momentsPlanner: Planner | null;
}

export type CommandOutcomeCode = "pending" | "ok" | "refused" | "bad_output" | "provider_error" | "limit" | "timeout" | "unavailable";
/** Session 25: one row per command-bar request, for cost and the daily limit. No command text is stored. */
export interface MomentsRow { asset_id: string; owner_id: string; project_id: string; length: string; items: unknown[] }

export interface CommandLog {
  owner_id: string; project_id: string; kind: "command" | "voice" | "moments"; provider: string; model: string; outcome: CommandOutcomeCode;
  input_tokens: number | null; output_tokens: number | null; audio_ms: number | null; cost_usd: number | null;
}

export type NewAsset = { project_id: string; owner_id: string; filename: string; content_type: string; size_bytes: number; ext: string; kind?: "audio" };
export type UsageKind = "transcribe_ms" | "faces" | "export" | "retry" | "voice_ms" | "transcribe_lost_ms";

export interface ProjectRow { id: string; owner_id: string; name: string }
export interface AssetRow {
  id: string; project_id: string; owner_id: string; filename: string; content_type: string;
  size_bytes: number; status: "uploading" | "uploaded" | "processing" | "ready" | "failed"; ext: "mp4" | "mov" | "webm" | "mkv" | "mp3" | "m4a" | "wav" | "ogg";
  /** Set while the file is being sent in parts (see r2.ts). */
  upload_id?: string | null;
  /** When the page last worked on an upload in parts. */
  upload_seen_at?: string | null;
  /** Session 13. Rows from before the migration have none: they are video. */
  kind?: "video" | "audio";
  duration_ms: number | null; width: number | null; height: number | null; fps: number | null; has_audio: boolean | null; error: string | null;
  /** Storage's fingerprint of the file as it was when the upload was accepted. */
  source_etag?: string | null;
  /** Size of what was made from it; counts towards the quota. */
  derived_bytes?: number;
  /** Set when part of the file could not be read; the clip is usable. */
  warning?: "cut_short" | "damaged" | null;
  /** The file's sound tracks when there is more than one, and the one the clip was made from. */
  sound_tracks?: SoundTrack[] | null;
  sound_used?: number | null;
  /** The track the person chose; null = the first that is not silent. */
  sound_track?: number | null;
  /** Set when a single-piece upload link was issued: until then the file can still be written. */
  link_until?: string | null;
  fingerprint?: string | null;
  created_at?: string;
}
export interface JobRow {
  id: string; asset_id: string; owner_id: string; kind: "process_media" | "transcribe" | "faces"; status: "queued" | "running" | "done" | "failed"; attempts: number;
  /**
   * Transcription jobs carry the language choice; a process_media job carries `soundTrack` when it makes a ready clip
   * again from another track. `sending`: set while the paid transcription call is under way (see transcribe.ts).
   */
  params: (Partial<TranscribeParams> & { sending?: true; ranges?: Array<[number, number]> }) | Record<string, never>;
  started_at?: string | null;
  /** The allowance event this job was paid from (transcription), to give back if we fail it. */
  spend_id?: string | null;
  /** How many times the current wait was passed to a new queue message. */
  hop?: number;
  /** Attempts that do not count against the budget: ones whose container never started. */
  attempt_base?: number;
  /** How many times the container could not be started. */
  refused?: number;
}
export interface TranscriptRow {
  id: string; asset_id: string; project_id: string; owner_id: string; provider: string; model: string; language: string | null;
  main_language: string | null; secondary_languages: string[]; audio_ms: number; word_count: number; warnings: string[]; tokens: Token[];
  /** The chosen sound track it was made from; null = the automatic one. */
  sound_track?: number | null;
}
export type NewTranscript = Omit<TranscriptRow, "id">;
export type ExportStatus = "queued" | "running" | "done" | "failed";
/** What the browser may read of an export (no document snapshot). */
export interface ExportStatusRow {
  id: string; project_id: string; owner_id: string; status: ExportStatus; attempts: number; error: string | null; doc_version: number;
  /** Session 17: "9:16", "4:5" or "1:1". */
  ratio: string;
  /** Session 24: which Hook lab opening this export is; null = the project as it is. */
  opening: string | null;
 
  duration_ms: number | null; video_bytes: number | null; created_at: string; started_at: string | null; finished_at: string | null;
  /** Set when retention removed the files. */
  files_removed_at?: string | null;
  /** `attempts` when the current request began (a Retry); it never goes down. */
  attempt_base?: number;
}
export interface ExportRow extends ExportStatusRow {
  /** Snapshot of the project document taken when Export was pressed. Written by the Worker only. */
  document: unknown;
  /** What a post result needs, kept when the files and the document are removed. Never read by the browser. */
  results_meta?: unknown;
  /** The allowance event this request was paid from, to give back if we fail it. */
  spend_id?: string | null;
  hop?: number;
  refused?: number;
}
/** What the sweeper needs of an export: never the document, which can be megabytes. */
export type StaleExport = Pick<ExportRow, "id" | "status" | "attempts" | "attempt_base" | "spend_id">;
/** Session 29: one post's results, as stored. */
export interface PostResultRow {
  id: string; owner_id: string; project_id: string; export_id: string; platform: "tiktok" | "reels" | "shorts"; render_key: string;
  posted_on: string; views: number; avg_watch_ms: number; features: unknown;
  /** Set by the database when the result first had enough views to count; the Worker never writes it. */
  counted_at?: string | null;
}
export type NewPostResult = Omit<PostResultRow, "id" | "counted_at">;
export interface DocumentRow { project_id: string; owner_id: string; version: number; document: unknown }
/** An earlier copy of a saved project, kept by the database (20270102000100_document_backup.sql). */
export interface DocumentBackupRow { previous_document: unknown; previous_saved_at: string | null }

/** A file that could not be read, and the earlier copy of that time (20270109000100, 20270112000100). */
export interface SetAsideRow { set_aside_document: unknown; set_aside_at: string | null; set_aside_previous_document: unknown; set_aside_previous_saved_at: string | null }

export interface FontRow { id: string; owner_id: string; name: string; bytes: number; created_at: string }
export interface PresetRow { id: string; owner_id: string; name: string; style: Record<string, unknown>; updated_at: string }

export interface Db {
  /** The person's own fonts and saved caption styles. Every call names the owner. */
  fonts(ownerId: string): Promise<FontRow[]>;
  addFont(f: { ownerId: string; name: string; bytes: number }): Promise<FontRow | "full">;
  deleteFont(id: string, ownerId: string): Promise<boolean>;
  presets(ownerId: string): Promise<PresetRow[]>;
  savePreset(p: { ownerId: string; name: string; style: Record<string, unknown> }): Promise<PresetRow | "full">;
  deletePreset(id: string, ownerId: string): Promise<boolean>;
  /** Reads with the USER's token, so row-level security decides what exists. */
  userProject(token: string, projectId: string): Promise<ProjectRow | null>;
  userAsset(token: string, assetId: string): Promise<AssetRow | null>;
  /** Everything below runs as the service role, after the caller has checked ownership. */
  /** Checks the quota and creates the asset in one database step, so parallel uploads cannot both pass. */
  reserveAsset(a: NewAsset): Promise<{ code: "ok"; asset: AssetRow } | { code: "storage_quota" | "too_many_assets" }>;
  /** uploading -> uploaded, only if it is still uploading. */
  markUploaded(id: string, etag: string | null): Promise<boolean>;
  /** failed -> uploaded, only if it is still failed. */
  retryAsset(id: string): Promise<boolean>;
  /** Whether a queued or running export reads this file. */
  assetInLiveExport(assetId: string): Promise<boolean>;
  /** Deletes the row unless the saved project names the clip. Nor while an export reads it. Checked and deleted in one step. */
  deleteAsset(id: string): Promise<"deleted" | "in_use">;
  /** The cost record of one paid transcription call. */
  logTranscribeCost(c: { owner_id: string; project_id: string; duration_ms: number }): Promise<void>;
  /** Ids of this user's queued and running work that may own a container. */
  liveContainerIds(ownerId: string): Promise<string[]>;
  /** Bytes that count towards the storage quota. */
  storageUsed(ownerId: string): Promise<number>;
  /** The same count, one entry for each project that keeps anything. */
  storageByProject(ownerId: string): Promise<{ projectId: string; bytes: number }[]>;
  /** The unfinished multipart upload of these very bytes into this project, if there is one. */
  findUpload(u: { ownerId: string; projectId: string; fingerprint: string; size: number; kind: "video" | "audio" }): Promise<AssetRow | null>;
  /** The newest finished exports of a project whose files are still there, however many attempts came after them. */
  userKeptExports(token: string, projectId: string): Promise<ExportStatusRow[]>;
  /** Removes a finished or failed export's files; the row stays. False if it is live or already removed. */
  removeExport(id: string, ownerId: string): Promise<boolean>;
  deleteUser(id: string): Promise<void>;
  /** The new event's id, or null when it would pass the daily limit. */
  spend(ownerId: string, kind: UsageKind, amount: number, limit: number): Promise<string | null>;
  unspend(id: string): Promise<void>;

  /** queued (or running past its lease) -> running, only if nobody else took it since it was read. */
  claimJob(id: string, attempts: number, leaseBefore: string, startedAt: string): Promise<boolean>;
  /** Claims a new attempt that needs a container, if there is room for one more, in all and for its owner. */
  startContainerWork(table: "jobs" | "exports", id: string, attempts: number, leaseBefore: string, startedAt: string, max: number, maxPerOwner: number): Promise<"claimed" | "taken" | "full">;
  /** Sends a clip that is still "uploaded" to the back of the sweeper's line. */
  touchUploaded(id: string): Promise<void>;
  /** Changes a stale row only if it still has the status and attempts it was read with. */
  updateIfUnchanged(table: "jobs" | "exports", row: { id: string; status: string; attempts: number }, patch: Record<string, unknown>): Promise<boolean>;
  /** hop -> hop + 1 while this attempt still runs the row; false if another delivery did it, or the row moved. */
  passOn(table: "jobs" | "exports", id: string, attempt: number, hop: number, status?: "queued" | "running"): Promise<boolean>;
  /** Fails an asset that is still waiting for processing; a ready one is left alone. */
  failUnfinishedAsset(id: string, error: string): Promise<void>;

  // The sweeper (sweep.ts). Service role.
  staleJobs(queuedBefore: string, runningBefore: string, limit: number): Promise<JobRow[]>;
  staleExports(queuedBefore: string, runningBefore: string, limit: number): Promise<StaleExport[]>;
  /** Uploaded clips old enough that they should have a processing job by now. */
  uploadedAssets(before: string, limit: number): Promise<AssetRow[]>;
  /** Clips marked processing that nothing has touched for that long. */
  processingAssets(before: string, limit: number): Promise<AssetRow[]>;
  /** Still "uploading" and started before `createdBefore`: the file may have arrived without the page saying so. */
  uploadingAssets(createdBefore: string, limit: number): Promise<AssetRow[]>;
  /** Still "uploading", begun before this and not worked on since (`upload_seen_at`). */
  abandonedUploads(idleBefore: string, limit: number): Promise<AssetRow[]>;
  /** Only if it is still "uploading" and still idle; false when it was left. */
  deleteAbandonedUpload(id: string, idleBefore: string): Promise<boolean>;
  /** `upload_id`: an unfinished multipart upload to abort as well (its parts are not under the prefix as objects). */
  dueDeletions(now: string, limit: number): Promise<{ id: number; prefix: string; upload_key?: string | null; upload_id?: string | null }[]>;
  finishDeletion(id: number): Promise<void>;
  /** A removal that failed waits until then, so that it cannot stay at the head of the queue. */
  deferDeletion(id: number, until: string): Promise<void>;
  deleteUsageBefore(before: string): Promise<void>;
  /** Queues the files of superseded and long-failed exports for removal, and drops documents nothing can read again. */
  pruneExports(supersededBefore: string, failedBefore: string, limit: number): Promise<void>;
  /** Clips of a project that have a transcript, or a transcription on the way, with their length. */
  transcribedInProject(projectId: string): Promise<{ assetId: string; audioMs: number }[]>;
  /** Which of the project's assets are music files. Asked only when a document names music. */
  audioAssetIdsInProject(projectId: string): Promise<string[]>;
  getAsset(id: string): Promise<AssetRow | null>;
  updateAsset(id: string, patch: Partial<Omit<AssetRow, "id">>): Promise<void>;
  createJobIfNone(assetId: string, ownerId: string, kind?: JobRow["kind"], params?: TranscribeParams | SoundChangeParams | { ranges: Array<[number, number]> }, spendId?: string): Promise<JobRow | null>; // null when a live job of that kind already exists
  getJob(id: string): Promise<JobRow | null>;
  /** The queued or running job of this kind for a file, if there is one. */
  liveJob(assetId: string, kind: JobRow["kind"]): Promise<JobRow | null>;
  updateJob(id: string, patch: Record<string, unknown>): Promise<void>;

  // Session 25. Service role.
  addCommandLog(a: CommandLog, createdAt: string): Promise<string>;
  updateCommandLog(id: string, patch: Partial<CommandLog>): Promise<void>;
  /** Requests of this user since a time, not counting those refused for the limit or never served by the provider. */
  commandCountSince(ownerId: string, kind: CommandLog["kind"], since: string): Promise<number>;

  // Moment finding. Service role; the caller has checked ownership.
  saveMoments(row: MomentsRow, createdAt: string): Promise<void>;
  projectMoments(projectId: string): Promise<MomentsRow[]>;

  // Session 29. Reads with the USER's token; writes as the service role, after the caller has checked ownership.
  userResultConsent(token: string): Promise<boolean>;
  userPostResults(token: string): Promise<PostResultRow[]>;
  giveResultConsent(ownerId: string): Promise<void>;
  /** Deletes the consent row, and with it every result (database cascade). */
  withdrawResultConsent(ownerId: string): Promise<void>;
  /** Move a saved result of one video from an older fingerprint to the present one. */
  rekeyPostResult(ownerId: string, projectId: string, platform: string, from: string, to: string): Promise<void>;
  /** One row per project, app and video: entering it again replaces the numbers. "no_consent" if consent is gone. */
  /** What was measured of these exports when they were made, without their documents. Service role. */
  resultExports(ids: string[]): Promise<{ id: string; results_meta: unknown }[]>;
  savePostResult(r: NewPostResult): Promise<"saved" | "no_consent">;
  deletePostResult(ownerId: string, id: string): Promise<void>;

  // Session 5.
  /** Reads with the USER's token (row-level security decides what exists). */
  userTranscript(token: string, assetId: string): Promise<TranscriptRow | null>;
  userDocument(token: string, projectId: string): Promise<DocumentRow | null>;
  /** Read with the USER's token too. Both fields are null until a second save. */
  userDocumentBackup(token: string, projectId: string): Promise<DocumentBackupRow | null>;
  /** When a file was last set aside; null = never. */
  userSetAsideAt(token: string, projectId: string): Promise<string | null>;
  userSetAside(token: string, projectId: string): Promise<SetAsideRow | null>;
  /** Files set aside before the latest ones, newest first. */
  userSetAsideOlder(token: string, projectId: string): Promise<{ id: number; at: string }[]>;
  userSetAsideCopy(token: string, projectId: string, id: number): Promise<SetAsideRow | null>;
  /** Service role. */
  hasTranscript(assetId: string): Promise<boolean>;
  /** "exists" when a transcript for the asset was already stored (a duplicate delivery), which is fine. */
  /** The languages asked for: of one video's transcript, or of the newest in a project. */
  transcriptLanguages(where: { assetId: string } | { projectId: string }): Promise<{ main_language: string | null; secondary_languages: string[]; sound_track?: number | null } | null>;
  /** `replace` puts this one in place of the video's transcript; without it an existing one is kept. */
  createTranscript(t: NewTranscript, replace?: boolean): Promise<"created" | "exists">;
  assetIdsInProject(projectId: string): Promise<string[]>;
  /**
   * Compare-and-set. expectedVersion null means "there is no document yet": insert, and conflict if one appeared.
   * Otherwise update only where version = expectedVersion. "conflict" means nothing was written.
   */
  // Session 8. Service role unless it says "user".
  /**
   * null when the project already has a live export (the database refuses a second one). `reserveBytes` is set aside
   * from the person's storage while it is made; throws StorageFull when there is no room for that.
   */
  createExportIfNone(a: { projectId: string; ownerId: string; docVersion: number; document: unknown; ratio: string; opening?: string; spendId?: string; reserveBytes?: number }): Promise<ExportRow | null>;
  getExport(id: string): Promise<ExportRow | null>;
  updateExport(id: string, patch: Record<string, unknown>): Promise<void>;
  /** Reads with the USER's token (row-level security decides what exists). */
  userExport(token: string, id: string): Promise<ExportStatusRow | null>;
  userExports(token: string, projectId: string, limit: number, postable?: boolean): Promise<ExportStatusRow[]>;
  /** Failed -> queued with a fresh budget (`attempts` is the row's, and stays). null if it moved or the project has another live export. */
  requeueFailedExport(id: string, attempts: number, spendId?: string, reserveBytes?: number): Promise<ExportRow | null>;
  /** Which of these storage folders no record claims; with `remove` they are queued for deletion. */
  orphanPrefixes(prefixes: string[], remove: boolean): Promise<string[]>;
  /** Where the bucket scan got to. */
  sweepCursor(name: string): Promise<string>;
  setSweepCursor(name: string, cursor: string): Promise<void>;
  saveDocument(a: { projectId: string; ownerId: string; expectedVersion: number | null; version: number; document: unknown;
    /** An unreadable file this save replaces: kept beside it. Only with an `expectedVersion`. */
    setAside?: unknown }): Promise<"saved" | "conflict" | "refused" | "unknown_asset">;
}

export interface UploadedPart { number: number; size: number; etag: string }

export interface ObjectStore {
  head(key: string): Promise<{ size: number; etag?: string } | null>;
  /** Removes every object under a prefix. */
  deletePrefix(prefix: string): Promise<void>;
  /** A page of the users' objects in key order, after `startAfter` ("" = from the beginning). */
  list(startAfter: string, limit: number): Promise<{ objects: { key: string; uploadedMs: number }[]; more: boolean }>;
  delete(key: string): Promise<void>;
  presignPut(key: string, contentType: string, size: number, ttlSec: number): Promise<string>;
  /** An upload sent in parts, so that a failed one can be continued. Returns its id. */
  createMultipart(key: string, contentType: string): Promise<string>;
  presignPart(key: string, uploadId: string, partNumber: number, size: number, ttlSec: number): Promise<string>;
  /** The parts that have arrived; null when storage no longer knows the upload. */
  listParts(key: string, uploadId: string): Promise<UploadedPart[] | null>;
  completeMultipart(key: string, uploadId: string, parts: readonly UploadedPart[]): Promise<void>;
  /** Drop an unfinished upload. One that is already gone is fine. */
  abortMultipart(key: string, uploadId: string): Promise<void>;
  /** `downloadName`: the file name the browser should save it as (adds a Content-Disposition to the signed URL). */
  presignGet(key: string, ttlSec: number, downloadName?: string): Promise<string>;
  /** Whole object, or null if missing. What a container writes is size-limited at the gate. */
  getBytes(key: string): Promise<Uint8Array | null>;
  putBytes(key: string, data: Uint8Array | string, contentType: string): Promise<void>;
}
