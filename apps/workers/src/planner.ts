import { PLANNER_PROVIDERS, createPlanner, findPlannerModel, type Planner, type PlannerProvider } from "@reelwright/core";
import type { Env } from "./env";

/** Only a provider and model with a listed price, so that every command's cost can be logged. */
export function plannerFor(env: { PLANNER_PROVIDER?: string | undefined; PLANNER_MODEL?: string | undefined; PLANNER_API_KEY?: string | undefined }): Planner | null {
  const { PLANNER_PROVIDER: provider, PLANNER_MODEL: model, PLANNER_API_KEY: apiKey } = env;
  if (!apiKey || !model || !(PLANNER_PROVIDERS as readonly string[]).includes(provider ?? "") || !findPlannerModel(provider!, model)) return null;
  return createPlanner(provider as PlannerProvider, { apiKey, model });
}

/** MOMENTS_MODEL is the same provider and key as the command bar's. Unset or unpriced, the command bar's model is used. */
export function momentsPlannerFor(env: Pick<Env, "PLANNER_PROVIDER" | "PLANNER_MODEL" | "PLANNER_API_KEY" | "MOMENTS_MODEL">): Planner | null {
  return plannerFor({ ...env, PLANNER_MODEL: env.MOMENTS_MODEL }) ?? plannerFor(env);
}
