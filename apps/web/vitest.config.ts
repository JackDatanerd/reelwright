import { defineConfig } from "vitest/config";

export default defineConfig({
  // Next compiles JSX itself ("preserve" in tsconfig); the tests need it turned into calls.
  esbuild: { jsx: "automatic" },
  test: { include: ["test/**/*.test.{ts,tsx}"] },
});
