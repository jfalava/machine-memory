import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { Effect, Schema } from "effect";
import { Command } from "effect/cli";
import pc from "picocolors";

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
import { storedRemoteCredentialsWarningLines } from "../human-error";
import {
  booleanFlag,
  booleanSpec,
  effectCommand,
  outputConfig,
  outputSpecs,
  positionalArgs,
  stringFlag,
  stringSpec,
} from "../runtime/command";
import type { CommandContext } from "../runtime/context";
import { remoteStatus } from "./remote-status";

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

function ask(label: string, fallback: string | undefined): string {
  const suffix =
    fallback !== undefined
      ? ` ${pc.dim("[")}${pc.dim(fallback)}${pc.dim("]")}`
      : "";
  const answer = globalThis.prompt(`${pc.cyan(label)}${suffix}:`);
  const value = answer?.trim() || fallback;
  if (!value) {
    const flag =
      label === "Worker URL" ? "--url <worker-url>" : "--token <worker-token>";
    throw commandError(`${label} is required.`, {
      hint: `Pass ${flag}, or run from a terminal that can prompt.`,
    });
  }
  return value;
}

async function askMasked(label: string): Promise<string> {
  const stdin = process.stdin;
  const stdout = process.stdout;

  // Piped input is not echoed by a terminal. Keep the existing prompt as a
  // fallback for runtimes that do not expose raw terminal input.
  if (!stdin.isTTY || !stdout.isTTY || stdin.setRawMode === undefined) {
    return ask(label, undefined);
  }

  const wasRaw = stdin.isRaw === true;
  stdin.setRawMode(true);
  stdin.resume();
  stdout.write(`${pc.cyan(label)}: `);

  return readMaskedInput(stdin, stdout, wasRaw, label);
}

type MaskedInputState = {
  value: string;
  inEscapeSequence: boolean;
};

type MaskedCharacterAction = "continue" | "submit" | "cancel";

function handleMaskedCharacter(
  character: string,
  state: MaskedInputState,
  stdout: NodeJS.WriteStream,
): MaskedCharacterAction {
  if (state.inEscapeSequence) {
    // Ignore terminal cursor/navigation sequences pasted or typed into the
    // prompt instead of treating them as part of the token.
    if (/[A-Za-z~]/.test(character)) {
      state.inEscapeSequence = false;
    }
    return "continue";
  }
  if (character === "\u001b") {
    state.inEscapeSequence = true;
    return "continue";
  }
  if (character === "\r" || character === "\n") {
    return "submit";
  }
  if (character === "\u0003" || character === "\u0004") {
    return "cancel";
  }
  if (character === "\u0008" || character === "\u007f") {
    return handleMaskedBackspace(state, stdout);
  }
  if (character.charCodeAt(0) < 32) {
    return "continue";
  }
  state.value += character;
  stdout.write("*");
  return "continue";
}

function handleMaskedBackspace(
  state: MaskedInputState,
  stdout: NodeJS.WriteStream,
): MaskedCharacterAction {
  const characters = Array.from(state.value);
  if (characters.length > 0) {
    characters.pop();
    state.value = characters.join("");
    stdout.write("\b \b");
  }
  return "continue";
}

function decodeMaskedChunk(
  chunk: Uint8Array | string,
  decoder: TextDecoder,
): string {
  return chunk instanceof Uint8Array
    ? decoder.decode(chunk, { stream: true })
    : chunk;
}

function readMaskedInput(
  stdin: NodeJS.ReadStream,
  stdout: NodeJS.WriteStream,
  wasRaw: boolean,
  label: string,
): Promise<string> {
  return new Promise<string>((resolveInput, reject) => {
    const state: MaskedInputState = { value: "", inEscapeSequence: false };
    const decoder = new TextDecoder();

    const onData = (chunk: Uint8Array | string) => {
      const input = decodeMaskedChunk(chunk, decoder);
      for (const character of input) {
        const action = handleMaskedCharacter(character, state, stdout);
        if (action === "submit") {
          restoreMaskedInput(stdin, onData, wasRaw);
          stdout.write("\n");
          resolveInput(state.value.trim());
          return;
        }
        if (action === "cancel") {
          cancelMaskedInput({ stdin, stdout, onData, wasRaw, label, reject });
          return;
        }
      }
    };

    stdin.on("data", onData);
  });
}

