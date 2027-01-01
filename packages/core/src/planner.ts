// Session 25 (SPEC 13.11): the language model behind the command bar, behind an interface like Transcriber.
// Three adapters, all given the same prompt and all checked by the same parsePlan. Which one is used is the owner's
// choice (PLANNER_PROVIDER), made from the results of `pnpm --filter @reelwright/workers plan-eval`.

import { LATE_FAILURE_MS } from "./transcriber";
export const PLANNER_PROVIDERS = ["anthropic", "openai", "google"] as const;
export type PlannerProvider = (typeof PLANNER_PROVIDERS)[number];

export interface PlanRequest {
  system: string;
  user: string;
  /** For a reply longer than a command's, and a task that needs more than a quick answer. */
  maxOutputTokens?: number;
  effort?: "low" | "medium";
  timeoutMs?: number;
}
export interface PlanReply { text: string; inputTokens: number; outputTokens: number; /** Why there is no complete answer. */ stopped?: "length" | "refused" }

export interface Planner {
  readonly provider: string;
  readonly model: string;
  plan(req: PlanRequest): Promise<PlanReply>;
}

/** "lost": the provider answered well (and bills it) but the reply was cut off on the way. */
export class PlannerError extends Error {
  /** "quota": the account is out of credit or over its spending limit, whatever HTTP status said so. */
  reason?: "quota";
  constructor(readonly code: "http" | "network" | "timeout" | "lost" | "bad_response", message: string, readonly status?: number, /** Tokens the provider counted (and bills) even though there was no usable reply. */ readonly usage?: { inputTokens: number; outputTokens: number }) {
    super(message);
    this.name = "PlannerError";
  }
}

export interface PlannerOptions { apiKey: string; model: string; fetch?: typeof fetch; timeoutMs?: number; /** Wait before the one retry of a busy provider. */ retryMs?: number; /** The clock, for tests. */ now?: () => number }

/** The provider did no work and says to try again, so asking once more costs nothing. */
const BUSY = new Set([429, 500, 502, 503, 529]);

/** OpenAI says "out of credit" or "over your spending limit" with 429 too. Waiting does not fix either. */
const BILLING = new Set(["insufficient_quota", "credit_balance_exhausted", "organization_spend_limit_exceeded", "project_spend_limit_exceeded", "api_key_spend_limit_exceeded", "organization_usage_limit_exceeded"]);
/**
 * Anthropic sends an empty balance, and a spend limit the owner set, as 400 invalid_request_error like any bad request:
 * only the words tell them apart. A wording it does not know falls back to "the provider rejected the request".
 */
const ANTHROPIC_BILLING = /credit balance is too low|reached your specified (workspace )?API usage limits/i;
function outOfCredit(status: number, body: string): boolean {
  if (status !== 429 && status !== 400) return false;
  try {
    const error = (JSON.parse(body) as { error?: { type?: unknown; code?: unknown; message?: unknown; details?: { error_code?: unknown } } }).error;
    if (status === 400) return error?.type === "invalid_request_error" && typeof error.message === "string" && ANTHROPIC_BILLING.test(error.message);
    // The monthly cap of an Anthropic usage tier: a 429 that keeps failing until the next month.
    if (error?.details?.error_code === "enforced_spend_limit_reached") return true;
    return [error?.type, error?.code].some((v) => typeof v === "string" && BILLING.has(v));
  } catch { return false; }
}

const MAX_OUTPUT_TOKENS = 4000;

type Json = Record<string, any>;

interface Wire {
  url: (model: string) => string;
  headers: (key: string) => Record<string, string>;
  body: (model: string, r: PlanRequest) => unknown;
  read: (j: Json) => { text: unknown; input: unknown; output: unknown; stopped?: "length" | "refused" };
}

