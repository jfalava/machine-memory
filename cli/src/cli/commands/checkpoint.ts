import { sqliteTimestamp } from "@machine-memory/contract";
import { Effect } from "effect";

import { appendWriterFilter, requestedWriter } from "../../attribution";
import { getFlagValue, hasFlag, printJson } from "../../cli-utils";
import type { CommandFlags } from "../../cli-utils";
import type { JsonObject } from "../../json";
import {
  gitOutput,
  repositoryForCurrentDirectory,
  repositoryIsExplicit,
} from "../../repository";
import {
  parseStoredEvidence,
  parseStoredValidationGaps,
} from "../features/memory/evidence";
import { requireDatabase } from "../runtime/context";
import type { CommandContext } from "../runtime/context";
import {
  minimalResultSummary,
  printBriefLines,
  printCommandOutput,
} from "../runtime/output";
import {
  normalizeSqliteRow,
  parseResultLimit,
  parseSinceDate,
  stringValue,
  uniqueLowerPreserveOrder,
} from "../shared";
import {
  buildSuggestSnapshot,
  collectSuggestResults,
  fetchQueryResults,
} from "./memory-read";

const DEFAULT_SINCE_HOURS = 12;
const MAX_TOUCHED_FILES = 20;
const RECENT_LIMIT = 50;

