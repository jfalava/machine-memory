import { resolve, relative, sep } from "node:path";

import {
  assessMatch,
  bestFtsRank,
  expiredStatusSql,
  scoreCandidate,
  buildFtsQuery,
  canonicalTags,
  CLI_LIMIT_MAX,
  extractTerms,
  mergeSuggestCandidates,
  normalizeRefs,
  normalizeSuggestPath,
  refsError,
  SUGGEST_NEIGHBORHOOD_LIMIT,
  reciprocalRankScore,
  RRF_K,
  sqliteDateToMs,
  MATCH_STRENGTHS,
  matchStrengthRank,
  matchText,
  extractQueryIdentifiers,
  orderByMatchStrength,
  nameHoldersFromRows,
  nameHoldersQuery,
  NEWEST_MEMORY_ID_SQL,
  reviewCandidateRowsQuery,
  reviewNames,
  reviewsDependents,
  selectReviewCandidates,
  SEARCH_LIMIT_DEFAULT,
  isoTimestamp,
  withNewestMemoryId,
} from "@machine-memory/contract";
import type {
  ScoreBreakdown,
  FileNeighborhood,
  MatchAssessment,
  MatchScope,
  MatchStrength,
} from "@machine-memory/contract";
import { Effect, Schema } from "effect";
import type { FileSystem } from "effect/FileSystem";

import { getFlagValue, hasFlag, usageError, warnOnStderr } from "../cli-utils";
import type { CommandFlags } from "../cli-utils";
import { CERTAINTY_LEVELS, MEMORY_STATUSES, MEMORY_TYPES } from "../constants";
import type {
  Certainty,
  CommonFilters,
  MemoryStatus,
  MemoryType,
} from "../constants";
import type { MemoryDatabaseApi } from "../effect/database";
import type { MemoryDatabaseError } from "../effect/errors";
import { CommandError, commandError } from "../effect/errors";
import { toContractValue } from "../effect/remote-http";
import {
  jsonNumber,
  jsonObject,
  jsonString,
  jsonStringArray,
  parseJson,
  storedStringArray,
} from "../json";
import type { JsonObject, JsonValue } from "../json";
import {
  allowsNewRepository,
  readRepositories,
  repositoryForCurrentDirectory,
  similarRepositories,
} from "../repository";
import {
  parseStoredEvidence,
  parseStoredValidationGaps,
} from "./features/memory/evidence";

export function isMemoryType(value: string): value is MemoryType {
  // SAFETY: MEMORY_TYPES is a const tuple; widening only enables includes().
  return (MEMORY_TYPES as readonly string[]).includes(value);
}

function isCertainty(value: string): value is Certainty {
  // SAFETY: CERTAINTY_LEVELS is a const tuple; widening only enables includes().
  return (CERTAINTY_LEVELS as readonly string[]).includes(value);
}

export function canonicalizeCertainty(raw: string): Certainty | undefined {
  return isCertainty(raw) ? raw : undefined;
}

export function normalizeCertaintyValue(
  value: JsonValue | undefined,
  fallback: Certainty = "inferred",
): Certainty {
  return canonicalizeCertainty(jsonString(value) ?? "") ?? fallback;
}

export function isMemoryStatus(value: string): value is MemoryStatus {
  // SAFETY: MEMORY_STATUSES is a const tuple; widening only enables includes().
  return (MEMORY_STATUSES as readonly string[]).includes(value);
}

export function requireMemoryType(
  flags: CommandFlags,
  flag = "--type",
): MemoryType | undefined {
  const raw = getFlagValue(flags, flag);
  if (raw === undefined) {
    return undefined;
  }
  if (!isMemoryType(raw)) {
    usageError(
      `Invalid memory type '${raw}'. Expected one of: ${MEMORY_TYPES.join(", ")}`,
    );
  }
  return raw;
}

export function requireCertainty(
  flags: CommandFlags,
  flag = "--certainty",
): Certainty | undefined {
  const raw = getFlagValue(flags, flag);
  if (raw === undefined) {
    return undefined;
  }
  const normalized = canonicalizeCertainty(raw);
  if (!normalized) {
    usageError(
      `Invalid certainty '${raw}'. Expected one of: ${CERTAINTY_LEVELS.join(", ")}`,
    );
  }
  return normalized;
}

function requireStatus(
  flags: CommandFlags,
  flag = "--status",
): MemoryStatus | undefined {
  const raw = getFlagValue(flags, flag);
  if (raw === undefined) {
    return undefined;
  }
  if (!isMemoryStatus(raw)) {
    usageError(
      `Invalid status '${raw}'. Expected one of: ${MEMORY_STATUSES.join(", ")}`,
    );
  }
  return raw;
}