const WIRES: Record<PlannerProvider, Wire> = {
  anthropic: {
    url: () => "https://api.anthropic.com/v1/messages",
    headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
    // Haiku 5.5 thinks at "medium" effort by default; turning one sentence into operations needs less.
    body: (model, r) => ({ model, max_tokens: r.maxOutputTokens ?? MAX_OUTPUT_TOKENS, ...(model === "claude-haiku-5-5" || r.effort ? { output_config: { effort: r.effort ?? "low" } } : {}), system: r.system, messages: [{ role: "user", content: r.user }] }),
    read: (j) => ({
      text: Array.isArray(j.content) ? j.content.filter((b: Json) => b?.type === "text").map((b: Json) => b.text).join("") : undefined,
      input: j.usage?.input_tokens, output: j.usage?.output_tokens,
      ...(j.stop_reason === "max_tokens" ? { stopped: "length" as const } : j.stop_reason === "refusal" ? { stopped: "refused" as const } : {}),
    }),
  },
  openai: {
    url: () => "https://api.openai.com/v1/chat/completions",
    headers: (key) => ({ authorization: `Bearer ${key}` }),
    // The same low effort as Anthropic's, so that the comparison of providers is even.
    body: (model, r) => ({ model, max_completion_tokens: r.maxOutputTokens ?? MAX_OUTPUT_TOKENS, ...(model === "gpt-6-luna" ? { reasoning_effort: r.effort ?? "low" } : {}), response_format: { type: "json_object" }, messages: [{ role: "system", content: r.system }, { role: "user", content: r.user }] }),
    read: (j) => {
      const choice = j.choices?.[0];
      return {
        text: choice?.message?.content, input: j.usage?.prompt_tokens, output: j.usage?.completion_tokens,
        ...(choice?.finish_reason === "length" ? { stopped: "length" as const } : choice?.finish_reason === "content_filter" || choice?.message?.refusal ? { stopped: "refused" as const } : {}),
      };
    },
  },
  google: {
    url: (model) => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: (key) => ({ "x-goog-api-key": key }),
    body: (_model, r) => ({ systemInstruction: { parts: [{ text: r.system }] }, contents: [{ role: "user", parts: [{ text: r.user }] }], generationConfig: { responseMimeType: "application/json", maxOutputTokens: r.maxOutputTokens ?? MAX_OUTPUT_TOKENS } }),
    read: (j) => {
      const parts = j.candidates?.[0]?.content?.parts;
      const u = j.usageMetadata;
      const why = j.candidates?.[0]?.finishReason;
      return {
        ...(why === "MAX_TOKENS" ? { stopped: "length" as const } : why === "SAFETY" || why === "PROHIBITED_CONTENT" || why === "BLOCKLIST" || why === "RECITATION" || why === "SPII" || j.promptFeedback?.blockReason ? { stopped: "refused" as const } : {}),
        text: Array.isArray(parts) ? parts.filter((p: Json) => !p?.thought).map((p: Json) => p?.text ?? "").join("") : undefined,
        input: u?.promptTokenCount,
        // Thinking tokens are billed as output.
        output: u && (typeof u.candidatesTokenCount === "number" || typeof u.thoughtsTokenCount === "number") ? (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) : undefined,
      };
    },
  },
};

export function createPlanner(provider: PlannerProvider, opts: PlannerOptions): Planner {
  const wire = WIRES[provider];
  // Wrapped, not stored: calling the global fetch as a method throws "Illegal invocation" in Cloudflare Workers.
  const doFetch: typeof fetch = opts.fetch ?? ((input, init) => fetch(input, init));
  return {
    provider,
    model: opts.model,
    async plan(req) {
      let res: Response;
      let text = "";
      const failed = (e: unknown, code: "network" | "lost") => {
        const late = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
        return new PlannerError(late ? "timeout" : code, `Could not reach ${provider}: ${e instanceof Error ? e.message : String(e)}`);
      };
      for (let attempt = 1; ; attempt++) {
        const sentAt = (opts.now ?? Date.now)();
        try {
          res = await doFetch(wire.url(opts.model), {
            method: "POST",
            headers: { "content-type": "application/json", ...wire.headers(opts.apiKey) },
            body: JSON.stringify(wire.body(opts.model, req)),
            signal: AbortSignal.timeout(req.timeoutMs ?? opts.timeoutMs ?? 30_000),
          });
        } catch (e) { throw failed(e, (opts.now ?? Date.now)() - sentAt >= LATE_FAILURE_MS ? "lost" : "network"); }
        try {
          text = await res.text();
        } catch (e) {
          if (res.ok) throw failed(e, "lost");
          text = "";
        }
        if (attempt > 1 || !BUSY.has(res.status) || outOfCredit(res.status, text)) break;
        await new Promise((done) => setTimeout(done, opts.retryMs ?? 1500));
      }
      if (!res.ok) {
        const error = new PlannerError("http", `${provider} returned ${res.status}: ${text.slice(0, 300)}`, res.status);
        if (outOfCredit(res.status, text)) error.reason = "quota";
        throw error;
      }
      let out: ReturnType<Wire["read"]>;
      try { out = wire.read(JSON.parse(text) as Json); } catch { throw new PlannerError("bad_response", `${provider} reply was not JSON`); }
      const stopped = out.stopped ? { stopped: out.stopped } : {};
      // A blocked or cut-off reply may carry no text at all; it was still billed, and the person is told which it was.
      if (out.stopped && typeof out.input === "number") return { text: typeof out.text === "string" ? out.text : "", inputTokens: out.input, outputTokens: typeof out.output === "number" ? out.output : 0, ...stopped };
      if (typeof out.text !== "string" || typeof out.input !== "number" || typeof out.output !== "number") {
        const usage = typeof out.input === "number" ? { inputTokens: out.input, outputTokens: typeof out.output === "number" ? out.output : 0 } : undefined;
        throw new PlannerError("bad_response", `${provider} reply had no text or token counts`, undefined, usage);
      }
      return { text: out.text, inputTokens: out.input, outputTokens: out.output };
    },
  };
}
