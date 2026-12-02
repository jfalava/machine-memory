import { defineConfig } from "oxlint";

import { effectWorkspaceConfig } from "../oxlint.config.ts";

// The terminal UI loads only for --pretty and human commands: src/cli/human
// owns every module that imports it, and the rest of the CLI reaches that
// folder only through src/cli/human-loader.ts, whose import() calls load it on
// first use, so JSON output never evaluates it.
export default defineConfig({
  ...effectWorkspaceConfig,
  overrides: [
    ...(effectWorkspaceConfig.overrides ?? []),
    {
      files: ["src/**/*.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: [
                  "@jfalava/ui-effect-cli",
                  "@jfalava/ui-effect-cli/**",
                  "**/human/*",
                ],
                allowTypeImports: true,
                message:
                  "Only src/cli/human imports the terminal UI; reach it through src/cli/human-loader.ts.",
              },
            ],
          },
        ],
      },
    },
    {
      files: ["src/cli/human/**/*.ts", "src/cli/human-loader.ts"],
      rules: { "no-restricted-imports": "off" },
    },
  ],
});
