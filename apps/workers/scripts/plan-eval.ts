// Session 25: run the 20 sample commands against real providers, to choose one (SPEC 13.11).
// Calls paid APIs. Put at least two of ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY in the repo's .env, then:
//   pnpm --filter @reelwright/workers plan-eval
// Another model: PLANNER_EVAL_ANTHROPIC="model:inputUsdPerMTok:outputUsdPerMTok" (also _OPENAI, _GOOGLE).
import { DATA_TERMS, PLANNER_MODELS, PRICES_CHECKED, commandContext, commandPrompt, createPlanner, parsePlan, planCostUsd, type PlannerModel } from "@reelwright/core";
import { TEMPLATES } from "@reelwright/templates";
import { SAMPLE_COMMANDS, matches, sampleProject } from "./plan-cases";

const KEY = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", google: "GEMINI_API_KEY" } as const;

const chosen = PLANNER_MODELS.flatMap((m) => {
  const apiKey = process.env[KEY[m.provider]];
  if (!apiKey) return [];
  const other = process.env[`PLANNER_EVAL_${m.provider.toUpperCase()}`]?.split(":");
  const model: PlannerModel = other?.length === 3 ? { provider: m.provider, model: other[0]!, inputUsdPerMTok: Number(other[1]), outputUsdPerMTok: Number(other[2]) } : m;
  return [{ model, apiKey }];
});
if (chosen.length < 2) {
  console.error(`Set at least two of ${Object.values(KEY).join(", ")}. Found ${chosen.length}.`);
  process.exit(1);
}

const project = sampleProject();
const context = commandContext(project, TEMPLATES);
if (!context.ok) throw new Error(context.reason);

const summary: Array<Record<string, string | number>> = [];
for (const { model, apiKey } of chosen) {
  const planner = createPlanner(model.provider, { apiKey, model: model.model });
  let right = 0, badOutput = 0, errors = 0, answered = 0, input = 0, output = 0, ms = 0;
  console.log(`\n== ${model.provider} ${model.model}`);
  for (const [i, sample] of SAMPLE_COMMANDS.entries()) {
    const started = Date.now();
    try {
      const reply = await planner.plan(commandPrompt(sample.command, context.context));
      ms += Date.now() - started;
      answered++; input += reply.inputTokens; output += reply.outputTokens;
      const plan = parsePlan(reply.text, project, TEMPLATES);
      const ok = plan.ok && matches(plan.operations, sample.expected);
      if (ok) right++;
      if (!plan.ok) badOutput++;
      console.log(`${ok ? "ok  " : "MISS"} ${i + 1}. ${sample.command}${ok ? "" : `\n       ${plan.ok ? JSON.stringify(plan.operations) : `refused (${plan.reason}): ${reply.text.slice(0, 200)}`}`}`);
    } catch (e) {
      errors++;
      console.log(`ERR  ${i + 1}. ${sample.command}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  summary.push({
    provider: model.provider, model: model.model, right: `${right}/${SAMPLE_COMMANDS.length}`, "refused output": badOutput, errors,
    "USD per command": answered ? (planCostUsd(model, input, output) / answered).toFixed(6) : "-",
    "tokens in/out": answered ? `${Math.round(input / answered)}/${Math.round(output / answered)}` : "-",
    "avg ms": answered ? Math.round(ms / answered) : "-",
  });
}

console.log(`\nPrices as listed on ${PRICES_CHECKED} (check them):`);
console.table(summary);
console.log("Data terms (check them):");
for (const { model } of chosen) console.log(`- ${model.provider}: ${DATA_TERMS[model.provider].summary}\n  Check: ${DATA_TERMS[model.provider].check}`);