export function parseIntegerFlag(
  flags: CommandFlags,
  flag: string,
  options: { allowNullLiteral?: boolean } = {},
): number | null | undefined {
  const raw = getFlagValue(flags, flag);
  if (raw === undefined) {
    return undefined;
  }
  if (options.allowNullLiteral && raw.toLowerCase() === "null") {
    return null;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    usageError(`Invalid integer for ${flag}: ${raw}`);
  }
  return parsed;
}

export function parseResultLimit(
  flags: CommandFlags,
  fallback = SEARCH_LIMIT_DEFAULT,
): number {
  const parsed = parseIntegerFlag(flags, "--limit");
  if (parsed === undefined || parsed === null) {
    return fallback;
  }
  if (parsed < 1 || parsed > CLI_LIMIT_MAX) {
    usageError(`--limit must be an integer between 1 and ${CLI_LIMIT_MAX}`);
  }
  return parsed;
}

/** --refs, --add-ref or --remove-ref: trimmed, deduplicated and within the refs limits. */
export function parseRefsFlag(
  flags: CommandFlags,
  flag = "--refs",
): string[] | undefined {
  const raw = getFlagValue(flags, flag);
  if (raw === undefined) {
    return undefined;
  }
  const refs = normalizeRefs(parseRefsValue(raw, flag));
  const error = refsError(refs);
  if (error !== undefined) {
    usageError(`Invalid ${flag} value. ${error}`);
  }
  return refs;
}

function parseRefsValue(raw: string, flag: string): string[] {
  try {
    const parsed = jsonStringArray(parseJson(raw));
    if (parsed === undefined) {
      throw new Error("Expected JSON string array");
    }
    return parsed.slice();
  } catch {
    const fallback = raw
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (fallback.length === 0) {
      usageError(
        String.raw`Invalid ${flag} value. Provide a JSON array (e.g. '[\"https://...\"]') or comma-separated list.`,
      );
    }
    return fallback;
  }
}

export function parseTags(tags: string): string[] {
  return tags
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

export function uniqueLowerPreserveOrder(values: string[]): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const cleaned = value.trim();
    if (!cleaned) {
      continue;
    }
    const lowered = cleaned.toLowerCase();
    if (seen.has(lowered)) {
      continue;
    }
    seen.add(lowered);
    unique.push(cleaned);
  }
  return unique;
}

export function mergeTagValues(
  explicitTags: string | undefined,
  mappedTags: string[],
) {
  return canonicalTags([explicitTags ?? "", ...mappedTags].join(","));
}

export function parseContentFromFileFlag(
  flags: CommandFlags,
  fileSystem: FileSystem,
): Effect.Effect<string | undefined, CommandError> {
  const path = getFlagValue(flags, "--from-file");
  if (path === undefined) {
    return Effect.void.pipe(Effect.as(undefined));
  }
  const resolvedPath = resolve(process.cwd(), path);
  return Effect.gen(function* () {
    if (!(yield* fileSystem.exists(resolvedPath))) {
      return yield* new CommandError({
        message: `File not found: ${path}`,
        command: "cli",
        cause: undefined,
      });
    }
    const bytes = yield* fileSystem.readFile(resolvedPath);
    return new TextDecoder().decode(bytes);
  }).pipe(
    Effect.mapError((cause) =>
      Schema.is(CommandError)(cause)
        ? cause
        : new CommandError({
            message: `Unable to read file: ${path}`,
            command: "cli",
            cause,
          }),
    ),
  );
}

export function stringValue(
  value: JsonValue | undefined,
  fallback = "",
): string {
  return jsonString(value) ?? fallback;
}

export function normalizeSqliteRow(row: JsonValue | undefined): JsonObject {
  const next = jsonObject(row) ?? {};
  next.refs = storedStringArray(next.refs);
  next.certainty = normalizeCertaintyValue(next.certainty);
  next.evidence = parseStoredEvidence(next.evidence);
  next.validation_gaps = parseStoredValidationGaps(next.validation_gaps);
  for (const field of ["created_at", "updated_at", "snapshot_at"]) {
    const stored = jsonString(next[field]);
    if (stored !== undefined) {
      next[field] = isoTimestamp(stored);
    }
  }
  if (next.update_count !== undefined) {
    next.update_count = Number(next.update_count ?? 0);
  }
  if (next.superseded_by !== undefined && next.superseded_by !== null) {
    next.superseded_by = Number(next.superseded_by);
  }
  if (
    next.expires_after_days !== undefined &&
    next.expires_after_days !== null
  ) {
    next.expires_after_days = Number(next.expires_after_days);
  }
  return next;
}

/** Reported as `score_weights` for `query --hybrid --explain-score`. */
export const HYBRID_FUSION = {
  method: "reciprocal_rank",
  k: RRF_K,
} as const;

