import { Effect } from "effect";

import { printJson, usageError } from "../../cli-utils";
import { repositoryForCurrentDirectory } from "../../repository";
import { requireDatabase } from "../runtime/context";
import type { CommandContext } from "../runtime/context";
import { printCommandOutput } from "../runtime/output";
import { normalizeSqliteRow } from "../shared";

export function handleGcCommand(commandCtx: CommandContext) {
  return Effect.gen(function* () {
    const { flags } = commandCtx;
    const database = requireDatabase(commandCtx);
    if (!flags.has("--dry-run")) {
      usageError("Usage: gc --dry-run");
    }
    const rows = yield* database.all(
      `SELECT * FROM memories
       WHERE repository = ?
         AND status = 'active'
         AND expires_after_days IS NOT NULL
         AND datetime(updated_at, '+' || expires_after_days || ' days') <= datetime('now')
       ORDER BY updated_at ASC`,
      [repositoryForCurrentDirectory()],
    );
    const expired = rows.map((row) => normalizeSqliteRow(row));
    yield* Effect.sync(() => {
      if (commandCtx.outputMode.quiet) {
        return;
      }
      if (commandCtx.outputMode.jsonMin) {
        printJson({
          dry_run: true,
          count: expired.length,
          ids: expired.map((row) => Number(row.id)),
        });
        return;
      }
      printCommandOutput(commandCtx, {
        dry_run: true,
        count: expired.length,
        expired,
      });
    });
  });
}
