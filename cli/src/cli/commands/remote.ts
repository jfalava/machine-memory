import { Effect } from "effect";
import { Command } from "effect/cli";

import { loadHuman } from "../human-loader";
import {
  booleanFlag,
  booleanSpec,
  effectCommand,
  lazyHandler,
  outputConfig,
  outputSpecs,
  positionalArgs,
  stringFlag,
  stringSpec,
} from "../runtime/command";
import { remoteStatus } from "./remote-status";

const remoteSetupCommand = effectCommand(
  "setup",
  {
    args: positionalArgs(),
    url: stringFlag("url"),
    token: stringFlag("token"),
  },
  [stringSpec("url"), stringSpec("token")],
  undefined,
  lazyHandler(() => loadHuman.remote().then((m) => m.remoteSetup)),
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
  lazyHandler(() => loadHuman.remote().then((m) => m.remoteProvision)),
);

const remoteStatusCommand = effectCommand(
  "status",
  { args: positionalArgs(), ...outputConfig() },
  outputSpecs,
  undefined,
  remoteStatus,
);

// Plain text: agents reach the bare command too, and it must not load the terminal UI.
export const remoteCommand = Command.make("remote", {}, () =>
  Effect.sync(() => {
    console.info("Usage: machine-memory remote <setup|provision|status>");
    console.info(
      "Status: machine-memory remote status (CLI and Worker versions, token, schema level)",
    );
    console.info(
      "Setup: machine-memory remote setup --url <worker-url> --token <worker-token>",
    );
    console.info(
      "Provision: machine-memory remote provision [--config <file>] [--domain <host>] [--no-docs] [--stack-name <name>] [--api-name <name>] …",
    );
    console.info(
      "Config: copy iac/machine-memory.deploy.example.json → machine-memory.deploy.json",
    );
  }),
).pipe(
  Command.withSubcommands([
    remoteSetupCommand,
    remoteProvisionCommand,
    remoteStatusCommand,
  ]),
);