/** Query terms plus literal identifiers used for absolute match strength. */
export type SearchMatchQuery = {
  terms: string[];
  identifiers: string[];
  scope?: MatchScope;
};

type ScoreRowsOptions = {
  explainScore?: boolean;
  identifiers?: string[];
  scope?: MatchScope;
};

export function assessRowMatch(
  row: JsonObject,
  query: SearchMatchQuery,
  semanticScore?: number,
): MatchAssessment {
  return assessMatch({
    queryTerms: query.terms,
    identifiers: query.identifiers,
    text: matchText([
      stringValue(row.content),
      stringValue(row.tags),
      stringValue(row.context),
      ...storedStringArray(row.refs),
    ]),
    fields: {
      content: stringValue(row.content),
      tags: stringValue(row.tags),
      context: stringValue(row.context),
      refs: storedStringArray(row.refs).join("\n"),
    },
    semanticScore,
    scope: query.scope,
  });
}

function matchFields(match: MatchAssessment): JsonObject {
  return {
    match_strength: match.match_strength,
    term_coverage: match.term_coverage,
    exact_matches: [...match.exact_matches],
    matched_terms: [...match.matched_terms],
    matched_in: [...match.matched_in],
  };
}

/** Re-labels final rows against one query, using raw semantic similarity when present. */
export function annotateMatches(
  rows: JsonObject[],
  query: SearchMatchQuery,
): JsonObject[] {
  return rows.map((row) => ({
    ...row,
    ...matchFields(assessRowMatch(row, query, jsonNumber(row.semantic_score))),
  }));
}

export function hasStrongMatchRow(rows: JsonObject[]): boolean {
  return rows.some((row) => row.match_strength === "strong");
}

function rowMatchStrength(row: JsonObject): MatchStrength {
  const value = jsonString(row.match_strength);
  return MATCH_STRENGTHS.find((strength) => strength === value) ?? "none";
}

export function orderRowsByMatchStrength(rows: JsonObject[]): JsonObject[] {
  return orderByMatchStrength(
    rows.map((row) => ({ row, match_strength: rowMatchStrength(row) })),
  ).map((entry) => entry.row);
}

function scoreBreakdown(
  row: JsonObject,
  queryTokens: string[],
  match: MatchAssessment,
  best: number,
): ScoreBreakdown {
  return scoreCandidate({
    ftsRank: jsonNumber(row.fts_rank) ?? 0,
    bestFtsRank: best,
    match,
    tags: parseTags(stringValue(row.tags)),
    queryTerms: queryTokens,
    updatedAtMs: sqliteDateToMs(stringValue(row.updated_at)),
    certainty: normalizeCertaintyValue(row.certainty, "speculative"),
    memoryType: stringValue(row.memory_type),
  });
}

export function scoreRowsWithDetails(
  rows: JsonValue[],
  queryTokens: string[],
  options: ScoreRowsOptions = {},
): JsonObject[] {
  const query = {
    terms: queryTokens,
    identifiers: options.identifiers ?? [],
    scope: options.scope,
  };
  const normalized = rows.map((row) => normalizeSqliteRow(row));
  const best = bestFtsRank(
    normalized.map((row) => jsonNumber(row.fts_rank) ?? 0),
  );
  const withScore = normalized.map((row) => {
    const match = assessRowMatch(row, query);
    const breakdown = scoreBreakdown(row, queryTokens, match, best);
    const scored =
      jsonObject({
        ...row,
        ...matchFields(match),
        score: breakdown.total,
      }) ?? {};
    if (options.explainScore) {
      Object.assign(scored, { score_breakdown: { ...breakdown } });
    }
    return scored;
  });
  withScore.sort(
    (a, b) =>
      matchStrengthRank(rowMatchStrength(b)) -
        matchStrengthRank(rowMatchStrength(a)) ||
      Number(b.score) - Number(a.score),
  );
  return withScore.map((row) => {
    const rest = jsonObject({ ...row }) ?? {};
    delete rest["fts_rank"];
    return rest;
  });
}

function rowId(row: JsonObject): string {
  return jsonString(row.id) ?? jsonNumber(row.id)?.toString() ?? "";
}

type FusedRow = {
  row: JsonObject;
  ftsRank?: number;
  semanticRank?: number;
  score: number;
};

function rankBreakdown(rank: number | undefined): JsonObject {
  return rank === undefined
    ? { rank: null, contribution: 0 }
    : { rank: rank + 1, contribution: reciprocalRankScore(rank) };
}

/**
 * Reciprocal-rank fusion, as the API's product query does: each retriever adds
 * 1 / (k + rank), so ranks are compared instead of unrelated score scales.
 */
