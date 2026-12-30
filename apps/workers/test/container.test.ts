// Which failures of the container call are certainly the platform's: only those are thrown (and so refunded).
import { fakeStorage } from "./fake-do-storage";
import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ DurableObject: class { constructor(public ctx: unknown, public env: unknown) {} } }));
const { MediaContainer } = await import("../src/container");

function make(job: () => Promise<Response>, over: { running?: boolean; start?: () => void } = {}) {
  const calls: string[] = [];
  const ctx = {
    container: {
      running: over.running ?? false, images: { base: {} },
      start: over.start ?? (() => calls.push("start")), destroy: async () => { calls.push("destroy"); },
      interceptOutboundHttp: async () => {}, setInactivityTimeout: async () => {},
      getTcpPort: () => ({ fetch: async (url: string) => (url.endsWith("/health") ? new Response("ok") : job()) }),
    },
    exports: { StorageGate: () => ({}) },
    storage: fakeStorage(), blockConcurrencyWhile: async (f: () => Promise<void>) => f(),
  };
  const box = new (MediaContainer as unknown as new (c: unknown, e: unknown) => InstanceType<typeof MediaContainer>)(ctx, {});
  return { calls, ctx, run: () => box.run({ jobId: "j", prefix: "p", originalKey: "p/o" }, 1) };
}

describe("the container call", () => {
  it("answers ffmpeg_failed, without throwing, when the container dies while working", async () => {
    const c = make(async () => { throw new Error("connection lost"); });
    expect(await c.run()).toEqual({ ok: false, error: "ffmpeg_failed" });
    expect(c.calls).toEqual(["start", "destroy"]);
  });

  it("says the container never started when it could not be", async () => {
    const c = make(async () => new Response(null), { start: () => { throw new Error("no container instance available"); } });
    expect(await c.run()).toEqual({ unstarted: true });
  });

  it("leaves a working container alone, not \"never started\", when it cannot be set up again", async () => {
    const c = make(async () => new Response(null), { running: true });
    const inner = c.ctx.container as { interceptOutboundHttp: () => Promise<void> };
    inner.interceptOutboundHttp = async () => { throw new Error("reset"); };
    expect(await c.run()).toEqual({ pending: true });
    expect(c.calls).toEqual([]);
  });

  it("leaves a container that is still working alive", async () => {
    const c = make(async () => new Response(null, { status: 202 }));
    expect(await c.run()).toEqual({ pending: true });
    expect(c.calls).toEqual(["start"]);
  });
});
