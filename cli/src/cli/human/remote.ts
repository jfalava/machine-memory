import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { withActivity } from "@jfalava/ui-effect-cli/progress";
import {
  PromptUnavailableError,
  secret,
  text,
} from "@jfalava/ui-effect-cli/prompt";
import { Style } from "@jfalava/ui-effect-cli/style";
import { Effect, Redacted, Schema } from "effect";

import {
  deployConfigToEnv,
  loadDeployConfig,
} from "../../../../iac/src/deploy-config";
import type { DeployConfig } from "../../../../iac/src/deploy-config";
import { getFlagValue } from "../../cli-utils";
import type { CommandFlags } from "../../cli-utils";
import {
  loadCurrentRemoteConfig,
  normalizeRemoteUrl,
  saveRemoteCredentials,
} from "../../database-config";
import {
  CommandError,
  commandError as makeCommandError,
} from "../../effect/errors";
import type { CommandContext } from "../runtime/context";
import { storedRemoteCredentialsWarningLines } from "./errors";
import { writeLines } from "./ui";

function commandError(
  message: string,
  options?: {
    cause?: unknown;
    command?: string;
    hint?: string;
  },
): CommandError {
  return makeCommandError(
    options?.command ?? "remote setup",
    message,
    options?.cause,
    options?.hint,
  );
}

/**
 * Asks for a value the flags left out. Prompts need a terminal: without one
 * they fail before drawing, with the flag to pass instead.
 */
function askFor<E, R>(
  label: string,
  flag: string,
  prompt: Effect.Effect<string, E, R>,
) {
  return Effect.gen(function* () {
    const answer = yield* prompt.pipe(
      Effect.mapError((error) =>
        error instanceof PromptUnavailableError
          ? commandError(`${label} is required.`, {
              hint: `Pass ${flag}, or run from a terminal that can prompt.`,
            })
          : // A prompt quit, such as Ctrl-C or Escape.
            commandError(`${label} input was cancelled.`, {
              hint: "Rerun the command, or pass --url and --token to skip the prompt.",
            }),
      ),
    );
    if (!answer.trim()) {
      return yield* commandError(`${label} is required.`, {
        hint: `Pass ${flag}.`,
      });
    }
    return answer.trim();
  });
}

function loadCurrentRemote() {
  return Effect.promise(() => loadCurrentRemoteConfig()).pipe(
    Effect.tap((result) =>
      result.warningCause === undefined
        ? Effect.void
        : Effect.flatMap(Style, (ui) =>
            writeLines(
              storedRemoteCredentialsWarningLines(result.warningCause, ui),
            ),
          ),
    ),
    Effect.map((result) => result.config),
  );
}

export function remoteSetup(context: CommandContext) {
  return Effect.gen(function* () {
    const current = yield* loadCurrentRemote();
    const currentRemote = current.kind === "remote" ? current : undefined;
    const urlInput =
      getFlagValue(context.flags, "--url") ??
      currentRemote?.url ??
      (yield* askFor("Worker URL", "--url <worker-url>", text("Worker URL")));
    const url = yield* Effect.try({
      try: () => normalizeRemoteUrl(urlInput),
      catch: (cause) =>
        commandError(
          cause instanceof Error ? cause.message : "Invalid Worker URL.",
          {
            cause,
            hint: "Pass a full http:// or https:// Worker URL.",
          },
        ),
    });

    const token =
      getFlagValue(context.flags, "--token") ??
      (currentRemote?.token || undefined) ??
      (yield* askFor(
        "Worker token",
        "--token <worker-token>",
        secret("Worker token").pipe(Effect.map(Redacted.value)),
      ));

    yield* Effect.tryPromise({
      try: () =>
        saveRemoteCredentials({
          url,
          token,
          stackName: currentRemote?.stackName,
          databaseName: currentRemote?.databaseName,
          apiName: currentRemote?.apiName,
        }),
      catch: (cause) =>
        commandError("Could not store credentials in the OS keychain.", {
          cause,
          hint: "Set MACHINE_MEMORY_DB_URL and MACHINE_MEMORY_API_TOKEN instead.",
        }),
    });

    const ui = yield* Style;
    yield* writeLines([
      "",
      ui.success(ui.heading("Remote Worker credentials saved")),
      `${ui.muted("URL")}   ${ui.key(url)}`,
      `${ui.muted("Token")} ${ui.muted("stored in the OS keychain")}`,
      "",
      `${ui.muted("Next")}   ${ui.heading("machine-memory list")} will use this Worker.`,
    ]);
  });
}