function restoreMaskedInput(
  stdin: NodeJS.ReadStream,
  onData: (chunk: Uint8Array | string) => void,
  wasRaw: boolean,
): void {
  stdin.off("data", onData);
  stdin.setRawMode(wasRaw);
  stdin.pause();
}

function cancelMaskedInput(options: {
  stdin: NodeJS.ReadStream;
  stdout: NodeJS.WriteStream;
  onData: (chunk: Uint8Array | string) => void;
  wasRaw: boolean;
  label: string;
  reject: (reason?: Error) => void;
}): void {
  restoreMaskedInput(options.stdin, options.onData, options.wasRaw);
  options.stdout.write("\n");
  options.reject(
    commandError(`${options.label} input was cancelled.`, {
      hint: "Rerun the command, or pass --url and --token to skip the prompt.",
    }),
  );
}

function loadCurrentRemote() {
  return Effect.promise(() => loadCurrentRemoteConfig()).pipe(
    Effect.tap((result) => {
      if (result.warningCause === undefined) {
        return Effect.void;
      }
      return Effect.sync(() => {
        for (const line of storedRemoteCredentialsWarningLines(
          result.warningCause,
        )) {
          console.info(line);
        }
      });
    }),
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
      ask("Worker URL", undefined);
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
      (yield* Effect.promise(() => askMasked("Worker token")));
    if (!token) {
      return yield* commandError("Worker token is required.", {
        hint: "Pass --token <worker-token>.",
      });
    }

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
          hint: "Set MACHINE_MEMORY_DB_URL and MACHINE_MEMORY_DB_TOKEN instead.",
        }),
    });

    yield* Effect.sync(() => printRemoteSaved(url));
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

function printProvisioned(url: string, resolved: DeployConfig): void {
  console.info();
  console.info(pc.green(pc.bold("✓ Remote database provisioned")));
  console.info(`${pc.dim("URL")}       ${pc.cyan(url)}`);
  console.info(`${pc.dim("Stack")}     ${resolved.stackName}`);
  console.info(`${pc.dim("Database")}  ${resolved.databaseName}`);
  console.info(`${pc.dim("Router")}    ${resolved.workers.router}`);
  console.info(`${pc.dim("API")}       ${resolved.workers.api}`);
  console.info(`${pc.dim("MCP")}       ${resolved.workers.mcp}`);
  console.info(
    resolved.docs
      ? `${pc.dim("Docs")}      ${resolved.workers.docs}`
      : `${pc.dim("Docs")}      ${pc.dim("skipped")}`,
  );
  if (resolved.domain) {
    console.info(`${pc.dim("Domain")}    ${resolved.domain}`);
  }
  if (resolved.configPath) {
    console.info(`${pc.dim("Config")}    ${resolved.configPath}`);
  }
  console.info(
    `${pc.dim("Token")}     ${pc.dim("existing Secrets Store reference; CLI credentials unchanged")}`,
  );
  console.info(
    `Configure this CLI separately with machine-memory remote setup --url ${url}.`,
  );
  console.info();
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
          hint: "Set secretsStore.storeId and secretsStore.dbToken in --config. Values remain in Cloudflare Secrets Store.",
        },
      );
    }

    const deployment = yield* Effect.tryPromise({
      try: () => runAlchemyDeploy(resolved),
      catch: (cause) => provisionDeployError(cause),
    });
    const url = yield* Effect.try({
      try: () => normalizeRemoteUrl(deployment.url),
      catch: (cause) =>
        commandError("Alchemy did not return a valid Worker URL.", {
          cause,
          command: "remote provision",
          hint: "Save the Worker with machine-memory remote setup --url <worker-url> --token <worker-token>.",
        }),
    });

    yield* Effect.sync(() => printProvisioned(url, resolved));
  });
}