export function combineHybridResults(
  ftsResults: JsonObject[],
  semanticResults: JsonObject[],
  limit: number,
  explainScore = false,
  matchQuery?: SearchMatchQuery,
): JsonObject[] {
  const byId = new Map<string, FusedRow>();
  for (const [rank, row] of ftsResults.entries()) {
    byId.set(rowId(row), {
      row,
      ftsRank: rank,
      score: reciprocalRankScore(rank),
    });
  }
  for (const [rank, row] of semanticResults.entries()) {
    const existing = byId.get(rowId(row));
    byId.set(rowId(row), {
      row: existing?.row ?? row,
      ftsRank: existing?.ftsRank,
      semanticRank: rank,
      score: (existing?.score ?? 0) + reciprocalRankScore(rank),
    });
  }
  const semanticById = new Map(
    semanticResults.map((row) => [rowId(row), row] as const),
  );
  const combined = [...byId.entries()]
    .sort(
      ([leftId, left], [rightId, right]) =>
        right.score - left.score || Number(leftId) - Number(rightId),
    )
    .map(([id, fused]) => {
      const ftsScore =
        fused.ftsRank === undefined ? 0 : Number(fused.row.score ?? 0);
      const row: JsonObject = {
        ...fused.row,
        score: fused.score,
        fts_score: Number(ftsScore.toFixed(3)),
        semantic_score: Number(
          Number(semanticById.get(id)?.semantic_score ?? 0).toFixed(6),
        ),
        hybrid_score: fused.score,
      };
      delete row["score_breakdown"];
      if (explainScore) {
        row.score_breakdown = {
          fts: rankBreakdown(fused.ftsRank),
          semantic: rankBreakdown(fused.semanticRank),
          total: fused.score,
        };
      }
      return row;
    });
  if (matchQuery === undefined) {
    return combined.slice(0, limit);
  }
  return orderRowsByMatchStrength(annotateMatches(combined, matchQuery)).slice(
    0,
    limit,
  );
}

export function sortByScoreThenRecency(rows: JsonObject[]): JsonObject[] {
  const indexed = rows.map((row, index) => ({
    index,
    row,
    score: Number(row.score ?? 0),
    updatedAt: sqliteDateToMs(stringValue(row.updated_at)) ?? 0,
  }));
  indexed.sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score;
    }
    if (right.updatedAt !== left.updatedAt) {
      return right.updatedAt - left.updatedAt;
    }
    return left.index - right.index;
  });
  return indexed.map((entry) => entry.row);
}

export function parseCommonFilters(flags: CommandFlags): CommonFilters {
  return {
    tag: getFlagValue(flags, "--tags"),
    memoryType: requireMemoryType(flags),
    certainty: requireCertainty(flags),
    status: requireStatus(flags),
    includeDeprecated: hasFlag(flags, "--include-deprecated"),
  };
}

export type { OutputMode } from "./runtime/output";
export {
  hasMinimalOutput,
  minimalResultSummary,
  parseOutputMode,
  printBriefLines,
  queryEmptyResultPayload,
} from "./runtime/output";

function appendCertaintyFilter(
  clauses: string[],
  params: (string | number)[],
  certainty: Certainty,
  prefix: string,
) {
  clauses.push(`${prefix}certainty = ?`);
  params.push(certainty);
}

function appendStatusFilter(
  clauses: string[],
  params: (string | number)[],
  filters: CommonFilters,
  prefix: string,
  defaultActiveOnly: boolean,
) {
  if (filters.status) {
    clauses.push(`${prefix}status = ?`);
    params.push(filters.status);
    return;
  }
  if (defaultActiveOnly && !filters.includeDeprecated) {
    clauses.push(`${prefix}status = 'active'`);
  }
}

/** SQL for the repositories a read covers: one, or the list given to --repo. */
export function repositoryClause(prefix = "") {
  const params = readRepositories();
  return {
    sql:
      params.length === 1
        ? `${prefix}repository = ?`
        : `${prefix}repository IN (${params.map(() => "?").join(", ")})`,
    params,
  };
}

export function applySqlFilters(
  clauses: string[],
  params: (string | number)[],
  filters: CommonFilters,
  options: {
    defaultActiveOnly?: boolean;
    columnPrefix?: string;
    /** Searches leave expired status memories out unless they ask for status. */
    hideExpiredStatus?: boolean;
  } = {},
) {
  const prefix = options.columnPrefix ?? "";
  const repositories = repositoryClause(prefix);
  clauses.push(repositories.sql);
  params.push(...repositories.params);
  if (options.hideExpiredStatus && filters.memoryType !== "status") {
    clauses.push(`NOT ${expiredStatusSql(prefix)}`);
  }
  if (filters.tag) {
    clauses.push(`${prefix}tags LIKE ?`);
    params.push(`%${filters.tag}%`);
  }
  if (filters.memoryType) {
    clauses.push(`${prefix}memory_type = ?`);
    params.push(filters.memoryType);
  }
  if (filters.certainty) {
    appendCertaintyFilter(clauses, params, filters.certainty, prefix);
  }
  appendStatusFilter(
    clauses,
    params,
    filters,
    prefix,
    options.defaultActiveOnly ?? true,
  );
}

