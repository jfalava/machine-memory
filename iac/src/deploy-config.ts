import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { jsonObject, jsonString } from "@machine-memory/contract";
import type { JsonObject, JsonValue } from "@machine-memory/contract";
import { Schema } from "effect";

// Only the members this module reads. Intersecting with `typeof globalThis`
// resolves to `any` under type-aware lint, which hid unsafe access.
type RuntimeGlobals = {
  readonly process?: {
    readonly env?: Record<string, string | undefined>;
    readonly cwd?: () => string;
  };
};

// SAFETY: Worker and Bun globals both satisfy this optional-only view.
const hostProcess = (globalThis as RuntimeGlobals).process;

function envMap(): Record<string, string | undefined> {
  return hostProcess?.env ?? {};
}

function cwd(): string {
  return hostProcess?.cwd?.() ?? ".";
}

export type DeployWorkers = {
  readonly router: string;
  readonly api: string;
  readonly mcp: string;
  readonly docs: string;
};

const SecretName = Schema.NonEmptyString;
const SecretsStoreConfigSchema = Schema.Struct({
  storeId: Schema.NonEmptyString,
  apiToken: SecretName,
  oauth: Schema.optionalKey(
    Schema.Struct({
      githubClientId: SecretName,
      githubClientSecret: SecretName,
      githubAllowedUserId: SecretName,
      cookieEncryptionKey: SecretName,
    }),
  ),
});

export type SecretsStoreConfig = typeof SecretsStoreConfigSchema.Type;

export type DeployConfig = {
  readonly stackName: string;
  readonly databaseName: string;
  readonly vectorIndexName: string;
  readonly oauthKvName: string;
  readonly workers: DeployWorkers;
  readonly domain: string | undefined;
  readonly docs: boolean;
  readonly configPath: string | undefined;
  readonly secretsStore: SecretsStoreConfig | undefined;
};

export type DeployConfigEnv = {
  readonly MACHINE_MEMORY_STACK_NAME: string;
  readonly MACHINE_MEMORY_DB_NAME: string;
  readonly MACHINE_MEMORY_VECTOR_INDEX_NAME: string;
  readonly MACHINE_MEMORY_OAUTH_KV_NAME: string;
  readonly MACHINE_MEMORY_ROUTER_NAME: string;
  readonly MACHINE_MEMORY_API_NAME: string;
  readonly MACHINE_MEMORY_MCP_NAME: string;
  readonly MACHINE_MEMORY_DOCS_NAME: string;
  readonly MACHINE_MEMORY_DEPLOY_DOCS: string;
  readonly MACHINE_MEMORY_DOMAIN: string;
  readonly MACHINE_MEMORY_DEPLOY_CONFIG: string;
};

export const DEFAULT_DEPLOY_CONFIG: Omit<DeployConfig, "configPath"> = {
  stackName: "machine-memory-remote-db",
  databaseName: "machine-memory-db",
  vectorIndexName: "machine-memory-v2",
  oauthKvName: "machine-memory-oauth-kv",
  workers: {
    router: "machine-memory-router",
    api: "machine-memory-api",
    mcp: "machine-memory-mcp",
    docs: "machine-memory-docs",
  },
  domain: undefined,
  docs: true,
  secretsStore: undefined,
};

type DeployOverrides = Partial<{
  domain: string | undefined;
  docs: boolean;
  stackName: string;
  databaseName: string;
  vectorIndexName: string;
  oauthKvName: string;
  workers: Partial<DeployWorkers>;
}>;

/** Values read from a deploy config file; unset fields fall through to env and defaults. */
type DeployFile = DeployOverrides & {
  readonly secretsStore?: SecretsStoreConfig;
};

