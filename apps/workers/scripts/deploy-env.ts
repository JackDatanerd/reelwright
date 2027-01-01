/**
 * Refuses to deploy staging with settings that would leave it broken or unsafe. Run by the Deploy staging workflow
 * before anything is uploaded. Prints setting NAMES and what is wrong, never a value.
 */
import { pathToFileURL } from "node:url";
import { PLANNER_MODELS } from "../../../packages/core/src/planner-models";

type Env = Record<string, string | undefined>;

const REQUIRED = [
  "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID",
  "STAGING_SUPABASE_URL", "STAGING_SUPABASE_ANON_KEY", "STAGING_SUPABASE_SERVICE_ROLE_KEY",
  "STAGING_API_URL", "STAGING_WEB_URL",
  "STAGING_R2_ACCESS_KEY_ID", "STAGING_R2_SECRET_ACCESS_KEY", "STAGING_ELEVENLABS_API_KEY",
];
const PLANNER = ["STAGING_PLANNER_PROVIDER", "STAGING_PLANNER_MODEL", "STAGING_PLANNER_API_KEY"];
const PROVIDERS = [...new Set<string>(PLANNER_MODELS.map((m) => m.provider))];

/** "public" and "secret" for the new Supabase keys, or the role inside a legacy JWT key. */
function keyKind(key: string): "public" | "secret" | "unknown" {
  if (key.startsWith("sb_publishable_")) return "public";
  if (key.startsWith("sb_secret_")) return "secret";
  try {
    const role = (JSON.parse(Buffer.from(key.split(".")[1] ?? "", "base64url").toString("utf8")) as { role?: string }).role;
    return role === "anon" ? "public" : role === "service_role" ? "secret" : "unknown";
  } catch { return "unknown"; }
}

export function checkDeployEnv(env: Env): string[] {
  const out: string[] = [];
  const has = (k: string) => Boolean(env[k]);
  for (const k of REQUIRED) if (!has(k)) out.push(`${k} is not set`);
  for (const k of [...REQUIRED, ...PLANNER]) {
    const v = env[k];
    if (v && v !== v.trim()) out.push(`${k} has spaces or a line break at its start or end`);
  }
  // The Worker and the R2 CORS rule compare these character for character, so only the bare origin will do.
  for (const k of ["STAGING_SUPABASE_URL", "STAGING_API_URL", "STAGING_WEB_URL"]) {
    const v = env[k];
    if (!v) continue;
    let origin = "";
    try { origin = new URL(v).origin; } catch { /* reported below */ }
    if (origin !== v || !v.startsWith("https://")) out.push(`${k} must be https://host with no path and no trailing slash`);
  }
  const anon = env.STAGING_SUPABASE_ANON_KEY, service = env.STAGING_SUPABASE_SERVICE_ROLE_KEY;
  // The public key is built into the web pages: a secret key there hands the whole database to every visitor.
  if (anon && keyKind(anon) === "secret") out.push("STAGING_SUPABASE_ANON_KEY is a SECRET key; use the publishable (or anon) key, and rotate the secret key");
  if (service && keyKind(service) === "public") out.push("STAGING_SUPABASE_SERVICE_ROLE_KEY is a public key; use the secret (or service_role) key");
  const set = PLANNER.filter(has);
  if (set.length > 0 && set.length < PLANNER.length) out.push(`the command bar needs all of ${PLANNER.join(", ")}, or none of them`);
  const provider = env.STAGING_PLANNER_PROVIDER;
  if (provider && !PROVIDERS.includes(provider)) out.push(`STAGING_PLANNER_PROVIDER must be one of ${PROVIDERS.join(", ")}`);
  // A model without a listed price is not used, and the command bar would only say it is not set up.
  const models = PLANNER_MODELS.filter((m) => m.provider === provider).map((m) => m.model);
  if (models.length && env.STAGING_PLANNER_MODEL && !models.includes(env.STAGING_PLANNER_MODEL.trim())) out.push(`STAGING_PLANNER_MODEL must be one of ${models.join(", ")} for that provider`);
  // Optional. A name with no listed price would quietly fall back to the command bar's model.
  const moments = env.STAGING_MOMENTS_MODEL?.trim();
  if (moments && !models.includes(moments)) out.push(models.length ? `STAGING_MOMENTS_MODEL must be one of ${models.join(", ")} for that provider` : "STAGING_MOMENTS_MODEL needs the command bar's settings too");
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = checkDeployEnv(process.env);
  if (problems.length) { console.error(`Staging settings are not ready:\n${problems.map((p) => `  - ${p}`).join("\n")}`); process.exit(1); }
  console.log("Staging settings look complete.");
}
