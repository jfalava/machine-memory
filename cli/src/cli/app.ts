import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { BunServices } from "@effect/platform-bun";
import { Cause, Effect, Predicate, Schema } from "effect";
import { CliError, CliOutput, Command } from "effect/cli";
import * as Layer from "effect/Layer";

import {
  asciiOutput,
  printJson,
  setAsciiOutput,
  warnOnStderr,
} from "../cli-utils";
import { VERSION } from "../constants";
import { MemoryDatabaseError } from "../effect/database";
import { CommandError } from "../effect/errors";
import {
  parseRepositoryList,
  repositoryListError,
  setRepositoryTarget,
} from "../repository";
import { UpgradeError } from "../upgrade";
import { staleMemoryBlockWarning } from "./commands/agents-md-content";
import { builtinCommands, featureCommands } from "./commands/definitions";
import { commandHelpPayload, helpPayload } from "./help";
import { loadHuman } from "./human-loader";
import type { HumanSession } from "./human/session";
import { protectDashedText } from "./runtime/command";
import {
  printCommandOutput,
  prettyOutput,
  outputModeForPretty,
} from "./runtime/output";

const rootCommand = Command.make("machine-memory", {}, () =>
  Effect.gen(function* () {
    const pretty = yield* prettyOutput;
    yield* Effect.sync(() =>
      printCommandOutput(
        { command: "help", outputMode: outputModeForPretty(pretty) },
        helpPayload(),
      ),
    );
    return yield* new CommandError({
      message: "A command is required. Run 'machine-memory help' for usage.",
      command: "machine-memory",
      cause: undefined,
    });
  }),
).pipe(
  Command.withSubcommands([...builtinCommands(), ...featureCommands]),
  Command.withGlobalFlags([prettyOutput]),
);

const knownCommands = new Set([
  "help",
  "version",
  "upgrade",
  ...featureCommands.map((command) => command.name),
]);

const HUMAN_COMMANDS = new Set([
  "upgrade",
  "init",
  "remote setup",
  "remote provision",
  "local export",
]);

function jsonFormatter(formatHelpDoc: () => string): CliOutput.Formatter {
  return {
    formatHelpDoc,
    formatVersion: (_name, version) => JSON.stringify({ version }),
    formatCliError: (error) => JSON.stringify({ error: error.message }),
    formatError: (error) => JSON.stringify({ error: error.message }),
    formatErrors: (errors) =>
      JSON.stringify({
        error: errors.map((error) => error.message).join("\n"),
      }),
  };
}

type RepositoryFlags = {
  readonly args: string[];
  readonly repo?: string;
  readonly allowNew: boolean;
  readonly ascii: boolean;
};

/**
 * --repo, --allow-new-repo and --ascii apply to every command, so they are
 * read before command parsing, like a global flag, and removed from argv.
 */
function extractRepositoryFlags(args: ReadonlyArray<string>): RepositoryFlags {
  const rest: string[] = [];
  let repo = process.env["MACHINE_MEMORY_REPO"]?.trim() || undefined;
  let allowNew = false;
  let ascii = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--allow-new-repo") {
      allowNew = true;
    } else if (arg === "--ascii") {
      ascii = true;
    } else if (arg === "--repo") {
      repo = args[index + 1];
      if (repo === undefined || repo.startsWith("--")) {
        throw new Error(
          "--repo requires a repository slug such as owner/name.",
        );
      }
      index += 1;
    } else if (arg.startsWith("--repo=")) {
      repo = arg.slice("--repo=".length);
    } else {
      rest.push(arg);
    }
  }
  return { args: rest, repo, allowNew, ascii };
}

function applyRepositoryFlags(rawArgs: ReadonlyArray<string>): string[] {
  const flags = extractRepositoryFlags(rawArgs);
  setAsciiOutput(flags.ascii);
  const slugs = flags.repo === undefined ? [] : parseRepositoryList(flags.repo);
  setRepositoryTarget({
    slug: slugs[0],
    others: slugs.slice(1),
    allowNew: flags.allowNew,
  });
  return flags.args;
}

/** Commands that write, explain or do not read the block. */
const BLOCK_CHECK_EXEMPT = new Set(["init", "help", "version", "upgrade"]);

/**
 * Agents follow the AGENTS.md block in their checkout, so a block written by
 * an older CLI keeps steering them wrong. Every other command says so once.
 */
function warnIfMemoryBlockIsStale(command: string | undefined): void {
  if (command === undefined || BLOCK_CHECK_EXEMPT.has(command)) {
    return;
  }
  const path = resolve(process.cwd(), "AGENTS.md");
  if (!existsSync(path)) {
    return;
  }
  const warning = staleMemoryBlockWarning(readFileSync(path, "utf8"));
  if (warning !== undefined) {
    warnOnStderr(warning);
  }
}

/** Effect's Flag.Boolean reads these as true. */
const PRETTY_TRUE_VALUES = new Set(["true", "1", "y", "yes", "on"]);

function isPrettyFlag(arg: string): boolean {
  return (
    arg === "--pretty" ||
    (arg.startsWith("--pretty=") &&
      PRETTY_TRUE_VALUES.has(arg.slice("--pretty=".length).toLowerCase()))
  );
}

function prettyRequested(args: ReadonlyArray<string>): boolean {
  return args.some(isPrettyFlag);
}

function removePrettyFlag(args: ReadonlyArray<string>): string[] {
  return args.filter(
    (arg) => arg !== "--pretty" && !arg.startsWith("--pretty="),
  );
}

/**
 * Human commands run under remote, local, init and upgrade. Checked on argv
 * rather than the parsed command path, so a human handler always runs with the
 * terminal UI loaded; `remote status` is a machine command and stays out.
 */