function optionalNonEmpty(
  candidate: JsonObject,
  field: string,
): string | undefined {
  if (!(field in candidate)) {
    return undefined;
  }
  const parsed = jsonString(candidate[field]);
  if (parsed === undefined) {
    throw new Error(`${field} must be a string.`);
  }
  const trimmed = parsed.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function optionalBoolean(
  candidate: JsonObject,
  field: string,
): boolean | undefined {
  if (!(field in candidate)) {
    return undefined;
  }
  try {
    return Schema.decodeUnknownSync(Schema.Boolean)(candidate[field]);
  } catch {
    throw new Error(`${field} must be a boolean.`);
  }
}

function parseDeployFile(raw: string, path: string): DeployFile {
  let root: JsonValue;
  try {
    root = Schema.decodeUnknownSync(Schema.Json)(JSON.parse(raw));
  } catch (error) {
    throw new Error(
      `Could not parse deploy config at ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const file = jsonObject(root);
  if (file === undefined) {
    throw new Error(`Deploy config at ${path} must be a JSON object.`);
  }
  const workersObject = jsonObject(file.workers) ?? {};
  return {
    domain: optionalNonEmpty(file, "domain"),
    docs: optionalBoolean(file, "docs"),
    stackName: optionalNonEmpty(file, "stackName"),
    databaseName: optionalNonEmpty(file, "database"),
    vectorIndexName: optionalNonEmpty(file, "vectorIndex"),
    oauthKvName: optionalNonEmpty(file, "oauthKv"),
    secretsStore:
      file.secretsStore === undefined
        ? undefined
        : Schema.decodeUnknownSync(SecretsStoreConfigSchema)(file.secretsStore),
    workers: {
      router: optionalNonEmpty(workersObject, "router"),
      api: optionalNonEmpty(workersObject, "api"),
      mcp: optionalNonEmpty(workersObject, "mcp"),
      docs: optionalNonEmpty(workersObject, "docs"),
    },
  };
}

function envTruthy(value: string | undefined): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  throw new Error(
    `MACHINE_MEMORY_DEPLOY_DOCS must be a boolean-like value, got '${value}'.`,
  );
}

function resolveConfigPath(path: string): string {
  return isAbsolute(path) ? path : resolve(cwd(), path);
}

function discoverConfigPath(explicit: string | undefined): string | undefined {
  if (explicit) {
    const path = resolveConfigPath(explicit);
    if (!existsSync(path)) {
      throw new Error(`Deploy config not found at ${path}.`);
    }
    return path;
  }
  const envPath = envMap()["MACHINE_MEMORY_DEPLOY_CONFIG"]?.trim();
  if (envPath) {
    const path = resolveConfigPath(envPath);
    if (!existsSync(path)) {
      console.warn(
        `MACHINE_MEMORY_DEPLOY_CONFIG points to ${path}, which does not exist; using env and defaults.`,
      );
      return undefined;
    }
    return path;
  }
  const cwdFile = join(cwd(), "machine-memory.deploy.json");
  if (existsSync(cwdFile)) {
    return cwdFile;
  }
  return undefined;
}

function pickString(
  override: string | undefined,
  envKey: string,
  fromFile: string | undefined,
  fallback: string,
): string {
  return override ?? envMap()[envKey]?.trim() ?? fromFile ?? fallback;
}

function resolveDomain(
  overrides: DeployOverrides | undefined,
  fromFile: DeployFile | undefined,
): string | undefined {
  if (overrides?.domain !== undefined) {
    return overrides.domain.trim() || undefined;
  }
  return (
    envMap()["MACHINE_MEMORY_DOMAIN"]?.trim() ||
    fromFile?.domain ||
    DEFAULT_DEPLOY_CONFIG.domain
  );
}

function resolveDocs(
  overrides: DeployOverrides | undefined,
  fromFile: DeployFile | undefined,
): boolean {
  return (
    overrides?.docs ??
    envTruthy(envMap()["MACHINE_MEMORY_DEPLOY_DOCS"]) ??
    fromFile?.docs ??
    DEFAULT_DEPLOY_CONFIG.docs
  );
}

function resolveWorkers(
  overrides: DeployOverrides | undefined,
  fromFile: DeployFile | undefined,
): DeployWorkers {
  const fileWorkers = fromFile?.workers;
  const overrideWorkers = overrides?.workers;
  return {
    router: pickString(
      overrideWorkers?.router,
      "MACHINE_MEMORY_ROUTER_NAME",
      fileWorkers?.router,
      DEFAULT_DEPLOY_CONFIG.workers.router,
    ),
    api: pickString(
      overrideWorkers?.api,
      "MACHINE_MEMORY_API_NAME",
      fileWorkers?.api,
      DEFAULT_DEPLOY_CONFIG.workers.api,
    ),
    mcp: pickString(
      overrideWorkers?.mcp,
      "MACHINE_MEMORY_MCP_NAME",
      fileWorkers?.mcp,
      DEFAULT_DEPLOY_CONFIG.workers.mcp,
    ),
    docs: pickString(
      overrideWorkers?.docs,
      "MACHINE_MEMORY_DOCS_NAME",
      fileWorkers?.docs,
      DEFAULT_DEPLOY_CONFIG.workers.docs,
    ),
  };
}

/**
 * Resolve deploy naming, domain, and docs toggle.
 * Precedence: overrides → env → config file → defaults. A missing explicit
 * `configPath` throws; a missing `MACHINE_MEMORY_DEPLOY_CONFIG` file warns and
 * falls back to env and defaults.
 */
// Config merge is intentionally branchy (override/env/file/default per field).
// oxlint-disable-next-line complexity -- field-wise precedence matrix
export function loadDeployConfig(options?: {
  readonly configPath?: string;
  readonly overrides?: DeployOverrides;
}): DeployConfig {
  const configPath = discoverConfigPath(options?.configPath);
  const fromFile =
    configPath === undefined
      ? undefined
      : parseDeployFile(readFileSync(configPath, "utf8"), configPath);
  const overrides = options?.overrides;

  return {
    stackName: pickString(
      overrides?.stackName,
      "MACHINE_MEMORY_STACK_NAME",
      fromFile?.stackName,
      DEFAULT_DEPLOY_CONFIG.stackName,
    ),
    databaseName: pickString(
      overrides?.databaseName,
      "MACHINE_MEMORY_DB_NAME",
      fromFile?.databaseName,
      DEFAULT_DEPLOY_CONFIG.databaseName,
    ),
    vectorIndexName: pickString(
      overrides?.vectorIndexName,
      "MACHINE_MEMORY_VECTOR_INDEX_NAME",
      fromFile?.vectorIndexName,
      DEFAULT_DEPLOY_CONFIG.vectorIndexName,
    ),
    oauthKvName: pickString(
      overrides?.oauthKvName,
      "MACHINE_MEMORY_OAUTH_KV_NAME",
      fromFile?.oauthKvName,
      DEFAULT_DEPLOY_CONFIG.oauthKvName,
    ),
    workers: resolveWorkers(overrides, fromFile),
    domain: resolveDomain(overrides, fromFile),
    docs: resolveDocs(overrides, fromFile),
    configPath,
    secretsStore: fromFile?.secretsStore,
  };
}

export function deployConfigToEnv(config: DeployConfig): DeployConfigEnv {
  return {
    MACHINE_MEMORY_STACK_NAME: config.stackName,
    MACHINE_MEMORY_DB_NAME: config.databaseName,
    MACHINE_MEMORY_VECTOR_INDEX_NAME: config.vectorIndexName,
    MACHINE_MEMORY_OAUTH_KV_NAME: config.oauthKvName,
    MACHINE_MEMORY_ROUTER_NAME: config.workers.router,
    MACHINE_MEMORY_API_NAME: config.workers.api,
    MACHINE_MEMORY_MCP_NAME: config.workers.mcp,
    MACHINE_MEMORY_DOCS_NAME: config.workers.docs,
    MACHINE_MEMORY_DEPLOY_DOCS: config.docs ? "1" : "0",
    MACHINE_MEMORY_DOMAIN: config.domain ?? "",
    MACHINE_MEMORY_DEPLOY_CONFIG: config.configPath ?? "",
  };
}
