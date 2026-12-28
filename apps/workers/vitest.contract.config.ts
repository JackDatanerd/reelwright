import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["contract/**/*.contract.ts"], fileParallelism: false, testTimeout: 30_000, hookTimeout: 90_000 },
});
