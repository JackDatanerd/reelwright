import { DurableObject } from "cloudflare:workers";
import type { ExportRequest, ExportRunResult, FacesRequest, FacesRunResult, Pending, RunRequest, RunResult, Unstarted } from "@reelwright/media";
import { LIMITS } from "@reelwright/media";
import type { GateProps } from "./gate";
import type { Env } from "./env";

/**
 * One Durable Object per job; it owns one container instance running apps/media-worker.
 * NOT RUN against real Cloudflare yet. Written from the Containers docs (Durable Object container API):
 *   ctx.container.start({ enableInternet: false }), interceptOutboundHttp(host, handler), getTcpPort(8080).fetch().
 * If this is where staging fails, the HTTP contract with the container (POST /run, GET /health) is host-neutral,
 * so only this file changes to move to Fly.io / Cloud Run.
 */
const INSTANCE = "standard-3"; // 2 vCPU, 8 GiB, 16 GB disk: room for a 5 GB original plus outputs
/**
 * How long a working container outlives a quiet Durable Object. Between two deliveries of one job the next message
 * waits its turn in the queue, behind other people's jobs, so this covers a whole attempt: a container stopped in that
 * gap would start the work again from nothing. A finished or abandoned job's container is destroyed, not left to idle.
 */
export const IDLE_MS = (LIMITS.maxJobSec + 5 * 60) * 1000;

/** Calls in a row that may fail to reach a running container before it is taken to be stuck. */
export const MAX_LOST = 5;

/** What the object remembers between deliveries: the attempt whose work was handed over, and calls lost in a row. */
const HANDED = "handed";
const LOST = "lost";

/** A container that is up and cannot be reached, or will not take the work: our failure, and a counted one, so it cannot go round for ever. */
const STUCK = { ok: false, error: "unavailable" } as const;

