import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { hostname } from "node:os";
import { resolve } from "node:path";

import { withProgress } from "@jfalava/ui-effect-cli/progress";
import { Style } from "@jfalava/ui-effect-cli/style";
import {
  decodeRequest,
  MAX_MIGRATION_LINKS,
  MAX_MIGRATION_ROWS,
  MigrationRequestInputSchema,
  normalizeMigrationRequest,
} from "@machine-memory/contract";
import { Effect } from "effect";

import { getFlagValue } from "../../cli-utils";
import {
  loadDatabaseConfig,
  validateDatabaseBackendFlags,
} from "../../database-config";
import { commandError } from "../../effect/errors";
import {
  migrateRemoteLinks,
  migrateRemoteRows,
} from "../../effect/remote-migration";
import type { RemoteMigrationBatchResult } from "../../effect/remote-migration";
import {
  readLocalMigrationRows,
  resolveMigrationSourcePath,
} from "../../remote-migration";
import { repositoryForCurrentDirectory } from "../../repository";
import { writeMemoryBlock } from "../commands/agents-md-content";
import type { CommandContext } from "../runtime/context";
import { writeLines } from "./ui";

function migrationCommandError(
  message: string,
  cause?: unknown,
  hint?: string,
) {
  return commandError("local export", message, cause, hint);
}

