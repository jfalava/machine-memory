import { dirname, relative, resolve } from "node:path";

import { PromptUnavailableError, select } from "@jfalava/ui-effect-cli/prompt";
import { Style } from "@jfalava/ui-effect-cli/style";
import { Effect } from "effect";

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
import { writeMemoryBlock } from "../commands/agents-md-content";
import type { AgentsMemoryBackend } from "../commands/agents-md-content";
import { storedRemoteCredentialsError } from "../human-error";
import type { CommandContext } from "../runtime/context";
import { remoteProvision, remoteSetup } from "./remote";
import { writeLines } from "./ui";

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
    const ui = yield* Style;
    const action = agentsExists ? "Updated" : "Created";
    const displayPath = relative(process.cwd(), agentsMdPath) || "AGENTS.md";
    const next =
      backend === "mcp"
        ? [
            `${ui.muted("Next")}     connect an MCP client to your Worker ${ui.heading("/mcp")} endpoint, then ${ui.heading("list_repositories")}`,
            `${ui.muted("Script")}   ${ui.heading("curl -fsSL https://machine-memory.jfa.dev/init-mcp | bash")}`,
            `${ui.muted("Script")}   ${ui.heading("irm https://machine-memory.jfa.dev/init-mcp.ps1 | iex")} ${ui.muted("(Windows PowerShell)")}`,
          ]
        : [
            `${ui.muted("Next")}     ${ui.heading(`machine-memory list --${backend}`)}`,
          ];
    yield* writeLines([
      "",
      ui.success(ui.heading(`${action} ${displayPath}`)),
      `${ui.muted("Backend")}  ${ui.key(backend)}${
        backend === "mcp"
          ? ui.muted(" (MCP tools; no CLI backend flag)")
          : ui.muted(` (--${backend} required on memory commands)`)
      }`,
      pinned === undefined
        ? `${ui.muted("Repo")}     ${ui.hash("not pinned")}${ui.muted(": no origin remote. Run init again with --repo <slug>.")}`
        : `${ui.muted("Repo")}     ${ui.key(pinned.slug)}${ui.muted(` (pinned in ${pinned.path}; commit it)`)}`,
      ...next,
      "",
    ]);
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
) {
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
    // An unreadable keychain or invalid stored JSON fails init with which of
    // the two it is; offering setup would only fail again when it saves.
    const stored = yield* Effect.tryPromise({
      try: () => loadStoredRemoteCredentials(),
      catch: (cause) => storedRemoteCredentialsError(cause, "init"),
    });
    if (stored) {
      return;
    }

    const choice = yield* select("No remote memory is configured", [
      { title: "Set up an existing Worker", value: "setup" as const },
      { title: "Create a new remote database", value: "create" as const },
      { title: "Skip for now", value: "skip" as const },
    ]).pipe(
      Effect.mapError((error) =>
        error instanceof PromptUnavailableError
          ? new CommandError({
              message: "No remote memory is configured.",
              command: "init",
              cause: error,
              hint: "Run machine-memory remote setup --url <worker-url> --token <worker-token> first, or rerun init from a terminal that can prompt.",
            })
          : new CommandError({
              message: "First-run setup was cancelled.",
              command: "init",
              cause: error,
              hint: "Rerun init, or run machine-memory remote setup first.",
            }),
      ),
    );
    if (choice === "setup") {
      yield* remoteSetup(commandCtx);
    } else if (choice === "create") {
      yield* remoteProvision(commandCtx);
    }
  });
}
