import { Schema } from "effect";

import { MIGRATION_ITEM_STATUSES } from "../literals";

/**
 * Shared failure body for API routes (and clients). `code` marks a failure a
 * caller can act on without reading `error`: `duplicate` is an add refused
 * because the active memory `existing_id` already states nearly the same
 * thing, which is also what a retried add that already succeeded gets.
 */
export const ErrorBodySchema = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.String,
  code: Schema.optionalKey(Schema.Literal("duplicate")),
  existing_id: Schema.optionalKey(Schema.Int),
});
export type ErrorBody = typeof ErrorBodySchema.Type;

/** 401/404 style bodies that historically omit `ok`. */
export const SimpleErrorBodySchema = Schema.Struct({
  error: Schema.String,
});

export type DatabaseFailureGuidance = {
  readonly category:
    | "fts-query"
    | "pattern-complexity"
    | "sql-query"
    | "database-schema";
  readonly error: string;
  readonly correctableInput: boolean;
};

export function databaseFailureGuidance(
  cause: unknown,
): DatabaseFailureGuidance | undefined {
  const detail = String(cause).toLowerCase();
  if (
    detail.includes("fts5: syntax error") ||
    detail.includes("malformed match expression")
  ) {
    return {
      category: "fts-query",
      error:
        "Full-text query could not be parsed. Use simpler words and remove FTS punctuation or operators such as quotes, parentheses, '*', and NEAR.",
      correctableInput: true,
    };
  }
  if (
    detail.includes("like or glob pattern too complex") ||
    detail.includes("like pattern too complex") ||
    detail.includes("glob pattern too complex")
  ) {
    return {
      category: "pattern-complexity",
      error:
        "Database query failed because a LIKE or GLOB pattern was too complex. Retry with shorter path or query terms; for file suggestions, use shorter relative paths or basenames. If machine-memory generated the pattern, report this as a bug.",
      correctableInput: false,
    };
  }
  if (detail.includes("no such table") || detail.includes("no such column")) {
    return {
      category: "database-schema",
      error:
        "Database query references a missing table or column. Run `machine-memory migrate` for the selected backend, then retry. If the schema is current, report this as a machine-memory bug.",
      correctableInput: false,
    };
  }
  if (
    detail.includes("sql syntax error") ||
    (detail.includes("sqlite") && detail.includes("syntax error"))
  ) {
    return {
      category: "sql-query",
      error:
        "Database query SQL was rejected. Retry with simpler query terms. If machine-memory generated the SQL, report this as a bug rather than repeatedly retrying the same query.",
      correctableInput: false,
    };
  }
  return undefined;
}

export function okResponseSchema<S extends Schema.Top>(result: S) {
  return Schema.Struct({
    ok: Schema.Literal(true),
    result,
  });
}

/**
 * POST /query success envelope. `result` is operation-dependent JSON
 * (row, row array, or run metadata). Keep it open so the SQL gateway stays flexible.
 */
export const QuerySuccessSchema = okResponseSchema(Schema.Json);

export const MigrationItemSchema = Schema.Struct({
  source_id: Schema.Finite,
  target_id: Schema.Finite,
  status: Schema.Literals(MIGRATION_ITEM_STATUSES),
});
export type MigrationItem = typeof MigrationItemSchema.Type;

export const MigrationBatchResultSchema = Schema.Struct({
  processed: Schema.Finite,
  inserted: Schema.Finite,
  duplicates: Schema.Finite,
  items: Schema.Array(MigrationItemSchema),
});

export const MigrationSuccessSchema = okResponseSchema(
  MigrationBatchResultSchema,
);

export const MigrationLinksResultSchema = Schema.Struct({
  updated: Schema.Finite,
});

export const MigrationLinksSuccessSchema = okResponseSchema(
  MigrationLinksResultSchema,
);

/** POST /status: what a client needs to tell a version or schema mismatch apart from a bug. */
export const StatusResultSchema = Schema.Struct({
  /** Worker package version, the same number as the CLI release it shipped with. */
  version: Schema.String,
  /** How many of the numbered D1 migrations the database has applied. */
  schema_level: Schema.Int,
  /** How many migrations this Worker's code expects. */
  schema_expected: Schema.Int,
});
export const StatusSuccessSchema = okResponseSchema(StatusResultSchema);

/** Vectorize matches requested without vector values. Metadata may be absent. */
export const VectorizeMatchSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  score: Schema.Finite,
  namespace: Schema.optionalKey(Schema.String),
  metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
});

export const VectorizeSearchResultSchema = Schema.Struct({
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  matches: Schema.Array(VectorizeMatchSchema),
});
export const VectorizeSearchSuccessSchema = okResponseSchema(
  VectorizeSearchResultSchema,
);
