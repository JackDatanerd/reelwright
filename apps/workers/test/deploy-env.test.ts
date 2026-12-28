import { describe, expect, it } from "vitest";
import { checkDeployEnv } from "../scripts/deploy-env";

const jwt = (role: string) => `x.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.y`;
const good = {
  CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "a", STAGING_SUPABASE_URL: "https://p.supabase.co",
  STAGING_SUPABASE_ANON_KEY: "sb_publishable_x", STAGING_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_x",
  STAGING_API_URL: "https://api.example.workers.dev", STAGING_WEB_URL: "https://web.example.workers.dev",
  STAGING_R2_ACCESS_KEY_ID: "i", STAGING_R2_SECRET_ACCESS_KEY: "s", STAGING_ELEVENLABS_API_KEY: "e",
};

describe("staging settings check", () => {
  it("accepts new-style and legacy keys", () => {
    expect(checkDeployEnv(good)).toEqual([]);
    expect(checkDeployEnv({ ...good, STAGING_SUPABASE_ANON_KEY: jwt("anon"), STAGING_SUPABASE_SERVICE_ROLE_KEY: jwt("service_role") })).toEqual([]);
  });
  it("names every missing setting", () => {
    expect(checkDeployEnv({}).filter((p) => p.endsWith("is not set"))).toHaveLength(Object.keys(good).length);
  });
  it.each(["https://web.example.workers.dev/", "https://web.example.workers.dev/app", "http://web.example.workers.dev", "web.example.workers.dev"])("refuses the web address %s", (url) => {
    expect(checkDeployEnv({ ...good, STAGING_WEB_URL: url })).toHaveLength(1);
  });
  it("refuses swapped keys without printing them", () => {
    const out = checkDeployEnv({ ...good, STAGING_SUPABASE_ANON_KEY: "sb_secret_hidden", STAGING_SUPABASE_SERVICE_ROLE_KEY: jwt("anon") });
    expect(out).toHaveLength(2);
    expect(out.join()).not.toContain("hidden");
  });
  it("wants the command bar settings together", () => {
    expect(checkDeployEnv({ ...good, STAGING_PLANNER_PROVIDER: "openai" })).toHaveLength(1);
    expect(checkDeployEnv({ ...good, STAGING_PLANNER_PROVIDER: "openai", STAGING_PLANNER_MODEL: "gpt-6-luna", STAGING_PLANNER_API_KEY: "k" })).toEqual([]);
    // A mistyped model would deploy and then only say "not set up".
    expect(checkDeployEnv({ ...good, STAGING_PLANNER_PROVIDER: "openai", STAGING_PLANNER_MODEL: "gpt-6-lunna", STAGING_PLANNER_API_KEY: "k" })).toEqual([expect.stringContaining("STAGING_PLANNER_MODEL")]);
  });
});