export function getMemoryById(
  database: MemoryDatabaseApi,
  id: number,
): Effect.Effect<JsonObject | null, MemoryDatabaseError> {
  const repositories = repositoryClause();
  return database
    .get(`SELECT * FROM memories WHERE ${repositories.sql} AND id = ?`, [
      ...repositories.params,
      id,
    ])
    .pipe(Effect.map((row) => (row ? normalizeSqliteRow(row) : null)));
}

/** The active memories that best match a topic query, strongest first. */
export function findMemoryMatches(
  database: MemoryDatabaseApi,
  query: string,
  limit = 3,
  memoryType?: string,
): Effect.Effect<JsonObject[], MemoryDatabaseError> {
  const terms = extractTerms(query);
  const ftsQuery = buildFtsQuery(terms);
  if (!ftsQuery) {
    return Effect.succeed([]);
  }
  return database
    .all(
      `SELECT m.*, bm25(memories_fts) AS fts_rank
       FROM memories m
       JOIN memories_fts ON m.id = memories_fts.rowid
       WHERE memories_fts MATCH ?
         AND m.repository = ?
         AND m.status = 'active'${memoryType === undefined ? "" : " AND m.memory_type = ?"}
       ORDER BY bm25(memories_fts)
       LIMIT 5`,
      [
        ftsQuery,
        repositoryForCurrentDirectory(),
        ...(memoryType === undefined ? [] : [memoryType]),
      ],
    )
    .pipe(
      Effect.map((rows) => scoreRowsWithDetails(rows, terms).slice(0, limit)),
    );
}

export function findMemoryByMatch(
  database: MemoryDatabaseApi,
  query: string,
): Effect.Effect<JsonObject | null, MemoryDatabaseError> {
  return findMemoryMatches(database, query, 1).pipe(
    Effect.map((rows) => rows[0] ?? null),
  );
}

/**
 * Active memories nearest to a prospective one, strongest first, and
 * `seenId`, the newest memory id in the same snapshot, so the insert can
 * refuse when a memory joined the repository after it
 * (noMemoryAddedSinceCondition).
 */
export function detectPotentialConflicts(
  database: MemoryDatabaseApi,
  payload: { content: string; tags?: string; context?: string },
  options: { excludeId?: number; limit?: number } = {},
): Effect.Effect<
  { seenId: number; neighbours: JsonObject[] },
  MemoryDatabaseError
> {
  const terms = extractTerms(
    [payload.content, payload.tags ?? "", payload.context ?? ""].join(" "),
  );
  const ftsQuery = buildFtsQuery(terms);
  if (!ftsQuery) {
    return database.get(NEWEST_MEMORY_ID_SQL).pipe(
      Effect.map((row) => ({
        seenId: jsonNumber(jsonObject(row)?.id) ?? 0,
        neighbours: [],
      })),
    );
  }

  const clauses = [
    "memories_fts MATCH ?",
    "m.repository = ?",
    "m.status = 'active'",
  ];
  const params: (string | number)[] = [
    ftsQuery,
    repositoryForCurrentDirectory(),
  ];
  if (options.excludeId !== undefined) {
    clauses.push("m.id != ?");
    params.push(options.excludeId);
  }

  return database
    .all(
      withNewestMemoryId(`SELECT m.*, bm25(memories_fts) AS fts_rank
       FROM memories m
       JOIN memories_fts ON m.id = memories_fts.rowid
       WHERE ${clauses.join(" AND ")}
       ORDER BY bm25(memories_fts)
       LIMIT ${Number(options.limit ?? 5)}`),
      params,
    )
    .pipe(
      Effect.map((rows) => {
        const found = rows.map((row) => {
          const { newest_id, ...neighbour } = jsonObject(row) ?? {};
          return { newest_id, neighbour };
        });
        return {
          seenId: jsonNumber(found[0]?.newest_id) ?? 0,
          // Identifiers make a record that names the same path or symbol a strong match.
          neighbours: scoreRowsWithDetails(
            found
              .map(({ neighbour }) => neighbour)
              .filter((neighbour) => neighbour.id !== null),
            terms,
            { identifiers: extractQueryIdentifiers(payload.content) },
          ),
        };
      }),
    );
}

/** A changed or retired memory, with the part of its text that no longer holds. */
export type ReviewPremise = {
  readonly id: number;
  readonly memoryType: string;
  /** The whole content when it is retired; the removed or rewritten part when updated. */
  readonly text: string;
};