function printRemoteSaved(url: string) {
  console.info();
  console.info(pc.green(pc.bold("✓ Remote Worker credentials saved")));
  console.info(`${pc.dim("URL")}   ${pc.cyan(url)}`);
  console.info(`${pc.dim("Token")} ${pc.dim("stored in the OS keychain")}`);
  console.info();
  console.info(
    `${pc.dim("Next")}   ${pc.bold("machine-memory list")} will use this Worker.`,
  );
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

async function runAlchemyDeploy(
  deployConfig: DeployConfig,
): Promise<{ url: string }> {
  const directory = remoteStackDirectory();
  const applicationSecrets = new Set([
    "MACHINE_MEMORY_DB_TOKEN",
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
  const output = stripTerminalColors(`${stdout}\n${stderr}`);
  if (output.trim()) {
    console.info(output.trim());
  }
  if (exitCode !== 0) {
    throw new Error(`Alchemy deploy failed with exit code ${exitCode}.`);
  }
  const url =
    output.match(/\burl\s*[:=]\s*["']?(https?:\/\/[^\s"']+)/i)?.[1] ??
    output.match(/https?:\/\/[^\s"']+workers\.dev[^\s"']*/i)?.[0];
  if (!url) {
    throw new Error(
      "Alchemy deploy completed but did not report the Worker URL. Run `machine-memory remote provision` again or configure the Worker URL with `machine-memory remote setup`.",
    );
  }
  return { url };
}

function stripTerminalColors(value: string): string {
  const escape = String.fromCharCode(27);
  return ["0", "1", "2", "22", "31", "32", "33", "36", "39", "90"].reduce(
    (current, code) => current.replaceAll(`${escape}[${code}m`, ""),
    value,
  );
}

const remoteSetupCommand = effectCommand(
  "setup",
  {
    args: positionalArgs(),
    url: stringFlag("url"),
    token: stringFlag("token"),
  },
  [stringSpec("url"), stringSpec("token")],
  undefined,
  remoteSetup,
);

const remoteProvisionCommand = effectCommand(
  "provision",
  {
    args: positionalArgs(),
    config: stringFlag("config"),
    domain: stringFlag("domain"),
    docs: booleanFlag("docs"),
    "no-docs": booleanFlag("no-docs"),
    "stack-name": stringFlag("stack-name"),
    "database-name": stringFlag("database-name"),
    "api-name": stringFlag("api-name"),
    "router-name": stringFlag("router-name"),
    "mcp-name": stringFlag("mcp-name"),
    "docs-name": stringFlag("docs-name"),
    "vector-index-name": stringFlag("vector-index-name"),
    "oauth-kv-name": stringFlag("oauth-kv-name"),
  },
  [
    stringSpec("config"),
    stringSpec("domain"),
    booleanSpec("docs"),
    booleanSpec("no-docs"),
    stringSpec("stack-name"),
    stringSpec("database-name"),
    stringSpec("api-name"),
    stringSpec("router-name"),
    stringSpec("mcp-name"),
    stringSpec("docs-name"),
    stringSpec("vector-index-name"),
    stringSpec("oauth-kv-name"),
  ],
  undefined,
  remoteProvision,
);

const remoteStatusCommand = effectCommand(
  "status",
  { args: positionalArgs(), ...outputConfig() },
  outputSpecs,
  undefined,
  remoteStatus,
);

export const remoteCommand = Command.make("remote", {}, () =>
  Effect.sync(() => {
    console.info(
      `${pc.bold("Usage:")} machine-memory remote <setup|provision|status>`,
    );
    console.info(
      `${pc.dim("Status:")} machine-memory remote status ${pc.dim("(CLI and Worker versions, token, schema level)")}`,
    );
    console.info(
      `${pc.dim("Setup:")} machine-memory remote setup --url <worker-url> --token <worker-token>`,
    );
    console.info(
      `${pc.dim("Provision:")} machine-memory remote provision [--config <file>] [--domain <host>] [--no-docs] [--stack-name <name>] [--api-name <name>] …`,
    );
    console.info(
      `${pc.dim("Config:")} copy iac/machine-memory.deploy.example.json → machine-memory.deploy.json`,
    );
  }),
).pipe(
  Command.withSubcommands([
    remoteSetupCommand,
    remoteProvisionCommand,
    remoteStatusCommand,
  ]),
);
