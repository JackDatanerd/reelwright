import { buildExportPlan, isRatio, parseDocument, parseExportPlan, planAssetIds, planSfxAssetIds, resultsMeta, SFX_MAX_FILE_MS, toSrt, toVtt, type Project, type Ratio, type ResultsMeta, type TextOf } from "@reelwright/core";
import { assetPrefix, exportPrefix, isPending, isUnstarted, keys, type ExportError, type ExportMessage, type ExportRunResult } from "@reelwright/media";
import { captionOptionsOf, displayWords, resolveTemplate, styleForRatio, userFontsIn } from "@reelwright/templates";
import type { Deps, ExportRow } from "./env";
import { firmly, handOver, refund, recording, releasing, settle, stopContainer, take, tries, notStarted, waitForRoom, type Held } from "./dispatch";
import type { Outcome } from "./consumer";

export const EXPORT_MAX_ATTEMPTS = 3;

/** Errors a second try cannot fix. Everything else (FFmpeg crash, storage hiccup, a download that failed) is tried up to 3 times. */
const PERMANENT = new Set<ExportError>([
  "plan_invalid", "font_failed", "timeout", "empty", "too_long", "too_many_segments", "too_many_crop_keys", "too_many_captions", "invalid_project", "asset_not_ready",
]);

/**
 * The plan of one output shape. 4:5 and 1:1 use their own caption box, so the plan carries the style as it applies to
 * that shape; the container only needs the plan's frame size. A 9:16 plan is exactly what it was before Session 17.
 */
export function planFor(project: Project, ratio: Ratio) {
  const options = captionOptionsOf(resolveTemplate(project.captionStyle));
  const shaped = ratio === "9:16" ? project : { ...project, captionStyle: { ...styleForRatio(project.captionStyle, ratio) } };
  return buildExportPlan(shaped, options, ratio);
}

/**
 * The platform's own failures give the export back to the day's allowance. `ffmpeg_failed` and `timeout` can come from
 * the project itself, and the rest are the person's to fix.
 */
export const EXPORT_REFUNDED = new Set<ExportError>(["plan_missing", "plan_invalid", "input_failed", "font_failed", "output_failed", "interrupted", "storage_failed", "unavailable",
  // The API accepts only finished files, so one that is not there at render time was lost after that.
  "asset_not_ready",
]);

/**
 * A failed export's video can never be downloaded and is not counted against the allowance, so it goes at once. Removed
 * directly, never queued: a queued removal could run after a retry and take the new video. (The small files stay until
 * the retention step; a retry writes them again.)
 */
export async function dropVideo(d: Deps, row: { id: string; project_id: string; owner_id: string }): Promise<void> {
  await d.storage.delete(keys.exportVideo(exportPrefix(row.owner_id, row.project_id, row.id)))
    .catch((e: unknown) => console.error("failed export video", row.id, e instanceof Error ? e.message : "unknown"));
}

class Stop extends Error {
  constructor(readonly code: ExportError) { super(code); }
}

/**
 * The results measures of a video. B-roll that runs out gives the picture back, so its videos' lengths are part of what
 * was on screen.
 */
export async function measuredMeta(project: Project, projectId: string, d: Deps): Promise<ResultsMeta | null> {
  const lengths = new Map<string, number | null>();
  for (const assetId of new Set((project.overlays ?? []).map((o) => o.assetId))) {
    const a = await d.db.getAsset(assetId);
    lengths.set(assetId, a && a.project_id === projectId ? a.duration_ms : null);
  }
  return resultsMeta(project, (id) => lengths.get(id) ?? null);
}

/**
 * Process one export. The document snapshot taken when the user pressed Export is the only input; the project is never
 * re-read, so a retry renders exactly what was asked for. All the failure paths end in `failed` with a short code the web app words.
 */