/**
 * Active records that may rely on a changed or retired premise: they cite it
 * by id, or share a name with its text that few other records carry. Each
 * row carries shared_identifiers and cites.
 */
export function findReviewCandidates(
  database: MemoryDatabaseApi,
  premises: readonly ReviewPremise[],
  alsoExclude: number[] = [],
): Effect.Effect<JsonObject[], MemoryDatabaseError> {
  const repository = repositoryForCurrentDirectory();
  // An update that only adds withdraws nothing a record could rely on.
  const durable = premises.filter(
    (premise) =>
      premise.text.trim() !== "" &&
      isMemoryType(premise.memoryType) &&
      reviewsDependents(premise.memoryType),
  );
  return Effect.forEach(durable, (premise) =>
    Effect.gen(function* () {
      const names = reviewNames(premise.text);
      const holderQuery = nameHoldersQuery({
        repository,
        excludeId: premise.id,
        names,
      });
      const holders = nameHoldersFromRows(
        names.length === 0
          ? []
          : (yield* database.all(holderQuery.sql, holderQuery.params)).map(
              toContractValue,
            ),
      );
      const rowQuery = reviewCandidateRowsQuery({
        repository,
        premiseId: premise.id,
        holders,
      });
      const rows = yield* database.all(rowQuery.sql, rowQuery.params);
      return {
        id: premise.id,
        holders,
        rows: rows.map((row) => {
          const normalized = normalizeSqliteRow(row);
          return {
            id: Number(normalized.id),
            content: stringValue(normalized.content),
            normalized,
          };
        }),
      };
    }),
  ).pipe(
    Effect.map((groups) =>
      selectReviewCandidates(
        groups,
        new Set([...premises.map((premise) => premise.id), ...alsoExclude]),
      ).map((candidate) => ({
        ...candidate.row.normalized,
        shared_identifiers: candidate.shared_identifiers,
        cites: candidate.cites,
      })),
    ),
  );
}

/** What a database holds for the targeted repository when that is nothing. */
export type UnknownRepository = {
  readonly repository: string;
  /** Repositories that do have memories, most similar slugs first. */
  readonly others: string[];
};

/** Undefined when the targeted repository has memories. */
export function findUnknownRepository(
  database: MemoryDatabaseApi,
): Effect.Effect<UnknownRepository | undefined, MemoryDatabaseError> {
  const repository = repositoryForCurrentDirectory();
  return Effect.gen(function* () {
    const found = yield* database.get(
      "SELECT 1 AS found FROM memories WHERE repository = ? LIMIT 1",
      [repository],
    );
    if (found) {
      return undefined;
    }
    const rows = yield* database.all(
      "SELECT repository FROM memories GROUP BY repository ORDER BY repository",
    );
    const known = rows.map((row) => stringValue(jsonObject(row)?.repository));
    return { repository, others: similarRepositories(repository, known) };
  });
}

const OTHER_REPOSITORIES_SHOWN = 12;

/** "Repositories with memories: a, b." or "" when the database is empty. */
function otherRepositoriesText(unknown: UnknownRepository): string {
  if (unknown.others.length === 0) {
    return "";
  }
  const shown = unknown.others.slice(0, OTHER_REPOSITORIES_SHOWN);
  const more = unknown.others.length - shown.length;
  return ` Repositories with memories: ${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""}.`;
}

/**
 * `repositories` for a read across several. A slug without memories adds
 * nothing to the results, so it is named in `warning` and on stderr.
 */
function listScope(
  database: MemoryDatabaseApi,
  repositories: string[],
): Effect.Effect<JsonObject, MemoryDatabaseError> {
  return database
    .all(
      `SELECT repository FROM memories WHERE repository IN (${repositories.map(() => "?").join(", ")}) GROUP BY repository`,
      repositories,
    )
    .pipe(
      Effect.map((rows) => {
        const known = new Set(
          rows.map((row) => stringValue(jsonObject(row)?.repository)),
        );
        const empty = repositories.filter((slug) => !known.has(slug));
        if (empty.length === 0) {
          return { repositories };
        }
        const warning = `No memories in: ${empty.join(", ")}. 'machine-memory repo list' shows the repositories that have memories.`;
        warnOnStderr(warning);
        return { repositories, warning };
      }),
    );
}

/**
 * `repository` for a read's output. When the read found nothing because the
 * repository holds no memories at all, adds `warning` and repeats it on stderr:
 * a wrong slug otherwise looks like "nothing is known about this".
 */