function docsFlagOverride(flags: CommandFlags): boolean | undefined {
  const noDocs = flags.has("--no-docs");
  const forceDocs = flags.has("--docs");
  if (noDocs && forceDocs) {
    throw commandError("Pass only one of --docs or --no-docs.", {
      command: "remote provision",
      hint: "machine-memory remote provision [--docs|--no-docs]",
    });
  }
  if (noDocs) {
    return false;
  }
  if (forceDocs) {
    return true;
  }
  return undefined;
}

// Field-wise flag/env/credential merge for provision naming.
// oxlint-disable-next-line complexity -- precedence matrix per field
function resolveProvisionConfig(
  flags: CommandFlags,
  currentRemote:
    | { stackName?: string; databaseName?: string; apiName?: string }
    | undefined,
): DeployConfig {
  const domainFlag = getFlagValue(flags, "--domain");
  const loaded = loadDeployConfig({
    configPath: getFlagValue(flags, "--config"),
    overrides: {
      domain: domainFlag,
      docs: docsFlagOverride(flags),
      stackName: getFlagValue(flags, "--stack-name"),
      databaseName: getFlagValue(flags, "--database-name"),
      vectorIndexName: getFlagValue(flags, "--vector-index-name"),
      oauthKvName: getFlagValue(flags, "--oauth-kv-name"),
      workers: {
        router: getFlagValue(flags, "--router-name"),
        api: getFlagValue(flags, "--api-name"),
        mcp: getFlagValue(flags, "--mcp-name"),
        docs: getFlagValue(flags, "--docs-name"),
      },
    },
  });
  const stackName =
    getFlagValue(flags, "--stack-name") ??
    process.env["MACHINE_MEMORY_STACK_NAME"]?.trim() ??
    currentRemote?.stackName ??
    loaded.stackName;
  const databaseName =
    getFlagValue(flags, "--database-name") ??
    process.env["MACHINE_MEMORY_DB_NAME"]?.trim() ??
    currentRemote?.databaseName ??
    loaded.databaseName;
  const apiName =
    getFlagValue(flags, "--api-name") ??
    process.env["MACHINE_MEMORY_API_NAME"]?.trim() ??
    currentRemote?.apiName ??
    loaded.workers.api;
  return {
    ...loaded,
    stackName,
    databaseName,
    workers: { ...loaded.workers, api: apiName },
  };
}

function printProvisioned(url: string, resolved: DeployConfig) {
  return Effect.flatMap(Style, (ui) => {
    const row = (label: string, value: string) =>
      `${ui.muted(label.padEnd(9))} ${value}`;
    return writeLines([
      "",
      ui.success(ui.heading("Remote database provisioned")),
      row("URL", ui.key(url)),
      row("Stack", resolved.stackName),
      row("Database", resolved.databaseName),
      row("Router", resolved.workers.router),
      row("API", resolved.workers.api),
      row("MCP", resolved.workers.mcp),
      row("Docs", resolved.docs ? resolved.workers.docs : ui.muted("skipped")),
      ...(resolved.domain ? [row("Domain", resolved.domain)] : []),
      ...(resolved.configPath ? [row("Config", resolved.configPath)] : []),
      row(
        "Token",
        ui.muted("existing Secrets Store reference; CLI credentials unchanged"),
      ),
      `Configure this CLI separately with machine-memory remote setup --url ${url}.`,
      "",
    ]);
  });
}

function provisionDeployError(cause: unknown): CommandError {
  const message =
    cause instanceof Error
      ? cause.message
      : "Could not deploy the remote database.";
  let hint =
    "Check Cloudflare authentication and the Alchemy stack (MACHINE_MEMORY_REMOTE_DB_DIR).";
  if (message.includes("did not report the Worker URL")) {
    hint =
      "Rerun machine-memory remote provision, or save the Worker with machine-memory remote setup --url <worker-url> --token <worker-token>.";
  } else if (message.includes("Alchemy remote stack is unavailable")) {
    hint = "Set MACHINE_MEMORY_REMOTE_DB_DIR to the iac/ stack directory.";
  }
  return commandError(message, {
    cause,
    command: "remote provision",
    hint,
  });
}

