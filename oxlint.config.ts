import { recommended } from "@effect/tsgo/oxlint-presets";
import { defineConfig, type DummyRuleMap } from "oxlint";

// Oxlint rejects relative jsPlugins specifiers inside configs consumed via
// `extends`, so the base exposes a factory and each workspace registers the
// plugins itself with a path prefix relative to its own directory
// (".." for workspace roots, "../.." if nested).
export const antiSlopJsPlugins = (specifierPrefix: string) => [
  {
    name: "anti-slop",
    specifier: `${specifierPrefix}/tools/oxlint/anti-slop/index.ts`,
  },
  {
    name: "anti-slop-effect",
    specifier: `${specifierPrefix}/tools/oxlint/anti-slop/effect/index.ts`,
  },
];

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

export const antiSlopRules: DummyRuleMap = {
  "oxc/no-accumulating-spread": "error",
  "anti-slop/no-array-filter-map": "error",
  "anti-slop/no-reduce-accumulator-copy": "error",
  "anti-slop-effect/no-manual-effect-error-tag": "error",
  "anti-slop-effect/no-manual-tag-comparison": "error",
  "anti-slop-effect/no-manual-tagged-construction": "error",
  "anti-slop-effect/prefer-effect-match": "error",
  "anti-slop/no-chained-type-assertions": "error",
  "anti-slop/no-conditional-empty-object-spread": "error",
  "anti-slop/no-known-value-widening": "error",
  "anti-slop/no-module-mocking": "error",
  "anti-slop/no-object-parameters": "error",
  "anti-slop/no-reflect-apply": "error",
  "anti-slop/no-reflect-get": "error",
  "anti-slop/no-runtime-typeof": "error",
  "anti-slop/no-shape-in-symbol-names": "error",
  "anti-slop/no-unknown-parameters": "error",
  "anti-slop/no-unknown-returns": "error",
  "anti-slop/no-unknown-type-aliases": "error",
  "anti-slop/no-unsafe-dictionary-type": "error",
  "anti-slop/no-widen-then-assert": "error",
  "anti-slop/require-safety-comment-for-type-assertion": "error",
  "anti-slop-effect/no-service-constructor-imports": "error",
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
  "no-duplicate-imports": "error",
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
};

// Strict application base: type-aware linting over the built-in plugins, the
// @effect/tsgo recommended preset and the vendored anti-slop rules. Options-free
// because oxlint accepts `options.typeAware`/`typeCheck` only in the root config;
// workspaces spread this and pass `--type-aware --type-check` on the command line.
export const base = defineConfig({
  plugins: [
    ...(recommended.plugins ?? []),
    "eslint",
    "react",
    "typescript",
    "unicorn",
    "oxc",
    "import",
    "promise",
  ],
  env: {
    node: true,
    browser: false,
    es2022: true,
  },
  globals: {
    Bun: "readonly",
  },
  overrides: [
    {
      files: ["*.test.ts"],
      rules: {
        "no-shadow": "off",
        "max-statements": "off",
      },
    },
  ],
  rules: {
    ...recommended.rules,
    // tsconfig.base.json owns the Effect diagnostic policy and turns these off
    // (see the reasons there); the preset would report them again as warnings.
    "effecttsgo/any-unknown-in-error-context": "off",
    "effecttsgo/schema-class-missing-brand": "off",
    ...builtinRules,
    ...antiSlopRules,
  },
});

// Default config for the one-level-deep TypeScript workspaces. Object spread
// instead of oxlint `extends`, which drops env/globals/overrides.
export const workspaceConfig = defineConfig({
  ...base,
  jsPlugins: antiSlopJsPlugins(".."),
  ignorePatterns: [...agentIgnores, "*.d.ts", "**/*.d.ts"],
});

export default defineConfig({
  ...base,
  options: {
    typeAware: true,
    typeCheck: true,
  },
});
