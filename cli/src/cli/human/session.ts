import { Output, TerminalOutput } from "@jfalava/ui-effect-cli/output";
import {
  ProgramStatus,
  withProgramStatus,
} from "@jfalava/ui-effect-cli/status";
import { Style } from "@jfalava/ui-effect-cli/style";
import type { Ui } from "@jfalava/ui-effect-cli/style";
import { Effect } from "effect";
import type { CliOutput } from "effect/cli";

import { CommandError } from "../../effect/errors";
import { commandHelpPayload } from "../help";
import { commandErrorForRender } from "../human-error";
import { setPrettyRenderer } from "../runtime/output";
import { failureLines, humanCommandFailureOutput } from "./errors";
import { renderPretty } from "./pretty";
import { humanUi } from "./ui";

function humanCommandHelp(command: string): string {
  switch (command) {
    case "upgrade":
      return "Usage: machine-memory upgrade";
    case "init":
      return "Usage: machine-memory init (--local|--remote|--mcp)";
    case "remote setup":
      return "Usage: machine-memory remote setup [--url <worker-url>] [--token <worker-token>]";
    case "remote provision":
      return "Usage: machine-memory remote provision [--stack-name <name>] [--database-name <name>] [--api-name <name>]";
    case "local export":
      return "Usage: machine-memory local export [local-db-path] --remote";
    default:
      return JSON.stringify(commandHelpPayload(command));
  }
}

function writeHumanError(error: CommandError, ui: Ui): void {
  const output = humanCommandFailureOutput(error, ui);
  for (const line of output.stderr) {
    console.error(line);
  }
  for (const line of output.stdout) {
    console.info(line);
  }
}

function makeSession(ui: Ui) {
  const failure = (title: string, message: string) =>
    failureLines(title, message, ui).join("\n");
  const humanFailure = (command: string, message: string) =>
    command === "upgrade"
      ? failure("Upgrade failed", message)
      : humanCommandFailureOutput(
          new CommandError({ command, message, cause: undefined }),
          ui,
        ).stderr.join("\n");

  return {
    /** Help, version and parse errors of a human command. */
    humanFormatter(command: string): CliOutput.Formatter {
      return {
        formatHelpDoc: () => humanCommandHelp(command),
        formatVersion: (_name, version) => JSON.stringify({ version }),
        formatCliError: (error) => JSON.stringify({ error: error.message }),
        formatError: (error) => JSON.stringify({ error: error.message }),
        formatErrors: (errors) =>
          humanFailure(
            command,
            errors.map((error) => error.message).join("\n"),
          ),
      };
    },

    /** `<command> --help --pretty` describes that command only. */
    prettyFormatter(command: string | undefined): CliOutput.Formatter {
      const title = `${command ?? "machine-memory"} failed`;
      return {
        formatHelpDoc: () =>
          renderPretty("help", commandHelpPayload(command), ui),
        formatVersion: (_name, version) => `machine-memory v${version}`,
        formatCliError: (error) => failure(title, error.message),
        formatError: (error) => failure(title, error.message),
        formatErrors: (errors) =>
          failure(title, errors.map((error) => error.message).join("\n")),
      };
    },

    /** The headline and message on stderr; a hint, the next step, on stdout. */
    renderHumanFailure(command: string, error: Error): void {
      if (command === "upgrade") {
        console.error(failure("Upgrade failed", String(error.message)));
        return;
      }
      writeHumanError(commandErrorForRender(command, error), ui);
    },

    renderPrettyFailure(command: string | undefined, message: string): void {
      console.error(failure(`${command ?? "machine-memory"} failed`, message));
    },

    /**
     * Provides the style and terminal output. A human command also owns the
     * program status: the window title and OSC 7501 report what it does and
     * when it waits for input. MACHINE_MEMORY_PROGRAM_STATUS=0 turns it off.
     */
    run<A, E, R>(
      effect: Effect.Effect<A, E, R>,
      humanCommand: string | undefined,
    ): Effect.Effect<A, E, R> {
      const output = new TerminalOutput();
      const styled = effect.pipe(
        Effect.provideService(Style, ui),
        Effect.provideService(Output, output),
        Effect.ensuring(Effect.sync(() => output.finish())),
      );
      if (humanCommand === undefined) {
        return styled;
      }
      return Effect.gen(function* () {
        const status = yield* ProgramStatus;
        status.begin(humanCommand);
        return yield* styled;
      }).pipe(
        withProgramStatus({
          app: "machine-memory",
          titlePrefix: "machine-memory",
          disableEnv: "MACHINE_MEMORY_PROGRAM_STATUS",
        }),
      );
    },
  };
}

export type HumanSession = ReturnType<typeof makeSession>;

/** Chooses the glyph set and installs the --pretty renderer. */
export const loadHumanSession = Effect.fnUntraced(function* (ascii: boolean) {
  const ui = yield* humanUi(ascii);
  setPrettyRenderer((command, data) => renderPretty(command, data, ui));
  return makeSession(ui);
});
