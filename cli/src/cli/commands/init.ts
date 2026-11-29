import { dirname, relative, resolve } from "node:path";

import { Effect } from "effect";
import pc from "picocolors";

import type { CommandFlags } from "../../cli-utils";
import { DB_PATH } from "../../constants";
import {
  databaseConfig,
  loadStoredRemoteCredentials,
  validateDatabaseBackendFlags,
} from "../../database-config";
import type { DatabaseBackendFlags } from "../../database-config";
import { CommandError } from "../../effect/errors";
import {
  repositoryForCurrentDirectory,
  repositoryPinContent,
  repositoryPinPath,
} from "../../repository";
import type { CommandContext } from "../runtime/context";
import { writeMemoryBlock } from "./agents-md-content";
import type { AgentsMemoryBackend } from "./agents-md-content";
import { remoteProvision, remoteSetup } from "./remote";

export function handleInitCommand(commandCtx: CommandContext) {
  const agentsMdPath = resolve(process.cwd(), "AGENTS.md");
  return Effect.gen(function* () {
    const backend = yield* resolveInitBackend(commandCtx.flags);
    const agentsExists = yield* commandCtx.fileSystem.exists(agentsMdPath);
    if (backend === "remote" || backend === "local") {
      const backendFlags: DatabaseBackendFlags = {
        local: backend === "local",
        remote: backend === "remote",
      };
      yield* offerFirstRunSetup(commandCtx, agentsExists, backendFlags);
    }
    yield* writeMemoryBlock(commandCtx.fileSystem, agentsMdPath, backend);
    const pinned = yield* writeRepositoryPin(commandCtx.fileSystem);
    yield* Effect.sync(() => {
      const action = agentsExists ? "Updated" : "Created";
      const displayPath = relative(process.cwd(), agentsMdPath) || "AGENTS.md";
      console.info();
      console.info(pc.green(pc.bold(`✓ ${action} ${displayPath}`)));
      console.info(
        `${pc.dim("Backend")}  ${pc.cyan(backend)}${
          backend === "mcp"
            ? pc.dim(" (MCP tools; no CLI backend flag)")
            : pc.dim(` (--${backend} required on memory commands)`)
        }`,
      );
      console.info(
        pinned === undefined
          ? `${pc.dim("Repo")}     ${pc.yellow("not pinned")}${pc.dim(": no origin remote. Run init again with --repo <slug>.")}`
          : `${pc.dim("Repo")}     ${pc.cyan(pinned.slug)}${pc.dim(` (pinned in ${pinned.path}; commit it)`)}`,
      );
      if (backend === "mcp") {
        console.info(
          `${pc.dim("Next")}     connect an MCP client to your Worker ${pc.bold("/mcp")} endpoint, then ${pc.bold("list_repositories")}`,
        );
        console.info(
          `${pc.dim("Script")}   ${pc.bold("curl -fsSL https://machine-memory.jfa.dev/init-mcp | bash")}`,
        );
        console.info(
          `${pc.dim("Script")}   ${pc.bold("irm https://machine-memory.jfa.dev/init-mcp.ps1 | iex")} ${pc.dim("(Windows PowerShell)")}`,
        );
      } else {
        console.info(
          `${pc.dim("Next")}     ${pc.bold(`machine-memory list --${backend}`)}`,
        );
      }
      console.info();
    });
  });
}

/**
 * Pin this checkout's slug, so a changed, mirrored or missing origin remote
 * cannot move its memories to another repository. --repo re-pins.
 */
function writeRepositoryPin(fileSystem: CommandContext["fileSystem"]) {
  return Effect.gen(function* () {
    const slug = yield* Effect.try(() => repositoryForCurrentDirectory()).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (slug === undefined) {
      return undefined;
    }
    const path = repositoryPinPath();
    yield* fileSystem.makeDirectory(dirname(path), { recursive: true });
    yield* fileSystem.writeFile(
      path,
      new TextEncoder().encode(repositoryPinContent(slug)),
    );
    return { slug, path: relative(process.cwd(), path) };
  });
}

function resolveInitBackend(
  flags: CommandFlags,
): Effect.Effect<AgentsMemoryBackend, CommandError> {
  return Effect.gen(function* () {
    const local = flags.has("--local");
    const remote = flags.has("--remote");
    const mcp = flags.has("--mcp");
    const selected = [local, remote, mcp].filter(Boolean).length;
    if (selected !== 1) {
      return yield* new CommandError({
        message: "Choose exactly one init target: --local, --remote, or --mcp.",
        command: "init",
        cause: undefined,
        hint: "machine-memory init (--local|--remote|--mcp)",
      });
    }
    if (mcp) {
      return "mcp";
    }
    const backendFlags: DatabaseBackendFlags = { local, remote };
    yield* Effect.try({
      try: () => validateDatabaseBackendFlags(backendFlags, true),
      catch: (cause) =>
        new CommandError({
          message:
            cause instanceof Error
              ? cause.message
              : "Choose a database backend explicitly with --local or --remote.",
          command: "init",
          cause,
          hint: "machine-memory init (--local|--remote|--mcp)",
        }),
    });
    return remote ? "remote" : "local";
  });
}

function offerFirstRunSetup(
  commandCtx: CommandContext,
  agentsExists: boolean,
  backendFlags: DatabaseBackendFlags,
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    if (
      agentsExists ||
      backendFlags.local ||
      (yield* commandCtx.fileSystem.exists(DB_PATH))
    ) {
      return;
    }

    const configured = databaseConfig();
    if (configured.kind === "remote") {
      return;
    }
    const stored = yield* Effect.tryPromise({
      try: () => loadStoredRemoteCredentials(),
      catch: () => undefined,
    });
    if (stored) {
      return;
    }

    const choice = yield* Effect.sync(() => {
      const answer = globalThis.prompt(
        "No remote memory is configured. Choose setup, create, or skip [setup]:",
      );
      // SAFETY: unrecognized answers hit the else branch below, which fails loudly.
      return (answer?.trim().toLowerCase() || "setup") as
        | "setup"
        | "create"
        | "skip";
    });
    if (choice === "setup") {
      yield* remoteSetup(commandCtx);
    } else if (choice === "create") {
      yield* remoteProvision(commandCtx);
    } else if (choice !== "skip") {
      return yield* new CommandError({
        message: "Choose setup, create, or skip during first-run setup.",
        command: "init",
        cause: undefined,
        hint: "Answer setup, create, or skip.",
      });
    }
  });
}