export function readScope(
  database: MemoryDatabaseApi,
  found: number,
): Effect.Effect<JsonObject, MemoryDatabaseError> {
  const repositories = readRepositories();
  if (repositories.length > 1) {
    return listScope(database, repositories);
  }
  const scope: JsonObject = { repository: repositoryForCurrentDirectory() };
  if (found > 0) {
    return Effect.succeed(scope);
  }
  return findUnknownRepository(database).pipe(
    Effect.map((unknown) => {
      if (unknown === undefined) {
        return scope;
      }
      const warning = `Repository '${unknown.repository}' has no memories.${otherRepositoriesText(unknown)}${unknown.others.length > 0 ? " Pass --repo <slug> to read one of them." : ""}`;
      warnOnStderr(warning);
      return { ...scope, warning };
    }),
  );
}

/**
 * Ids are unique across repositories, so an id missing from the targeted one
 * may sit in another. Returns `{ id, repository }` for each id that does, and
 * says so on stderr.
 */
export function findElsewhere(
  database: MemoryDatabaseApi,
  missingIds: number[],
): Effect.Effect<JsonObject[], MemoryDatabaseError> {
  if (missingIds.length === 0) {
    return Effect.succeed([]);
  }
  return database
    .all(
      `SELECT id, repository FROM memories WHERE id IN (${missingIds.map(() => "?").join(", ")}) ORDER BY id`,
      missingIds,
    )
    .pipe(
      Effect.map((rows) => {
        const elsewhere = rows.flatMap((row) => {
          const found = jsonObject(row);
          return found
            ? [
                {
                  id: Number(found.id),
                  repository: stringValue(found.repository),
                },
              ]
            : [];
        });
        for (const entry of elsewhere) {
          warnOnStderr(
            `Memory ${entry.id} is not in repository '${repositoryForCurrentDirectory()}'; it belongs to '${entry.repository}'. Pass --repo ${entry.repository} to use it.`,
          );
        }
        return elsewhere;
      }),
    );
}

/**
 * A mistyped --repo, or a checkout whose remote maps to an unexpected slug,
 * would silently start a new namespace beside the intended one. Creating
 * records in a repository without memories therefore requires
 * --allow-new-repo, unless the database is empty and there is nothing to confuse it with.
 */
export function assertWritableRepository(
  database: MemoryDatabaseApi,
  command: string,
): Effect.Effect<void, MemoryDatabaseError | CommandError> {
  if (allowsNewRepository()) {
    return Effect.void;
  }
  return findUnknownRepository(database).pipe(
    Effect.flatMap((unknown) =>
      unknown === undefined || unknown.others.length === 0
        ? Effect.void
        : Effect.fail(
            commandError(
              command,
              `Repository '${unknown.repository}' has no memories.${otherRepositoriesText(unknown)} Pass --repo <slug> to write to one of them, or --allow-new-repo to start '${unknown.repository}'.`,
            ),
          ),
    ),
  );
}

export function collectDirectoriesEffect(
  rootPath: string,
  fileSystem: FileSystem,
): Effect.Effect<string[], CommandError> {
  const directories: string[] = [];
  const ignoreNames = new Set([
    ".git",
    ".agents",
    "node_modules",
    "dist",
    ".next",
    ".turbo",
    ".idea",
    ".vscode",
  ]);

  return Effect.gen(function* () {
    const walk = (current: string): Effect.Effect<void, unknown> =>
      Effect.gen(function* () {
        const entries = yield* fileSystem.readDirectory(current);
        for (const name of entries) {
          if (ignoreNames.has(name) || name.startsWith(".")) {
            continue;
          }
          const child = resolve(current, name);
          const info = yield* fileSystem.stat(child);
          if (info.type !== "Directory") {
            continue;
          }
          const rel = relative(rootPath, child).split(sep).join("/");
          directories.push(`${rel}/`);
          yield* walk(child);
        }
      });
    if (
      (yield* fileSystem.exists(rootPath)) &&
      (yield* fileSystem.stat(rootPath)).type === "Directory"
    ) {
      yield* walk(rootPath);
    }
    directories.sort();
    return directories;
  }).pipe(
    Effect.mapError((cause) =>
      Schema.is(CommandError)(cause)
        ? cause
        : new CommandError({
            message: "Unable to inspect project directories.",
            command: "coverage",
            cause,
          }),
    ),
  );
}

function uniquePreserveOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    unique.push(value);
  }
  return unique;
}

function parseFileList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => normalizeSuggestPath(item))
    .filter(Boolean);
}

function parseFileListJson(raw: string): string[] {
  try {
    const parsed = jsonStringArray(parseJson(raw));
    if (parsed === undefined) {
      throw new Error("Expected JSON string array");
    }
    return parsed.map((item) => normalizeSuggestPath(item)).filter(Boolean);
  } catch {
    usageError(
      'Invalid --files-json value. Provide a JSON array of paths, e.g. --files-json \'["src/a.ts","src/b.ts"]\'.',
    );
  }
}