export function remoteProvision(context: CommandContext) {
  return Effect.gen(function* () {
    const current = yield* loadCurrentRemote();
    const currentRemote = current.kind === "remote" ? current : undefined;
    const resolved = yield* Effect.try({
      try: () => resolveProvisionConfig(context.flags, currentRemote),
      catch: (cause) =>
        Schema.is(CommandError)(cause)
          ? cause
          : commandError(
              cause instanceof Error
                ? cause.message
                : "Invalid provision flags.",
              {
                cause,
                command: "remote provision",
                hint: "Check --config and the provision flag names.",
              },
            ),
    });
    if (resolved.secretsStore === undefined) {
      return yield* commandError(
        "Secrets Store references are required for deployment.",
        {
          command: "remote provision",
          hint: "Set secretsStore.storeId and secretsStore.apiToken in --config. Values remain in Cloudflare Secrets Store.",
        },
      );
    }

    const deployment = yield* withActivity(
      `Deploying stack ${resolved.stackName} with Alchemy`,
      Effect.tryPromise({
        try: () => runAlchemyDeploy(resolved),
        catch: (cause) => provisionDeployError(cause),
      }),
    );
    if (deployment.output) {
      yield* writeLines([deployment.output]);
    }
    if (deployment.failure !== undefined) {
      return yield* provisionDeployError(deployment.failure);
    }
    const url = yield* Effect.try({
      try: () => normalizeRemoteUrl(deployment.url),
      catch: (cause) =>
        commandError("Alchemy did not return a valid Worker URL.", {
          cause,
          command: "remote provision",
          hint: "Save the Worker with machine-memory remote setup --url <worker-url> --token <worker-token>.",
        }),
    });

    yield* printProvisioned(url, resolved);
  });
}

function remoteStackDirectory(): string {
  const candidates = [
    process.env["MACHINE_MEMORY_REMOTE_DB_DIR"],
    resolve(process.cwd(), "iac"),
    resolve(import.meta.dir, "../../../../iac"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  const directory = candidates.find((candidate) =>
    existsSync(resolve(candidate, "alchemy.run.ts")),
  );
  if (!directory) {
    throw new Error(
      "The Alchemy remote stack is unavailable. Set MACHINE_MEMORY_REMOTE_DB_DIR to the iac/ stack directory.",
    );
  }
  return directory;
}

/**
 * Runs the deploy with its output buffered, so the live activity line owns the
 * terminal meanwhile. The output is shown afterwards, also when the deploy fails.
 */
async function runAlchemyDeploy(
  deployConfig: DeployConfig,
): Promise<{ url: string; output: string; failure: Error | undefined }> {
  const directory = remoteStackDirectory();
  const applicationSecrets = new Set([
    "MACHINE_MEMORY_API_TOKEN",
    "MACHINE_MEMORY_GITHUB_CLIENT_ID",
    "MACHINE_MEMORY_GITHUB_CLIENT_SECRET",
    "MACHINE_MEMORY_GITHUB_ALLOWED_USER_ID",
    "MACHINE_MEMORY_COOKIE_ENCRYPTION_KEY",
  ]);
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !applicationSecrets.has(entry[0]),
    ),
  );
  const child = Bun.spawn(["bun", "run", "alchemy", "deploy", "--yes"], {
    cwd: directory,
    env: {
      ...environment,
      ...deployConfigToEnv(deployConfig),
    },
    stdin: "inherit",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const output = stripTerminalColors(`${stdout}\n${stderr}`).trim();
  if (exitCode !== 0) {
    return {
      url: "",
      output,
      failure: new Error(`Alchemy deploy failed with exit code ${exitCode}.`),
    };
  }
  const url =
    output.match(/\burl\s*[:=]\s*["']?(https?:\/\/[^\s"']+)/i)?.[1] ??
    output.match(/https?:\/\/[^\s"']+workers\.dev[^\s"']*/i)?.[0];
  if (!url) {
    return {
      url: "",
      output,
      failure: new Error(
        "Alchemy deploy completed but did not report the Worker URL. Run `machine-memory remote provision` again or configure the Worker URL with `machine-memory remote setup`.",
      ),
    };
  }
  return { url, output, failure: undefined };
}

function stripTerminalColors(value: string): string {
  const escape = String.fromCharCode(27);
  return ["0", "1", "2", "22", "31", "32", "33", "36", "39", "90"].reduce(
    (current, code) => current.replaceAll(`${escape}[${code}m`, ""),
    value,
  );
}