export async function handleExport(msg: ExportMessage, d: Deps): Promise<Outcome> {
  const row = await d.db.getExport(msg.exportId);
  // Project deleted meanwhile, or cancelled: nothing may be left rendering for it.
  if (!row || row.status === "failed") {
    if (msg.cont) await stopContainer(d, msg.exportId);
    return "ack";
  }
  if (row.status === "done") return "ack"; // duplicate delivery
  const held = await take("exports", row, msg.cont === true, d, msg.attempt, msg.hop);
  if (!held) return "ack"; // another delivery has it; the sweeper picks up a dead one
  if (held === "full") { await waitForRoom("exports", row, d); return "ack"; }
  // The budget is this request's own: a Retry starts a new one, while `attempts` goes on counting.
  const used = held.attempt - (row.attempt_base ?? 0);
  return releasing("exports", row.id, held, held.claimed && used < EXPORT_MAX_ATTEMPTS, d, () => render(row, held, used, d, held.claimed ? undefined : (msg.answer as ExportRunResult | undefined)));
}

async function render(row: ExportRow, held: Held, used: number, d: Deps, kept?: ExportRunResult): Promise<Outcome> {
  const { attempt } = held;
  const own = exportPrefix(row.owner_id, row.project_id, row.id);
  // A new attempt starts from nothing, not from the last one's percentage.
  if (held.claimed) await d.storage.delete(keys.exportProgress(own)).catch(() => {});

  let video: { bytes: number; durationMs: number } | null = null;
  let meta: ResultsMeta | null = null;
  let code: ExportError | null = null;
  let called = false;
  let answered = false;
  let threw = false;
  let gaveUp = false;
  let said: ExportRunResult | undefined;
  try {
    const parsed = parseDocument(row.document);
    if (!parsed.ok) throw new Stop("invalid_project");
    const project = parsed.project;
    // Only 9:16 takes results. Kept on the row so that the document can be dropped once the files are.
    // (Never a reason to fail the export: without it, results are measured from the document, which then stays.)
    if (row.ratio === "9:16") try { meta = await measuredMeta(project, row.project_id, d); } catch (e) { console.error("results meta", row.id, e instanceof Error ? e.message : "unknown"); }
    const template = resolveTemplate(project.captionStyle);
    if (!isRatio(row.ratio)) throw new Stop("invalid_project");
    const built = planFor(project, row.ratio);
    if (!built.ok) throw new Stop(built.error);
    const plan = built.plan;
    // The plan we are about to store must survive the same check the container applies to it.
    if (!parseExportPlan(JSON.parse(JSON.stringify(plan))).ok) throw new Stop("plan_invalid");

    // Every asset the plan reads must be a finished clip of THIS owner's THIS project. Keys come from ids, never from the plan.
    const inputs: Array<{ assetId: string; key: string; soundTrack?: number }> = [];
    for (const id of planAssetIds(plan)) {
      const a = await d.db.getAsset(id);
      if (!a || a.project_id !== row.project_id || a.owner_id !== row.owner_id || a.status !== "ready") throw new Stop("asset_not_ready");
      // Clips are video, music and sound effects are audio: the container probes each as what it is supposed to be.
      const sfx = planSfxAssetIds(plan).includes(id);
      if ((a.kind ?? "video") !== (sfx || id === plan.music?.assetId ? "audio" : "video")) throw new Stop("asset_not_ready");
      if (sfx && (a.duration_ms ?? 0) > SFX_MAX_FILE_MS) throw new Stop("asset_not_ready");
      const key = keys.original(assetPrefix(a.owner_id, a.project_id, a.id), a.ext);
      // The very file that was accepted, not one put there afterwards with the same upload link.
      // (Not asked again once the render is over: storage is then asked only about what it made.)
      if (!kept && a.source_etag && (await d.storage.head(key))?.etag !== a.source_etag) throw new Stop("asset_not_ready");
      // The sound the person chose for this clip, so the export reads the same one the preview plays.
      inputs.push({ assetId: a.id, key, ...(typeof a.sound_track === "number" && a.kind !== "audio" ? { soundTrack: a.sound_track } : {}) });
    }

    // Uploaded fonts: this owner's only, and still there.
    const wanted = userFontsIn([plan.captionStyle, ...(plan.titles ?? []).map((t) => t.style)]);
    const mine = wanted.length ? new Set((await d.db.fonts(row.owner_id)).map((f) => f.id)) : new Set<string>();
    if (!wanted.every((id) => mine.has(id))) throw new Stop("asset_not_ready");
    const fonts = wanted.map((id) => ({ id, key: keys.font(row.owner_id, id) }));

    const prefix = exportPrefix(row.owner_id, row.project_id, row.id);
    const textOf: TextOf = (words) => displayWords(words, template.text);
    // The delivery that claimed the attempt wrote these, and the container has been reading them since.
    if (held.claimed) try {
      await d.storage.putBytes(keys.exportPlan(prefix), JSON.stringify(plan), "application/json");
      await d.storage.putBytes(keys.exportSrt(prefix), toSrt(plan.captions, textOf), "application/x-subrip; charset=utf-8");
      await d.storage.putBytes(keys.exportVtt(prefix), toVtt(plan.captions, textOf), "text/vtt; charset=utf-8");
    } catch { throw new Stop("storage_failed"); }

    let result;
    called = true;
    if (kept) { result = said = kept; answered = true; }
    else try {
      result = await d.runExport({ exportId: row.id, prefix, planKey: keys.exportPlan(prefix), inputs, ...(fonts.length ? { fonts } : {}) }, attempt);
      answered = !isPending(result);
    } catch (e) {
      threw = true;
      console.error("runExport threw", row.id, e instanceof Error ? e.message : "unknown");
      // The container may well be rendering: ask again. Only an early attempt's first call is better begun afresh.
      if (!held.claimed || used >= EXPORT_MAX_ATTEMPTS) {
        if ((await handOver("exports", row.id, held, d)) === "waiting") return "ack";
        await stopContainer(d, row.id);
        answered = true; // stopped just now
      }
      throw new Stop("unavailable");
    }
    if (isUnstarted(result)) {
      if ((await notStarted("exports", row, held, d)) === "waiting") return "ack";
      gaveUp = threw = true;
      throw new Stop("unavailable");
    }
    if (isPending(result)) {
      if ((await handOver("exports", row.id, held, d)) === "waiting") return "ack";
      await stopContainer(d, row.id);
      answered = true; // stopped just now
      throw new Stop("timeout");
    }
    said = result;
    if (!result.ok) throw new Stop(result.error);
    // Believe the file, not the message: it must be in storage.
    const videoKey = result.outputs.videoKey;
    let head: Awaited<ReturnType<Deps["storage"]["head"]>>;
    try { head = await tries(() => d.storage.head(videoKey)); } catch (e) {
      console.error("output check", row.id, e instanceof Error ? e.message : "unknown");
      // The video may well be there. Look again shortly, without rendering again.
      if ((await handOver("exports", row.id, held, d, result)) === "waiting") return "ack";
      throw new Stop("storage_failed");
    }
    if (!head || head.size === 0 || videoKey !== keys.exportVideo(prefix)) throw new Stop("output_failed");
    video = { bytes: head.size, durationMs: result.info.durationMs };
  } catch (e) {
    // A blip while only re-checking a render that is under way: deliver the message again, at no cost to the export.
    if (!(e instanceof Stop) && !called && !held.claimed) throw e;
    code = e instanceof Stop ? e.code : "interrupted";
    if (!(e instanceof Stop)) console.error("export error", row.id, e instanceof Error ? e.message : "unknown");
  }

  return recording("exports", row.id, held, d, said, async (): Promise<Outcome> => {
    const finished = new Date(d.now()).toISOString();
    if (video) {
      const done = { status: "done" as const, error: null, duration_ms: video.durationMs, video_bytes: video.bytes, finished_at: finished, ...(meta ? { results_meta: meta } : {}) };
      await tries(() => settle("exports", row.id, attempt, done, d));
      return "ack";
    }
    if (!gaveUp && !PERMANENT.has(code!) && used < EXPORT_MAX_ATTEMPTS) return (await settle("exports", row.id, attempt, { status: "queued", error: code }, d)) ? "retry" : "ack";
    if (!answered) await stopContainer(d, row.id);
    if (await firmly(held, EXPORT_MAX_ATTEMPTS, used, () => settle("exports", row.id, attempt, { status: "failed", error: code, finished_at: finished }, d))) {
      await dropVideo(d, row);
      if (threw || EXPORT_REFUNDED.has(code!)) await refund(d, row.spend_id);
    }
    return "ack";
  });
}
