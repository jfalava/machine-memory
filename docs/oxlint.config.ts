import { defineConfig } from "oxlint";

import { agentIgnores, base } from "../oxlint.config.ts";

export default defineConfig({
  ...base,
  ignorePatterns: [
    ...agentIgnores,
    "*.d.ts",
    "**/*.d.ts",
    "dist/**",
    ".astro/**",
    "**/*.astro",
    "*.mdx",
    "*.md",
  ],
  env: { node: true, browser: true, es2022: true },
  globals: {
    ...base.globals,
    Astro: "readonly",
    Fragment: "readonly",
  },
});
