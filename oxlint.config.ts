import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";
import type { DummyRule, DummyRuleMap, OxlintConfig } from "oxlint";

// @cloudflare/oxlint-config without its root-only options, which the default export adds.
const { options: presetOptions, ...preset } = cloudflare;

// The anti-slop rules the preset does not carry, published by @jfalava/ts-standard. Absolute
// paths, as the preset uses, resolve the same from every workspace config.
const antiSlop = new URL(import.meta.resolve("@jfalava/ts-standard/oxlint"))
  .pathname;

// Agent-tool directories can appear anywhere; never lint them as source.
// Patterns resolve relative to each consuming config's directory.
export const agentIgnores = [
  ".agent/**",
  ".agents/**",
  ".claude/**",
  ".codex/**",
  ".continue/**",
  ".cursor/**",
  ".gemini/**",
  ".opencode/**",
  ".pi/**",
  ".roo/**",
  ".windsurf/**",
];

const antiSlopRules: DummyRuleMap = {
  "oxc/no-accumulating-spread": "error",
  "anti-slop/no-module-mocking": "error",
  "anti-slop/require-safety-comment-for-type-assertion": "error",
};

const builtinRules: DummyRuleMap = {
  "typescript/no-explicit-any": "error",
  "typescript/no-unsafe-assignment": "error",
  "typescript/no-unsafe-call": "error",
  "typescript/no-unsafe-member-access": "error",
  "typescript/no-unsafe-return": "error",
  "no-unused-vars": [
    "error",
    {
      vars: "all",
      args: "after-used",
      caughtErrors: "all",
      ignoreRestSiblings: false,
      varsIgnorePattern: "^_",
      argsIgnorePattern: "^_",
      caughtErrorsIgnorePattern: "^_",
    },
  ],
  "no-undef": "error",
  "no-unreachable": "error",
  "no-dupe-keys": "error",
  "no-dupe-class-members": "error",
  "no-fallthrough": "error",
  // Type imports stay separate, as consistent-type-specifier-style requires.
  "no-duplicate-imports": ["error", { allowSeparateTypeImports: true }],
  "no-implied-eval": "error",
  "no-eval": "error",
  "no-debugger": "error",
  "no-console": [
    "error",
    {
      allow: ["warn", "error", "info"],
    },
  ],
  "no-with": "error",
  "no-proto": "error",
  "no-new-wrappers": "error",
  "no-iterator": "error",
  "no-labels": "error",
  "no-var": "error",
  "no-shadow": [
    "error",
    {
      hoist: "functions",
      builtinGlobals: true,
    },
  ],
  "no-param-reassign": "error",
  "no-extend-native": "error",
  "no-func-assign": "error",
  "no-empty-function": "error",
  "no-extra-bind": "error",
  "no-useless-constructor": "error",
  "no-unused-expressions": "error",
  eqeqeq: [
    "error",
    "always",
    {
      null: "ignore",
    },
  ],
  curly: ["error", "all"],
  "no-implicit-coercion": [
    "error",
    {
      boolean: true,
      number: true,
      string: true,
      disallowTemplateShorthand: true,
    },
  ],
  "prefer-const": [
    "error",
    {
      destructuring: "all",
    },
  ],
  "prefer-arrow-callback": "error",
  complexity: ["error", 12],
  "max-depth": ["error", 4],
  "max-params": ["error", 5],
  "max-statements": ["error", 20],
  "import/no-duplicates": "error",
  "import/no-mutable-exports": "error",
  // Vitest's expect takes a failure message as its second argument.
  "vitest/valid-expect": ["error", { maxArgs: 2 }],
};

// Preset rules left as this repo had them, or turned off for good.
const policyRules: DummyRuleMap = {
  // Off as before the preset; not widened yet.
  "typescript/no-non-null-assertion": "off",
  "typescript/no-unsafe-type-assertion": "off",
  // Taste: `T[]` and `Array<T>` are both fine.
  "typescript/array-type": "off",
  // Effect idioms: `import * as Schema`, Data.TaggedError classes checked with instanceof, and
  // generator callbacks declared next to their Effect.gen.
  "import/no-namespace": "off",
  "@nkzw/no-instanceof": "off",
  "unicorn/consistent-function-scoping": "off",
  "array-callback-return": "off",
  // It reads only React's `htmlFor` and reports a plain `<label for>`.
  "jsx-a11y/label-has-associated-control": "off",
};

const rules: DummyRuleMap = {
  ...preset.rules,
  ...builtinRules,
  ...antiSlopRules,
  ...policyRules,
};

// The preset relaxes these in test files; tests stay as strict as the rest of the code.
const testStrictRules = [
  "typescript/no-explicit-any",
  "typescript/no-non-null-assertion",
  "typescript/no-unsafe-argument",
  "typescript/no-unsafe-assignment",
  "typescript/no-unsafe-member-access",
  "typescript/only-throw-error",
].map((rule): [string, DummyRule] => [rule, rules[rule] ?? "off"]);

const plugins: NonNullable<OxlintConfig["plugins"]> = [
  ...(preset.plugins ?? []),
  "eslint",
  "typescript",
  "unicorn",
  "oxc",
  "import",
  "promise",
];

// Strict application base: type-aware linting over @cloudflare/oxlint-config, the anti-slop
// plugin and this repo's rules, which win where they overlap. Effect's own diagnostics run in
// typecheck and `--type-check` through tsconfig.base.json's `@effect/language-service` entry.
// Options-free because oxlint accepts `options` only in the root config; workspaces spread
// this and pass `--type-aware --type-check` on the command line.
export const base = defineConfig({
  ...preset,
  // No package depends on `react`, so the preset's React plugin, hooks rules included, stays
  // off: its rules assume React and report Effect's `Tag.use(...)`. Without the plugin, oxlint
  // ignores the preset's `react/*` entries in `rules`.
  plugins: plugins.filter(
    (plugin, index) => plugin !== "react" && plugins.indexOf(plugin) === index,
  ),
  jsPlugins: [
    ...(preset.jsPlugins ?? []),
    { name: "anti-slop", specifier: antiSlop },
  ],
  // The preset turns oxlint's correctness category off.
  categories: { correctness: "error" },
  env: {
    node: true,
    browser: false,
    es2022: true,
  },
  globals: {
    Bun: "readonly",
  },
  overrides: [
    ...(preset.overrides ?? []),
    {
      files: [
        "**/*.{test,spec,integration,e2e}.{ts,tsx,mts,cts}",
        "**/__tests__/**/*.{ts,tsx,mts,cts}",
      ],
      rules: {
        ...Object.fromEntries(testStrictRules),
        // A correctness rule, so it ran in tests before the preset turned it off there.
        "typescript/unbound-method": "error",
      },
    },
    {
      files: ["*.test.ts"],
      rules: {
        "no-shadow": "off",
        "max-statements": "off",
      },
    },
  ],
  rules,
});

// Default config for the one-level-deep TypeScript workspaces. Object spread
// instead of oxlint `extends`, which drops env/globals/overrides.
export const workspaceConfig = defineConfig({
  ...base,
  ignorePatterns: [...agentIgnores, "*.d.ts", "**/*.d.ts"],
});

export default defineConfig({
  ...base,
  options: {
    ...presetOptions,
    typeAware: true,
    typeCheck: true,
  },
});
