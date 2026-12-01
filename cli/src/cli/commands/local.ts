import { Effect } from "effect";
import { Command } from "effect/cli";

import { loadHuman } from "../human-loader";
import {
  booleanFlag,
  booleanSpec,
  effectCommand,
  lazyHandler,
  positionalArgs,
  stringFlag,
  stringSpec,
} from "../runtime/command";

const localExportCommand = effectCommand(
  "export",
  {
    args: positionalArgs(),
    remote: booleanFlag("remote"),
    "source-id": stringFlag("source-id"),
  },
  [booleanSpec("remote"), stringSpec("source-id")],
  undefined,
  lazyHandler(() => loadHuman.localExport().then((m) => m.handleLocalExport)),
);

export const localCommand = Command.make("local", {}, () =>
  Effect.sync(() => {
    console.info("Usage: machine-memory local <export>");
    console.info(
      "Export: machine-memory local export [local-db-path] --remote",
    );
  }),
).pipe(Command.withSubcommands([localExportCommand]));
