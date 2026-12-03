import { existsSync } from "node:fs";
import { join } from "node:path";

import { isoTimestamp } from "@machine-memory/contract";
import { Effect } from "effect";

import { commandError } from "../../effect/errors";
import { jsonObject, storedStringArray } from "../../json";
import type { JsonObject } from "../../json";
import { gitOutput, repositoryForCurrentDirectory } from "../../repository";
import { requireDatabase } from "../runtime/context";
import type { CommandContext } from "../runtime/context";
import { contentSnippet, printCommandOutput } from "../runtime/output";
import { stringValue } from "../shared";

const COMMITS_SHOWN = 5;

/**
 * The repository path a ref names, without its `#L10-L20` range; undefined for
 * URLs, `commit:<sha>` and `memory:<id>`, which have no file to check.
 */
function refPath(ref: string): string | undefined {
  if (ref.includes("://") || /^(commit|memory):/.test(ref)) {
    return undefined;
  }
  const path = ref.split("#")[0]!.replace(/^\.\/+/, "");
  return path === "" ? undefined : path;
}

/** Commits touching `path` since `since`, newest first, as `<sha> <date> <subject>`. */
function commitsSince(root: string, path: string, since: string): string[] {
  const log = gitOutput(root, [
    "--literal-pathspecs",
    "log",
    "--format=%h %cs %s",
    `--since=${since}`,
    "--",
    path,
  ]);
  return log ? log.split("\n") : [];
}

function staleRefs(root: string, row: JsonObject): JsonObject[] {
  const since = isoTimestamp(stringValue(row.updated_at));
  return storedStringArray(row.refs).flatMap((ref) => {
    const path = refPath(ref);
    if (path === undefined) {
      return [];
    }
    const missing = !existsSync(join(root, path));
    const commits = commitsSince(root, path, since);
    if (!missing && commits.length === 0) {
      return [];
    }
    return [
      {
        ref,
        reason: missing ? "missing_path" : "changed_since",
        commit_count: commits.length,
        commits: commits.slice(0, COMMITS_SHOWN),
      },
    ];
  });
}

/**
 * Lists active memories whose path refs changed or vanished since the memory
 * was last written. Reads the checkout and its Git history; changes nothing.
 */
export function handleStaleCommand(commandCtx: CommandContext) {
  return Effect.gen(function* () {
    const database = requireDatabase(commandCtx);
    const root = gitOutput(process.cwd(), ["rev-parse", "--show-toplevel"]);
    if (!root) {
      return yield* commandError(
        "stale",
        "stale reads the Git history of the checkout, so run it inside one.",
      );
    }
    const repository = repositoryForCurrentDirectory();
    const rows = (yield* database.all(
      "SELECT id, content, refs, updated_at FROM memories WHERE repository = ? AND status = 'active' AND refs != '[]' ORDER BY id",
      [repository],
    )).flatMap((row) => {
      const object = jsonObject(row);
      return object ? [object] : [];
    });
    const results = rows.flatMap((row) => {
      const refs = staleRefs(root, row);
      return refs.length === 0
        ? []
        : [
            {
              id: Number(row.id),
              snippet: contentSnippet(row.content),
              updated_at: isoTimestamp(stringValue(row.updated_at)),
              refs,
            },
          ];
    });
    yield* Effect.sync(() => {
      if (commandCtx.outputMode.quiet) {
        return;
      }
      printCommandOutput(commandCtx, {
        repository,
        root,
        checked: rows.length,
        count: results.length,
        results,
      });
    });
  });
}
