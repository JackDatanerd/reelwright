import { defineConfig } from "vitest/config";

export default defineConfig({
  // Next compiles JSX itself ("preserve" in tsconfig); the tests need it turned into calls.
  esbuild: { jsx: "automatic" },
  // Some tests wait up to 8 s for the autosave; the default 5 s limit per test would cut them off on a slow runner.
  test: { include: ["test/**/*.test.{ts,tsx}"], testTimeout: 20_000 },
});
