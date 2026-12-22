import { defineConfig } from "@playwright/test";

// NOT RUN in the chat sandbox (no browser could be downloaded there). Run it on a machine with internet:
//   pnpm --filter @reelwright/web build   (with the NEXT_PUBLIC_* values below)
//   pnpm --filter @reelwright/web e2e
// Or use the "Browser check" workflow in GitHub Actions. The page talks only to the fake backend in e2e/.
export const FAKE = { supabase: "http://127.0.0.1:54321", api: "http://127.0.0.1:8787", port: 3100 };

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  retries: 0,
  use: { baseURL: `http://127.0.0.1:${FAKE.port}`, trace: "retain-on-failure" },
  // PW_CHROMIUM: path of an already installed Chromium (the chat sandbox has one that is not the version Playwright expects).
  projects: [{ name: "chromium", use: { browserName: "chromium", ...(process.env.PW_CHROMIUM ? { launchOptions: { executablePath: process.env.PW_CHROMIUM } } : {}) } }],
  webServer: { command: `pnpm exec next start -p ${FAKE.port}`, url: `http://127.0.0.1:${FAKE.port}`, reuseExistingServer: false, timeout: 60_000 },
});
