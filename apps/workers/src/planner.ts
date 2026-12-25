import { PLANNER_PROVIDERS, createPlanner, findPlannerModel, type Planner, type PlannerProvider } from "@reelwright/core";
import type { Env } from "./env";

/** Only a provider and model with a listed price, so that every command's cost can be logged. */
export function plannerFor(env: Pick<Env, "PLANNER_PROVIDER" | "PLANNER_MODEL" | "PLANNER_API_KEY">): Planner | null {
  const { PLANNER_PROVIDER: provider, PLANNER_MODEL: model, PLANNER_API_KEY: apiKey } = env;
  if (!apiKey || !model || !(PLANNER_PROVIDERS as readonly string[]).includes(provider ?? "") || !findPlannerModel(provider!, model)) return null;
  return createPlanner(provider as PlannerProvider, { apiKey, model });
}
