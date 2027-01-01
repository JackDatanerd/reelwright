import { isExportMessage, type QueueMessage } from "@reelwright/media";
import { ScribeV3Transcriber } from "@reelwright/core";
import { momentsPlannerFor, plannerFor } from "./planner";
import { createApi } from "./api";
import { handleJob } from "./consumer";
import { handleExport } from "./export";
import { sweep } from "./sweep";
import { createDb } from "./supabase";
import { createStore } from "./r2";
import { configProblems, type Deps, type Env } from "./env";

export { MediaContainer } from "./container";
export { StorageGate } from "./gate";

function depsFor(env: Env): Deps {
  const db = createDb(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, env.SUPABASE_SERVICE_ROLE_KEY);
  return {
    now: () => Date.now(),
    verifyUser: db.verifyUser,
    db,
    storage: createStore({ accountId: env.R2_ACCOUNT_ID, bucketName: env.R2_BUCKET_NAME, accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, bucket: env.BUCKET }),
    enqueue: async (m, delaySec) => { await env.MEDIA_QUEUE.send(m, delaySec ? { delaySeconds: delaySec } : undefined); },
    stopTask: (id) => env.MEDIA_CONTAINER.getByName(id).stop(),
    runMedia: (req, attempt) => env.MEDIA_CONTAINER.getByName(req.jobId).run(req, attempt),
    runExport: (req, attempt) => env.MEDIA_CONTAINER.getByName(req.exportId).runExport(req, attempt),
    runFaces: (req, attempt) => env.MEDIA_CONTAINER.getByName(req.jobId).runFaces(req, attempt),
    removeOrphans: env.ORPHAN_CLEANUP === "delete",
    transcriber: new ScribeV3Transcriber({ apiKey: env.ELEVENLABS_API_KEY, timeoutMs: 12 * 60 * 1000 }),
    planner: plannerFor(env),
    momentsPlanner: momentsPlannerFor(env),
  };
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const limiter = env.RATE_LIMITER;
    const app = createApi(() => depsFor(env), () => (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean), {
      problems: () => configProblems(env),
      // A limiter that cannot be reached lets the request through: sign-in still decides what it may do.
      ...(limiter ? { allow: (key: string) => limiter.limit({ key }).then((r) => r.success, () => true) } : {}),
    });
    return app.fetch(request, env, ctx);
  },
  /** Every few minutes (wrangler "triggers"): recover stuck work and remove deleted files. */
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    await sweep(depsFor(env));
  },
  async queue(batch: MessageBatch<QueueMessage>, env: Env): Promise<void> {
    const d = depsFor(env);
    for (const m of batch.messages) {
      try {
        const out = isExportMessage(m.body) ? await handleExport(m.body, d) : await handleJob(m.body, d);
        if (out === "retry") m.retry({ delaySeconds: 30 * m.attempts });
        else m.ack();
      } catch (e) {
        console.error("job error", isExportMessage(m.body) ? m.body.exportId : m.body.jobId, e instanceof Error ? e.message : "unknown");
        m.retry({ delaySeconds: 60 });
      }
    }
  },
} satisfies ExportedHandler<Env, QueueMessage>;
