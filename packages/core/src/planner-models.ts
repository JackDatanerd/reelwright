// Session 25: list prices and data terms, used for the cost log and the comparison script. They CHANGE: check the
// provider's own pages before relying on them. The language-model figures below were read on 2026-12-25 from
// third-party price and policy listings, not from the providers' pages (ElevenLabs was read from its own page).

import type { PlannerProvider } from "./planner";

export const PRICES_CHECKED = "2026-12-25";

export interface PlannerModel { provider: PlannerProvider; model: string; inputUsdPerMTok: number; outputUsdPerMTok: number }

export const PLANNER_MODELS: readonly PlannerModel[] = [
  { provider: "anthropic", model: "claude-haiku-5-5", inputUsdPerMTok: 0.1, outputUsdPerMTok: 0.5 },
  // Read on 2027-01-01 from the provider's own pricing page. Listed for moment finding (MOMENTS_MODEL).
  { provider: "anthropic", model: "claude-sonnet-5-6", inputUsdPerMTok: 2, outputUsdPerMTok: 10 },
  { provider: "openai", model: "gpt-6-luna", inputUsdPerMTok: 0.1, outputUsdPerMTok: 0.5 },
  { provider: "google", model: "gemini-3.5-flash-lite", inputUsdPerMTok: 0.3, outputUsdPerMTok: 2.5 },
];

export const DATA_TERMS: Record<PlannerProvider, { summary: string; check: string }> = {
  anthropic: { summary: "API data is not used for training by default; inputs and outputs are deleted within 30 days, with exceptions (for example flagged content is kept longer).", check: "https://platform.claude.com/docs/en/manage-claude/api-and-data-retention" },
  openai: { summary: "API data is not used for training unless you opt in; abuse-monitoring logs are kept up to 30 days by default.", check: "OpenAI platform docs, 'Data controls'" },
  google: { summary: "PAID tier: prompts are not used to improve Google products; logged for a limited period (reported as 55 days). UNPAID tier: used to improve products and may be read by people. Use a paid key only.", check: "Gemini API Additional Terms of Service" },
};

/** ElevenLabs speech to text, USD per hour (elevenlabs.io/pricing/api), for voice commands. */
export const VOICE_USD_PER_HOUR = 0.2;

export const findPlannerModel = (provider: string, model: string): PlannerModel | undefined => PLANNER_MODELS.find((m) => m.provider === provider && m.model === model);

export const planCostUsd = (m: PlannerModel, inputTokens: number, outputTokens: number): number =>
  (inputTokens * m.inputUsdPerMTok + outputTokens * m.outputUsdPerMTok) / 1_000_000;
