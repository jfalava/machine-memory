import {
  analyzeMemoryDoctor,
  compareMemoryFact,
  coverageMemoriesSelect,
  coverageReport,
  suggestPathTags,
  droppedDetails,
  embeddingSizeReport,
  indexStatusFromRows,
  indexStatusQueries,
  unindexedIdsQuery,
  jsonNumber,
  jsonString,
  normalizeListRepositoriesArgs,
  normalizeMemoryHistoryArgs,
  normalizeMemoryListArgs,
  normalizeMemorySizeArgs,
} from "@machine-memory/contract";
import type {
  CoverageMemory,
  JsonObject,
  MemoryGetResult,
} from "@machine-memory/contract";
import * as Effect from "effect/Effect";

import {
  fetchPathTagMap,
  fetchProductRow,
  fetchProductRows,
  memoryNotFound,
} from "./api-context";
import type { ApiContext, ProductHandlers } from "./api-context";
import {
  historyCountSelect,
  historySelect,
  listCountSelect,
  listSelect,
  REPOSITORY_COUNT_SQL,
  repositoryStatsSelect,
} from "./product-api";
import {
  summarizeMemoryStats,
  toHistoryRow,
  toProductRow,
} from "./product-logic";

type ReadRoute =
  | "tag-map-list"
  | "coverage"
  | "list-repositories"
  | "get"
  | "history"
  | "list"
  | "doctor"
  | "stats"
  | "gc"
  | "size"
  | "verify"
  | "diff";