export class MediaContainer extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // A restarted object (a deploy, say) has lost the idle time it had set on a container that is still working.
    const c = ctx.container;
    if (c?.running) void ctx.blockConcurrencyWhile(() => c.setInactivityTimeout(IDLE_MS));
  }

  /** Cancelled, or given up on. */
  async stop(): Promise<void> {
    try { await this.ctx.container?.destroy(); } catch { /* already gone */ }
    await this.forget();
  }

  async run(req: RunRequest, attempt: number): Promise<RunResult | Pending | Unstarted> {
    const out = await this.call<RunResult>(attempt, "/run", req, { kind: "media", prefix: req.prefix, originalKey: req.originalKey });
    return out ?? { ok: false, error: "ffmpeg_failed" };
  }

  /** Session 8. The same image serves POST /export; only the gate's allow-lists differ. */
  async runExport(req: ExportRequest, attempt: number): Promise<ExportRunResult | Pending | Unstarted> {
    const out = await this.call<ExportRunResult>(attempt, "/export", req, { kind: "export", prefix: req.prefix, planKey: req.planKey, inputKeys: [...req.inputs.map((i) => i.key), ...(req.fonts ?? []).map((f) => f.key)] });
    return out ?? { ok: false, error: "ffmpeg_failed" };
  }

  /** Session 14. Finds faces in the proxy; the gate lets it read that one file and write one faces file. */
  async runFaces(req: FacesRequest, attempt: number): Promise<FacesRunResult | Pending | Unstarted> {
    const out = await this.call<FacesRunResult>(attempt, "/faces", req, { kind: "faces", prefix: req.prefix, proxyKey: req.proxyKey });
    return out ?? { ok: false, error: "ffmpeg_failed" };
  }

  private async call<T>(attempt: number, path: string, body: unknown, gateProps: GateProps): Promise<T | Pending | Unstarted | null> {
    const c = this.ctx.container;
    if (!c) return null;
    let stillWorking = false;
    const wasRunning = c.running;
    try {
      // This attempt's work was handed to a container that is not running any more: it died between two deliveries.
      // Starting another here would redo the work for ever at no counted cost. It is the same failure as dying mid-call.
      if (!wasRunning && (await this.ctx.storage.get<number>(HANDED)) === attempt) {
        console.error("container gone", this.ctx.id?.name ?? "");
        return null;
      }
      let port: Fetcher;
      try {
        // Image and instance size are chosen here under the durable_object scheduling policy.
        // The installed type definitions lag the docs, hence the cast.
        const images = (c as unknown as { images: { base: unknown } }).images;
        if (!c.running) c.start({ image: images.base, instance: INSTANCE, enableInternet: false } as unknown as ContainerStartupOptions);
        // So that a container that fails to start or dies says why in the logs.
        void (c as unknown as { monitor?: () => Promise<void> }).monitor?.().catch((e: unknown) => console.error("container stopped", this.ctx.id?.name ?? "", e instanceof Error ? e.message : String(e)));
        // ctx.exports is in the docs but not yet in the installed type definitions, hence the cast.
        const exportsMap = (this.ctx as unknown as { exports: Record<string, (o: { props: unknown }) => Fetcher> }).exports;
        const gate = exportsMap["StorageGate"]!({ props: gateProps });
        await c.interceptOutboundHttp("storage.internal", gate);
        port = c.getTcpPort(8080);
        await waitHealthy(port);
        // Without this the runtime stops the container as soon as this object goes quiet between two deliveries.
        await c.setInactivityTimeout(IDLE_MS);
      } catch (e) {
        if (wasRunning) {
          if (await this.keep(c)) { stillWorking = true; return { pending: true }; }
          // Still up: stuck, and ours. Gone: it died with the work, as above.
          return c.running ? (STUCK as T) : null;
        }
        console.error("container not started", this.ctx.id?.name ?? "", e instanceof Error ? e.message : String(e));
        return { unstarted: true };
      }
      // From here the file is being worked on. A container that dies now (out of memory, say) may have died of the file,
      // so it is an ordinary failure. One that never started is reported above, and costs no attempt.
      // Written before the work is sent, so that a restart of this object cannot lose the fact.
      await this.ctx.storage.put(HANDED, attempt);
      try {
        const res = await port.fetch(`http://container${path}?wait=${LIMITS.jobWaitSec * 1000}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
        if (res.status === 202) {
          stillWorking = true; // asked again later: the same id joins the running job
          await this.ctx.storage.delete(LOST);
          return { pending: true };
        }
        // The server answers 200 even when the work crashed, so any other status is the platform's or ours (busy while
        // stopping, an internal error, an image that does not match this Worker), never the file's.
        if (!res.ok) {
          console.error("container refused", this.ctx.id?.name ?? "", res.status);
          return STUCK as T;
        }
        return (await res.json()) as T;
      } catch (e) {
        console.error("container call failed", this.ctx.id?.name ?? "", e instanceof Error ? e.message : String(e));
        // Only the call may have broken. A container that is still up keeps its work, and is asked again.
        if (await this.keep(c)) { stillWorking = true; return { pending: true }; }
        return c.running ? (STUCK as T) : null;
      }
    } finally {
      if (!stillWorking) {
        try { await c.destroy(); } catch { /* already gone */ }
        await this.forget();
      }
    }
  }

  /** Whether a container that could not be reached is left to work. Never for good: a stuck one is destroyed. */
  private async keep(c: { running: boolean }): Promise<boolean> {
    if (!c.running) return false;
    // Stored: a count held in memory starts again whenever this object is restarted, and so would never be reached.
    const lost = ((await this.ctx.storage.get<number>(LOST)) ?? 0) + 1;
    await this.ctx.storage.put(LOST, lost);
    return lost < MAX_LOST;
  }

  /** Nothing is being worked on any more. Never fatal: the answer matters more than this note. */
  private async forget(): Promise<void> {
    try { await this.ctx.storage.delete([HANDED, LOST]); } catch (e) { console.error("container state", e instanceof Error ? e.message : "unknown"); }
  }
}

async function waitHealthy(port: Fetcher): Promise<void> {
  const deadline = Date.now() + 90_000;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const r = await port.fetch("http://container/health");
      if (r.ok) return;
      last = `status ${r.status}`;
    } catch (e) { last = e instanceof Error ? e.message : "error"; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`container_not_healthy: ${last}`);
}

export const CONTAINER_JOB_TIMEOUT_SEC = LIMITS.ffmpegTimeoutSec;
