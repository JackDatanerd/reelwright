import { WorkerEntrypoint } from "cloudflare:workers";
import { handleExportGate, handleFacesGate, handleStorageGate } from "@reelwright/media";
import type { Env } from "./env";

/** Set by the Durable Object that owns the container, never by the container itself. */
export type GateProps =
  | { kind: "media"; prefix: string; originalKey: string }
  | { kind: "export"; prefix: string; planKey: string; inputKeys: string[] }
  | { kind: "faces"; prefix: string; proxyKey: string };

/**
 * Outbound handler for the media container. The container's only network path is the host name
 * `storage.internal`, which Cloudflare routes here. What it may read and write depends on the job.
 */
export class StorageGate extends WorkerEntrypoint<Env, GateProps> {
  override async fetch(request: Request): Promise<Response> {
    const p = this.ctx.props;
    const bucket = this.env.BUCKET as never;
    if (p.kind === "export") return handleExportGate(request, bucket, p.prefix, p.planKey, p.inputKeys);
    if (p.kind === "faces") return handleFacesGate(request, bucket, p.prefix, p.proxyKey);
    return handleStorageGate(request, bucket, p.prefix, p.originalKey);
  }
}