function chunks<A>(values: A[], size: number): A[][] {
  const result: A[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function emptyBatchResult(): RemoteMigrationBatchResult {
  return { processed: 0, inserted: 0, duplicates: 0, items: [] };
}

function updateAgentsMdForRemote(context: CommandContext) {
  return writeMemoryBlock(
    context.fileSystem,
    resolve(process.cwd(), "AGENTS.md"),
    "remote",
  ).pipe(
    Effect.mapError((cause) =>
      migrationCommandError(
        "Could not update AGENTS.md for --remote.",
        cause,
        "Check that AGENTS.md is writable in this directory.",
      ),
    ),
  );
}

export function handleLocalExport(context: CommandContext) {
  return Effect.gen(function* () {
    const backendFlags = {
      local: context.flags.has("--local"),
      remote: context.flags.has("--remote"),
    };
    yield* Effect.try({
      try: () => {
        validateDatabaseBackendFlags(backendFlags, true);
        if (!backendFlags.remote) {
          throw new Error(
            "Local export requires --remote; --local is not supported.",
          );
        }
      },
      catch: (cause) =>
        migrationCommandError(
          cause instanceof Error
            ? cause.message
            : "Choose --remote for the migration target.",
          cause,
          "machine-memory local export [local-db-path] --remote",
        ),
    });

    const sourcePath = resolveMigrationSourcePath(context.positionals[0]);
    const repository = yield* Effect.try({
      try: () => repositoryForCurrentDirectory(),
      catch: (cause) =>
        migrationCommandError(
          "Could not determine the current Git repository.",
          cause,
          "Run the command from a Git repository.",
        ),
    });
    const { rows, source } = yield* Effect.try({
      try: () => {
        const sourceRows = readLocalMigrationRows(sourcePath, repository);
        const sourceId =
          getFlagValue(context.flags, "--source-id") ??
          createHash("sha256")
            .update(`${hostname()}:${realpathSync(sourcePath)}`)
            .digest("hex");
        // Validate every batch before starting any remote writes.
        for (const batch of chunks(sourceRows, MAX_MIGRATION_ROWS)) {
          const input = decodeRequest(MigrationRequestInputSchema, {
            repository,
            source: sourceId,
            rows: batch,
          });
          if (!input.ok) {
            throw new Error(input.error);
          }
          const normalized = normalizeMigrationRequest(input.value);
          if (!normalized.ok) {
            throw new Error(normalized.error);
          }
        }
        const ids = new Set(sourceRows.map((row) => row.source_id));
        for (const row of sourceRows) {
          if (
            row.superseded_by_source_id !== null &&
            (row.superseded_by_source_id === row.source_id ||
              !ids.has(row.superseded_by_source_id))
          ) {
            throw new Error(
              `Unresolved replacement for source id ${row.source_id}.`,
            );
          }
        }
        return { rows: sourceRows, source: sourceId };
      },
      catch: (cause) =>
        migrationCommandError(
          cause instanceof Error
            ? cause.message
            : "Could not read the local database.",
          cause,
          "Pass a local database path or set MACHINE_MEMORY_DB_PATH.",
        ),
    });
    const remote = yield* Effect.tryPromise({
      try: () => loadDatabaseConfig(process.env, backendFlags),
      catch: (cause) =>
        migrationCommandError(
          cause instanceof Error
            ? cause.message
            : "Could not load remote credentials.",
          cause,
          "Set MACHINE_MEMORY_DB_URL and MACHINE_MEMORY_API_TOKEN, or run machine-memory remote setup.",
        ),
    });
    if (remote.kind !== "remote") {
      return yield* migrationCommandError(
        "Local export requires configured remote credentials.",
        undefined,
        "Set MACHINE_MEMORY_DB_URL and MACHINE_MEMORY_API_TOKEN, or run machine-memory remote setup.",
      );
    }

    const targetIds = new Map<number, number>();
    let summary = emptyBatchResult();
    const batches = chunks(rows, MAX_MIGRATION_ROWS);
    yield* withProgress(
      `Exporting ${rows.length} memories`,
      batches.length,
      (progress) =>
        Effect.forEach(
          batches,
          (batch, index) =>
            progress.track(
              `Batch ${index + 1} of ${batches.length}`,
              migrateRemoteRows(
                remote.url,
                remote.token,
                repository,
                source,
                batch,
              ).pipe(
                Effect.mapBoth({
                  onFailure: (cause) =>
                    migrationCommandError(
                      cause.message,
                      cause,
                      "Confirm the Worker URL and token with machine-memory remote setup.",
                    ),
                  onSuccess: (result) => {
                    for (const item of result.items) {
                      targetIds.set(item.source_id, item.target_id);
                    }
                    summary = {
                      processed: summary.processed + result.processed,
                      inserted: summary.inserted + result.inserted,
                      duplicates: summary.duplicates + result.duplicates,
                      items: [...summary.items, ...result.items],
                    };
                  },
                }),
              ),
            ),
          { discard: true },
        ),
    );

    const links = rows.flatMap((row) => {
      if (row.superseded_by_source_id === null) {
        return [];
      }
      const targetId = targetIds.get(row.source_id);
      const supersededByTargetId = targetIds.get(row.superseded_by_source_id);
      return targetId === undefined || supersededByTargetId === undefined
        ? []
        : [
            {
              target_id: targetId,
              superseded_by_target_id: supersededByTargetId,
            },
          ];
    });
    for (const batch of chunks(links, MAX_MIGRATION_LINKS)) {
      yield* migrateRemoteLinks(
        remote.url,
        remote.token,
        repository,
        batch,
      ).pipe(
        Effect.mapError((cause) =>
          migrationCommandError(
            cause.message,
            cause,
            "Confirm the Worker URL and token with machine-memory remote setup.",
          ),
        ),
      );
    }

    yield* updateAgentsMdForRemote(context);

    const ui = yield* Style;
    const row = (label: string, value: string | number) =>
      `${ui.muted(label.padEnd(10))} ${value}`;
    yield* writeLines([
      "",
      ui.success(ui.heading("Local export completed")),
      row("Source", sourcePath),
      row("Source ID", source),
      row("Repository", repository),
      row("Processed", summary.processed),
      row("Inserted", summary.inserted),
      row("Skipped", `${summary.duplicates} previously imported source IDs`),
      row("Links", `${links.length} superseded_by links updated`),
      row("Agents", "AGENTS.md updated for --remote"),
      "",
      row(
        "Indexing",
        "queued automatically; search visibility is asynchronous",
      ),
      "",
    ]);
  });
}
