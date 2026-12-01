import { Effect, FileSystem, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import type { Prompt } from "effect/cli";

import type { CommandFlags } from "../../cli-utils";
import type { DatabaseBackendFlags } from "../../database-config";
import type { DbAccessMode } from "../../db";
import { MemoryDatabase, layer as databaseLayer } from "../../effect/database";
import { isJsonArray, jsonString } from "../../json";
import type { JsonObject } from "../../json";
import type { CommandContext } from "./context";
import { parseOutputMode, prettyOutput } from "./output";

export type FlagSpec = {
  readonly name: string;
  readonly kind: "boolean" | "string";
};

/** Human commands prompt, so a handler may need the terminal the CLI runs with. */
export type CommandHandler = (
  context: CommandContext,
) => Effect.Effect<void, unknown, Prompt.Environment>;

/**
 * A handler imported on first use. Human command handlers live in
 * cli/src/cli/human with the terminal UI, which machine commands never load.
 */
export function lazyHandler(
  load: () => Promise<CommandHandler>,
): CommandHandler {
  return (context) =>
    Effect.promise(load).pipe(Effect.flatMap((handler) => handler(context)));
}

type CommandInput = JsonObject;

export const positionalArgs = () =>
  Argument.String("arg").pipe(Argument.variadic());
export const stringFlag = (name: string) =>
  Flag.String(name).pipe(Flag.optional);
export const booleanFlag = (name: string) =>
  Flag.Boolean(name).pipe(Flag.withDefault(false));
const stringFlagNames = new Set<string>();

export const stringSpec = (name: string): FlagSpec => {
  stringFlagNames.add(`--${name}`);
  return { name, kind: "string" };
};

/**
 * An argument that starts with a dash and contains whitespace is text, such as
 * content about a flag; no flag is spelled that way. The parser would reject
 * it, so a string flag's value is joined to its flag, and any other text moves
 * behind `--`, where everything is positional.
 */
export function protectDashedText(args: ReadonlyArray<string>): string[] {
  const separator = args.indexOf("--");
  const head = separator < 0 ? args : args.slice(0, separator);
  const text = separator < 0 ? [] : args.slice(separator + 1);
  const kept: string[] = [];
  const moved: string[] = [];
  for (const arg of head) {
    const previous = kept.at(-1);
    if (!/^-.*\s/s.test(arg)) {
      kept.push(arg);
    } else if (previous !== undefined && stringFlagNames.has(previous)) {
      kept[kept.length - 1] = `${previous}=${arg}`;
    } else {
      moved.push(arg);
    }
  }
  return moved.length + text.length > 0
    ? [...kept, "--", ...moved, ...text]
    : kept;
}
export const booleanSpec = (name: string): FlagSpec => ({
  name,
  kind: "boolean",
});

export const outputConfig = () => ({
  brief: booleanFlag("brief"),
  "json-min": booleanFlag("json-min"),
  quiet: booleanFlag("quiet"),
});

export const outputSpecs: readonly FlagSpec[] = [
  booleanSpec("brief"),
  booleanSpec("json-min"),
  booleanSpec("quiet"),
];

const databaseBackendConfig = {
  local: booleanFlag("local"),
  remote: booleanFlag("remote"),
};

const databaseBackendSpecs: readonly FlagSpec[] = [
  booleanSpec("local"),
  booleanSpec("remote"),
];

function positionalsFromInput(input: CommandInput): string[] {
  return isJsonArray(input.args)
    ? input.args.flatMap((value) => {
        const parsed = jsonString(value);
        return parsed === undefined ? [] : [parsed];
      })
    : [];
}

function flagsFromInput(
  input: CommandInput,
  specs: readonly FlagSpec[],
): CommandFlags {
  const flags = new Map<string, string | true>();
  for (const spec of specs) {
    const value = input[spec.name];
    if (spec.kind === "boolean") {
      if (value === true) {
        flags.set(`--${spec.name}`, true);
      }
      continue;
    }
    if (Option.isOption(value) && Option.isSome(value)) {
      flags.set(`--${spec.name}`, String(value.value));
    }
  }
  return flags;
}

function commandContext(options: {
  command: string;
  input: CommandInput;
  specs: readonly FlagSpec[];
  database: CommandContext["database"];
  fileSystem: CommandContext["fileSystem"];
  pretty: boolean;
}): CommandContext {
  const flags = flagsFromInput(options.input, options.specs);
  return {
    flags,
    positionals: positionalsFromInput(options.input),
    command: options.command,
    outputMode: parseOutputMode(flags, options.pretty),
    database: options.database,
    fileSystem: options.fileSystem,
  };
}

export function effectCommand<
  const Name extends string,
  const Config extends Command.Command.Config,
>(
  name: Name,
  config: Config,
  specs: readonly FlagSpec[],
  mode: DbAccessMode | undefined,
  handler: CommandHandler,
) {
  const commandConfig = mode ? { ...config, ...databaseBackendConfig } : config;
  const commandSpecs = mode ? [...specs, ...databaseBackendSpecs] : specs;

  return Command.make(name, commandConfig, (input) => {
    // SAFETY: the CLI parsed input against commandSpecs before this handler runs.
    const inputRecord = input as CommandInput;
    const backendFlags: DatabaseBackendFlags = {
      local: inputRecord.local === true,
      remote: inputRecord.remote === true,
    };
    const resources = Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const database = mode ? yield* MemoryDatabase : undefined;
      const pretty = yield* prettyOutput;
      yield* handler(
        commandContext({
          command: name,
          input: inputRecord,
          specs: commandSpecs,
          database,
          fileSystem,
          pretty,
        }),
      );
    });
    // SAFETY: databaseLayer(mode) supplies MemoryDatabase, leaving the prompt
    // environment (FileSystem, Path, Terminal) as the only remaining requirement;
    // the error channel is deliberately unknown.
    // @effect-diagnostics-next-line unsafeEffectTypeAssertion:off
    return (
      mode
        ? resources.pipe(Effect.provide(databaseLayer(mode, backendFlags)))
        : resources
    ) as Effect.Effect<void, unknown, Prompt.Environment>;
  });
}