/** Product routes that only read memories. */
export const productReadHandlers = (
  ctx: ApiContext,
): Pick<ProductHandlers, ReadRoute> => ({
  "list-repositories": (input) =>
    Effect.gen(function* () {
      const args = normalizeListRepositoriesArgs(input);
      const query = repositoryStatsSelect(args.limit, args.offset);
      const [rows, countRows] = yield* Effect.all(
        [
          ctx.sql.unsafe<JsonObject>(query.sql, query.params),
          ctx.sql.unsafe<JsonObject>(REPOSITORY_COUNT_SQL),
        ],
        { concurrency: "unbounded" },
      );
      const totalCount = jsonNumber(countRows[0]?.total_count) ?? 0;
      const repositories = rows.flatMap((row) => {
        const repository = jsonString(row.repository);
        if (!repository) {
          return [];
        }
        return [
          {
            repository,
            total: jsonNumber(row.total) ?? 0,
            active: jsonNumber(row.active) ?? 0,
            deprecated: jsonNumber(row.deprecated) ?? 0,
            superseded: jsonNumber(row.superseded) ?? 0,
          },
        ];
      });
      return {
        repositories,
        count: repositories.length,
        total_count: totalCount,
        offset: args.offset,
        limit: args.limit,
        has_more: args.offset + repositories.length < totalCount,
      };
    }),

  get: (input) =>
    Effect.gen(function* () {
      const ids = [...new Set(input.ids)];
      const byId = yield* fetchProductRows(ctx, input.repository, ids);
      // Results come back in the order the ids were asked for.
      const results = ids.flatMap((id) => {
        const row = byId.get(id);
        return row === undefined ? [] : [row];
      });
      const missing = ids.filter((id) => !byId.has(id));
      const result: MemoryGetResult = {
        repository: input.repository,
        count: results.length,
        results,
      };
      if (missing.length === 0) {
        return result;
      }
      // A miss is an answer, not an error: it says which ids, and who holds them.
      const elsewhere = yield* ctx.sql.unsafe<{
        id: number;
        repository: string;
      }>(
        `SELECT id, repository FROM memories WHERE id IN (${missing.map(() => "?").join(", ")}) ORDER BY id`,
        missing,
      );
      return elsewhere.length > 0
        ? { ...result, missing_ids: missing, found_elsewhere: elsewhere }
        : { ...result, missing_ids: missing };
    }),

  history: (input) =>
    Effect.gen(function* () {
      const args = normalizeMemoryHistoryArgs(input);
      const query = historySelect(
        args.repository,
        args.id,
        args.limit,
        args.offset,
      );
      const countQuery = historyCountSelect(args.repository, args.id);
      const [rows, countRows, current] = yield* Effect.all(
        [
          ctx.sql.unsafe<JsonObject>(query.sql, query.params),
          ctx.sql.unsafe<JsonObject>(countQuery.sql, countQuery.params),
          fetchProductRow(ctx, args.repository, args.id),
        ],
        { concurrency: "unbounded" },
      );
      const totalCount = jsonNumber(countRows[0]?.total_count) ?? 0;
      const results = rows.map(toHistoryRow);
      return {
        repository: args.repository,
        id: args.id,
        current_update_count: current?.update_count ?? null,
        count: results.length,
        total_count: totalCount,
        offset: args.offset,
        limit: args.limit,
        has_more: args.offset + results.length < totalCount,
        results,
      };
    }),

  list: (input) =>
    Effect.gen(function* () {
      const args = normalizeMemoryListArgs(input);
      const query = listSelect(args.repository, args, args.limit, args.offset);
      const countQuery = listCountSelect(args.repository, args);
      const [rows, countRows] = yield* Effect.all(
        [
          ctx.sql.unsafe<JsonObject>(query.sql, query.params),
          ctx.sql.unsafe<JsonObject>(countQuery.sql, countQuery.params),
        ],
        { concurrency: "unbounded" },
      );
      const totalCount = jsonNumber(countRows[0]?.total_count) ?? 0;
      const results = rows.map(toProductRow);
      return {
        repository: args.repository,
        count: results.length,
        total_count: totalCount,
        offset: args.offset,
        limit: args.limit,
        has_more: args.offset + results.length < totalCount,
        results,
      };
    }),

  doctor: (input) =>
    Effect.gen(function* () {
      const unindexed = unindexedIdsQuery(input.repository);
      const [rows, unindexedRows] = yield* Effect.all(
        [
          ctx.sql.unsafe<JsonObject>(
            `SELECT * FROM memories WHERE repository = ? AND status = 'active' ORDER BY updated_at DESC, id DESC`,
            [input.repository],
          ),
          ctx.sql.unsafe<JsonObject>(unindexed.sql, unindexed.params),
        ],
        { concurrency: "unbounded" },
      );
      return analyzeMemoryDoctor(
        input.repository,
        rows,
        undefined,
        unindexedRows.length,
      );
    }),

  stats: (input) =>
    Effect.gen(function* () {
      const queries = indexStatusQueries(input.repository);
      const [rows, counts, failures] = yield* Effect.all(
        [
          ctx.sql.unsafe<JsonObject>(
            "SELECT * FROM memories WHERE repository = ?",
            [input.repository],
          ),
          ctx.sql.unsafe<JsonObject>(queries.counts.sql, queries.counts.params),
          ctx.sql.unsafe<JsonObject>(
            queries.failures.sql,
            queries.failures.params,
          ),
        ],
        { concurrency: "unbounded" },
      );
      return {
        ...summarizeMemoryStats(input.repository, rows),
        index: indexStatusFromRows(counts[0] ?? null, failures),
      };
    }),

  gc: (input) =>
    Effect.gen(function* () {
      const rows = yield* ctx.sql.unsafe<JsonObject>(
        `SELECT * FROM memories
           WHERE repository = ?
             AND status = 'active'
             AND expires_after_days IS NOT NULL
             AND datetime(updated_at, '+' || expires_after_days || ' days') <= datetime('now')
           ORDER BY updated_at ASC`,
        [input.repository],
      );
      const expired = rows.map(toProductRow);
      return {
        repository: input.repository,
        dry_run: true as const,
        count: expired.length,
        ids: expired.map((row) => row.id),
        expired,
      };
    }),

  "tag-map-list": (input) =>
    Effect.gen(function* () {
      const mappings = yield* fetchPathTagMap(ctx, input.repository);
      const result = {
        repository: input.repository,
        count: mappings.length,
        mappings,
      };
      if (input.paths === undefined || input.paths.trim() === "") {
        return result;
      }
      const suggestion = suggestPathTags(mappings, input.paths);
      return {
        ...result,
        tags: suggestion.tags,
        matches: suggestion.matches,
        unmatched_paths: suggestion.unmatched,
      };
    }),

  coverage: (input) =>
    Effect.gen(function* () {
      const memories = coverageMemoriesSelect(input.repository);
      return {
        repository: input.repository,
        checked: input.directories.length,
        ...coverageReport(
          input.directories,
          yield* ctx.sql.unsafe<CoverageMemory>(memories.sql, memories.params),
          yield* fetchPathTagMap(ctx, input.repository),
        ),
      };
    }),

  size: (input) =>
    Effect.sync(() => {
      const args = normalizeMemorySizeArgs(input);
      const size = embeddingSizeReport({
        content: args.content,
        tags: args.tags ?? "",
        context: args.context ?? "",
      });
      return { size };
    }),

  verify: (input) =>
    Effect.gen(function* () {
      const row = yield* fetchProductRow(ctx, input.repository, input.id);
      if (!row) {
        return yield* memoryNotFound(ctx, input.id, input.repository);
      }
      const result = compareMemoryFact(row.content, input.fact);
      return result.conflict
        ? {
            id: input.id,
            ok: false as const,
            result: "conflict" as const,
            similarity: result.similarity,
            warning: "Conflict",
          }
        : {
            id: input.id,
            ok: true as const,
            result: "consistent" as const,
            similarity: result.similarity,
          };
    }),

  diff: (input) =>
    Effect.gen(function* () {
      const row = yield* fetchProductRow(ctx, input.repository, input.id);
      if (!row) {
        return yield* memoryNotFound(ctx, input.id, input.repository);
      }
      const result = compareMemoryFact(row.content, input.content);
      return {
        id: input.id,
        conflict: result.conflict,
        similarity: result.similarity,
        added_terms: result.added_terms,
        removed_terms: result.removed_terms,
        dropped: droppedDetails(row.content, input.content),
      };
    }),
});