function mayRunHumanCommand(args: ReadonlyArray<string>): boolean {
  const first = removePrettyFlag(args).find((arg) => !arg.startsWith("-"));
  return (
    first === "init" ||
    first === "upgrade" ||
    first === "local" ||
    (first === "remote" && !args.includes("status"))
  );
}

/**
 * The terminal UI is imported only for --pretty and human commands, so the
 * JSON output agents read never loads or evaluates it.
 */
function loadHumanSession(
  needed: boolean,
): Effect.Effect<HumanSession | undefined> {
  if (!needed) {
    return Effect.undefined;
  }
  return Effect.promise(loadHuman.session).pipe(
    Effect.flatMap((loaded) => loaded.loadHumanSession(asciiOutput())),
    Effect.orDie,
  );
}

function isReindexSummaryFailure(
  command: string | undefined,
  error: Error,
): boolean {
  return (
    command === "reindex" &&
    Schema.is(MemoryDatabaseError)(error) &&
    error.operation === "vectorize/reindex"
  );
}

function renderMachineError(error: Error): void {
  if (Schema.is(MemoryDatabaseError)(error)) {
    printJson({
      error: error.message,
      operation: error.operation,
    });
    return;
  }
  printJson({
    error: error instanceof Error ? error.message : "Unexpected CLI failure.",
  });
}

/** The human command a failure belongs to, if any. */
function humanFailureCommand(
  error: Error,
  command: string | undefined,
): string | undefined {
  if (error instanceof UpgradeError) {
    return "upgrade";
  }
  if (command && HUMAN_COMMANDS.has(command)) {
    return command;
  }
  if (Schema.is(CommandError)(error) && HUMAN_COMMANDS.has(error.command)) {
    return error.command;
  }
  return undefined;
}

function unknownCommand(args: ReadonlyArray<string>): string | undefined {
  const command = removePrettyFlag(args)[0];
  return command && !command.startsWith("-") && !knownCommands.has(command)
    ? command
    : undefined;
}

function commandPath(args: ReadonlyArray<string>): string | undefined {
  const normalized = removePrettyFlag(args);
  const first = normalized[0];
  const firstTwo = normalized.slice(0, 2).join(" ");
  return HUMAN_COMMANDS.has(firstTwo)
    ? firstTwo
    : first && knownCommands.has(first)
      ? first
      : undefined;
}

function renderError(
  error: Error,
  command: string | undefined,
  pretty: boolean,
  session: HumanSession | undefined,
): void {
  if (CliError.isCliError(error) && Predicate.isTagged(error, "ShowHelp")) {
    return;
  }
  if (isReindexSummaryFailure(command, error)) {
    return;
  }
  const humanCommand = humanFailureCommand(error, command);
  if (session && humanCommand) {
    session.renderHumanFailure(humanCommand, error);
    return;
  }
  if (session && pretty) {
    session.renderPrettyFailure(
      command,
      error instanceof Error ? error.message : "Unexpected CLI failure.",
    );
    return;
  }
  renderMachineError(error);
}

function formatterFor(
  command: string | undefined,
  pretty: boolean,
  session: HumanSession | undefined,
): CliOutput.Formatter {
  if (session && command && HUMAN_COMMANDS.has(command)) {
    return session.humanFormatter(command);
  }
  if (session && pretty) {
    return session.prettyFormatter(command);
  }
  // `<command> --help` describes that command only, not the whole catalog.
  return jsonFormatter(() => JSON.stringify(commandHelpPayload(command)));
}

export function runCli(rawArgs: ReadonlyArray<string>) {
  let args: string[];
  try {
    args = protectDashedText(applyRepositoryFlags(rawArgs));
  } catch (error) {
    return Effect.sync(() => {
      printJson({
        error: error instanceof Error ? error.message : "Invalid --repo.",
      });
      process.exitCode = 1;
    });
  }
  const pretty = prettyRequested(args);
  return loadHumanSession(pretty || mayRunHumanCommand(args)).pipe(
    Effect.flatMap((session) => runParsed(args, pretty, session)),
  );
}

function runParsed(
  args: string[],
  pretty: boolean,
  session: HumanSession | undefined,
) {
  const command = unknownCommand(args);
  const commandPathName = commandPath(args);
  const refusal = command
    ? `Unknown command: ${command}. Run 'machine-memory help' for usage.`
    : repositoryListError(commandPathName);

  if (refusal !== undefined) {
    return Effect.sync(() => {
      if (pretty && session) {
        session.renderPrettyFailure("machine-memory", refusal);
      } else {
        printJson({ error: refusal });
      }
      process.exitCode = 1;
    });
  }
  warnIfMemoryBlockIsStale(commandPathName);
  const program = Command.runWith(rootCommand, { version: VERSION })(args).pipe(
    Effect.provide(
      Layer.mergeAll(
        CliOutput.layer(formatterFor(commandPathName, pretty, session)),
        BunServices.layer,
      ),
    ),
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        // usageError throws inside Effect callbacks; those failures are defects,
        // not typed errors. Render both before runMain's reporting is disabled.
        const error = Cause.squash(cause);
        const failure =
          error instanceof Error ? error : new Error("Unexpected CLI failure.");
        renderError(failure, commandPathName, pretty, session);
        if (
          !(
            CliError.isCliError(error) &&
            Predicate.isTagged(error, "ShowHelp") &&
            error.errors.length === 0
          )
        ) {
          process.exitCode = 1;
        }
      }),
    ),
  );
  if (session === undefined) {
    return program;
  }
  const humanCommand =
    commandPathName !== undefined && HUMAN_COMMANDS.has(commandPathName)
      ? commandPathName
      : undefined;
  return session.run(program, humanCommand);
}