function gitLines(args: string[]): string[] | undefined {
  return gitOutput(process.cwd(), args)
    ?.split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function gitFiles(lastCommit: boolean) {
  if (lastCommit) {
    const files = gitLines(["show", "--name-only", "--format=", "HEAD"]);
    return { files: files ?? [], failed: files === undefined };
  }
  const tracked = gitLines(["diff", "--name-only", "HEAD"]);
  const untracked = gitLines(["ls-files", "--others", "--exclude-standard"]);
  return {
    files: uniqueLowerPreserveOrder([...(tracked ?? []), ...(untracked ?? [])]),
    failed: tracked === undefined || untracked === undefined,
  };
}

/** Where the checkpoint's file list came from. */
type FilesSource = "flag" | "working_tree" | "last_commit" | "none";
type CheckpointFiles = {
  readonly flags: CommandFlags;
  readonly source: FilesSource;
  readonly note?: string;
};

/**
 * The files this task touched. Explicit --files win. --last-commit asks for
 * the files of the last commit, for a task that already committed its work;
 * a clean tree is otherwise reported as no changed files, because the last
 * commit may be someone else's. A --repo target is another checkout, so this
 * directory's Git changes say nothing about it.
 */
function checkpointFiles(flags: CommandFlags): CheckpointFiles {
  if (hasFlag(flags, "--files") || hasFlag(flags, "--files-json")) {
    return { flags, source: "flag" };
  }
  if (repositoryIsExplicit()) {
    return { flags, source: "none" };
  }
  const lastCommit = hasFlag(flags, "--last-commit");
  const { files, failed } = gitFiles(lastCommit);
  const failureNote = `Git could not list all files in the ${lastCommit ? "last commit" : "working tree"}. Pass --files <paths>.`;
  if (files.length === 0) {
    const emptyNote = lastCommit
      ? "Git listed no files for the last commit. Pass --files <paths>."
      : NO_FILES_NOTE;
    return { flags, source: "none", note: failed ? failureNote : emptyNote };
  }
  return {
    flags: new Map([
      ...flags,
      ["--files", files.slice(0, MAX_TOUCHED_FILES).join(",")],
    ]),
    source: lastCommit ? "last_commit" : "working_tree",
    ...(failed ? { note: failureNote } : null),
  };
}

const NO_FILES_NOTE =
  "No changed files in the working tree, so no related memories were looked up. Pass --files <paths>, or --last-commit when this task's changes are already committed.";

function sinceTimestamp(flags: CommandFlags): string {
  const explicit = parseSinceDate(flags);
  return sqliteTimestamp(
    explicit ??
      new Date(Date.now() - DEFAULT_SINCE_HOURS * 3_600_000).toISOString(),
  );
}

function backendFlag(flags: CommandFlags): string {
  return flags.has("--local") ? "--local" : "--remote";
}

function classification(flag: string, compact: boolean): JsonObject[] {
  return [
    {
      group: "already_covered",
      action: compact
        ? "Cite the ID."
        : `Cite the memory ID. Change it only when evidence, scope, or wording is wrong: machine-memory update <id> "<content>" ${flag}`,
    },
    {
      group: "new_durable_knowledge",
      action: compact
        ? "Add a memory."
        : `machine-memory add "<content>" --type decision|constraint|preference|reference|gotcha --certainty <c> --evidence <kinds> --validation-gaps <gaps> ${flag}`,
    },
    {
      group: "superseded_or_conflicting",
      action: compact
        ? "Update or deprecate. Check dependents."
        : `machine-memory update <id> "<content>" ${flag} or machine-memory deprecate <id> --superseded-by <id> ${flag}; then read each review_candidates entry and change the ones that rely on what changed`,
    },
    {
      group: "transient_status",
      action: compact
        ? "Keep one expiring status."
        : `Add or update one expiring status record: machine-memory add "<where work stands>" --type status --expires-after-days 14 --upsert-match "<topic>" ${flag}`,
    },
    {
      group: "intentionally_omitted",
      action: compact
        ? "Say why."
        : "State the reason: obvious from code, routine test result, duplicate, or not reusable.",
    },
  ];
}

function reviewFlags(recent: JsonObject[], related: JsonObject[]): JsonObject {
  const active = recent.filter((row) => row.status === "active");
  const ids = (rows: JsonObject[]) => rows.map((row) => Number(row.id));
  return {
    verified_without_evidence: ids(
      active.filter(
        (row) =>
          row.certainty === "verified" &&
          parseStoredEvidence(row.evidence).length === 0,
      ),
    ),
    status_without_expiry: ids(
      active.filter(
        (row) =>
          row.memory_type === "status" &&
          (row.expires_after_days === null ||
            row.expires_after_days === undefined),
      ),
    ),
    // Gaps next to named evidence are the intended record; gaps with no
    // evidence mean the claim was never established.
    verified_with_gaps: ids(
      active.filter(
        (row) =>
          row.certainty === "verified" &&
          parseStoredEvidence(row.evidence).length === 0 &&
          parseStoredValidationGaps(row.validation_gaps).length > 0,
      ),
    ),
    related_status: ids(related.filter((row) => row.memory_type === "status")),
    strong_related: ids(
      related.filter((row) => row.match_strength === "strong"),
    ),
  };
}

function recentSummary(row: JsonObject): JsonObject {
  return {
    ...minimalResultSummary(row),
    updated_at: stringValue(row.updated_at),
  };
}

export function handleCheckpointCommand(commandCtx: CommandContext) {
  return Effect.gen(function* () {
    const {
      flags,
      source: filesSource,
      note,
    } = checkpointFiles(commandCtx.flags);
    const database = requireDatabase(commandCtx);
    const since = sinceTimestamp(flags);
    const limit = parseResultLimit(flags);
    const clauses = ["repository = ?", "updated_at >= ?"];
    const params: (string | number)[] = [
      repositoryForCurrentDirectory(),
      since,
    ];
    appendWriterFilter(clauses, params, requestedWriter(flags));
    const hasFiles =
      hasFlag(flags, "--files") || hasFlag(flags, "--files-json");
    const snapshot = hasFiles ? buildSuggestSnapshot(flags) : undefined;
    const query = getFlagValue(flags, "--query");
    const searchCtx = { ...commandCtx, flags };
    const options = { explainScore: false, limit };
    const [recent, related, queried] = yield* Effect.all(
      [
        database
          .all(
            `SELECT * FROM memories WHERE ${clauses.join(" AND ")}
       ORDER BY updated_at DESC, id DESC LIMIT ${RECENT_LIMIT}`,
            params,
          )
          .pipe(Effect.map((rows) => rows.map(normalizeSqliteRow))),
        snapshot
          ? collectSuggestResults(searchCtx, snapshot, options)
          : Effect.succeed<JsonObject[]>([]),
        query
          ? fetchQueryResults(searchCtx, query, options).pipe(
              Effect.map(({ results }) => results),
            )
          : Effect.succeed<JsonObject[]>([]),
      ],
      { concurrency: "unbounded" },
    );
    const relatedRows = [...related, ...queried];
    yield* Effect.sync(() => {
      const { outputMode } = commandCtx;
      if (outputMode.quiet) {
        printJson({
          recent_ids: recent.map((row) => Number(row.id)),
          related_ids: relatedRows.map((row) => Number(row.id)),
        });
        return;
      }
      if (outputMode.brief) {
        printBriefLines([...recent, ...relatedRows]);
        return;
      }
      const payload: JsonObject = {
        review: reviewFlags(recent, relatedRows),
        repository: repositoryForCurrentDirectory(),
        since,
        files_source: filesSource,
        ...(note ? { files_note: note } : null),
        files: snapshot?.files ?? [],
        recent: outputMode.jsonMin ? recent.map(recentSummary) : recent,
        related: related.map(minimalResultSummary),
        classification: classification(backendFlag(flags), outputMode.jsonMin),
      };
      if (query) {
        payload.query = query;
        payload.query_results = queried.map(minimalResultSummary);
      }
      printCommandOutput(commandCtx, payload);
    });
  });
}
