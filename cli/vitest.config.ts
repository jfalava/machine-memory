import viteTsConfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";
export default defineConfig({
  plugins: [viteTsConfigPaths({ projects: ["./tsconfig.json"] })],
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    globalSetup: ["tests/global-setup.ts"],
    // Integration cases launch up to two dozen Bun processes while all
    // workspaces test. The slowest takes 8s alone on a 4-core host and passed
    // 15s on a Workers Builds machine, which reruns the check before deploying.
    testTimeout: 60_000,
    // Writes record the agent harness they run under; the tests must not
    // depend on which one launched them. A test sets its own to check it.
    env: { MACHINE_MEMORY_AGENT: "" },
  },
});