export function parseSuggestFiles(flags: CommandFlags): string[] {
  const filesRaw = getFlagValue(flags, "--files");
  const filesJsonRaw = getFlagValue(flags, "--files-json");
  if (!filesRaw && !filesJsonRaw) {
    usageError(
      'Usage: suggest --files "src/auth/jwt.ts,src/middleware/session.ts" OR --files-json \'["src/auth/jwt.ts","src/middleware/session.ts"]\'',
    );
  }
  if (filesRaw && filesJsonRaw) {
    usageError("Use either --files or --files-json, not both.");
  }
  const parsed = filesJsonRaw
    ? parseFileListJson(filesJsonRaw)
    : parseFileList(filesRaw ?? "");
  return uniquePreserveOrder(parsed);
}

export function parseIdSpec(raw: string): number[] {
  const values = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (values.length === 0) {
    usageError(`Invalid id: ${raw}`);
  }
  const parsed = values.map(Number);
  if (parsed.some((id) => !Number.isInteger(id) || id <= 0)) {
    usageError(`Invalid id list: ${raw}`);
  }
  return uniqueLowerPreserveOrder(parsed.map(String)).map(Number);
}

export function queryNeighborhoodMatches(
  database: MemoryDatabaseApi,
  neighborhood: FileNeighborhood,
  filters: CommonFilters,
  limit = SUGGEST_NEIGHBORHOOD_LIMIT,
): Effect.Effect<JsonObject[], MemoryDatabaseError> {
  const orClauses: string[] = [];
  const params: (string | number)[] = [];

  for (const tagHint of neighborhood.tagHints.slice(0, 10)) {
    orClauses.push("INSTR(LOWER(m.tags), ?) > 0");
    params.push(tagHint.toLowerCase());
  }
  for (const pathHint of neighborhood.pathHints.slice(0, 10)) {
    const lowered = pathHint.toLowerCase();
    orClauses.push("INSTR(LOWER(m.content), ?) > 0");
    params.push(lowered);
    orClauses.push("INSTR(LOWER(m.context), ?) > 0");
    params.push(lowered);
    orClauses.push("INSTR(LOWER(m.refs), ?) > 0");
    params.push(lowered);
  }
  if (orClauses.length === 0) {
    return Effect.succeed([]);
  }

  const clauses = [`(${orClauses.join(" OR ")})`];
  applySqlFilters(clauses, params, filters, {
    defaultActiveOnly: true,
    columnPrefix: "m.",
    hideExpiredStatus: true,
  });
  return database
    .all(
      `SELECT m.*, 0 AS fts_rank
       FROM memories m
       WHERE ${clauses.join(" AND ")}
       ORDER BY m.updated_at DESC, m.id DESC
       LIMIT ${limit}`,
      params,
    )
    .pipe(Effect.map((rows) => scoreRowsWithDetails(rows, neighborhood.terms)));
}

/** Wraps contract's suggest merge; a boosted row's score breakdown no longer adds up. */
export function mergeSuggestionResults(
  primary: JsonObject[],
  secondary: JsonObject[],
): JsonObject[] {
  const scored = (rows: JsonObject[]) =>
    rows.map((row) => ({
      id: Number(row.id),
      score: Number(row.score ?? 0),
      row,
    }));
  return mergeSuggestCandidates(scored(primary), scored(secondary)).map(
    ({ score, row }) => {
      if (score === Number(row.score ?? 0)) {
        return row;
      }
      const merged: JsonObject = { ...row, score };
      delete merged.score_breakdown;
      return merged;
    },
  );
}

export function findStatusCascadeCandidates(
  database: MemoryDatabaseApi,
  tags: string,
  excludeId: number,
): Effect.Effect<JsonObject[], MemoryDatabaseError> {
  const tagSet = new Set(parseTags(tags).map((tag) => tag.toLowerCase()));
  if (tagSet.size === 0) {
    return Effect.succeed([]);
  }
  return database
    .all(
      `SELECT * FROM memories
       WHERE repository = ?
         AND status = 'active'
         AND memory_type = 'status'
         AND id != ?
       ORDER BY updated_at DESC, id DESC`,
      [repositoryForCurrentDirectory(), excludeId],
    )
    .pipe(
      Effect.map((rows) =>
        rows
          .map((row) => normalizeSqliteRow(row))
          .filter((row) => {
            const memoryTags = parseTags(stringValue(row.tags)).map((tag) =>
              tag.toLowerCase(),
            );
            return memoryTags.some((tag) => tagSet.has(tag));
          }),
      ),
    );
}

export function parseSinceDate(flags: CommandFlags): string | undefined {
  const value = getFlagValue(flags, "--since");
  if (value === undefined) {
    return undefined;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    usageError(`Invalid --since date: ${value}`);
  }
  return value;
}
