import {
  expiredStatusSql,
  normalizeRefs,
  SUGGEST_NEIGHBORHOOD_LIMIT,
} from "@machine-memory/contract";
import type {
  Certainty,
  EvidenceKind,
  MemoryStatus,
  MemoryType,
} from "@machine-memory/contract";

export type ProductFilters = {
  readonly status?: string;
  readonly memory_type?: string;
  readonly certainty?: string;
  readonly tags?: string;
};

export type VectorFilter = {
  status?: string;
  memory_type?: string;
  certainty?: string;
};

function isFilterValue(value: string | undefined): value is string {
  return value !== undefined && value.trim().length > 0;
}

/** Vectorize metadata filter; blank values mean no filter. */
export function vectorFilter(filters: ProductFilters): VectorFilter {
  const filter: VectorFilter = {};
  if (isFilterValue(filters.status)) {
    filter.status = filters.status;
  }
  if (isFilterValue(filters.memory_type)) {
    filter.memory_type = filters.memory_type;
  }
  if (isFilterValue(filters.certainty)) {
    filter.certainty = filters.certainty;
  }
  return filter;
}

export type ProductQuery = {
  readonly sql: string;
  readonly params: (string | number | null)[];
};

export function filterClauses(
  filters: ProductFilters,
  prefix: string,
): ProductQuery {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (filters.status !== undefined) {
    clauses.push(`${prefix}status = ?`);
    params.push(filters.status);
  }
  if (filters.memory_type !== undefined) {
    clauses.push(`${prefix}memory_type = ?`);
    params.push(filters.memory_type);
  }
  if (filters.certainty !== undefined) {
    clauses.push(`${prefix}certainty = ?`);
    params.push(filters.certainty);
  }
  if (filters.tags !== undefined) {
    clauses.push(`INSTR(LOWER(COALESCE(${prefix}tags, '')), LOWER(?)) > 0`);
    params.push(filters.tags);
  }
  return { sql: clauses.join(" AND "), params };
}

export function listSelect(
  repository: string,
  filters: ProductFilters,
  limit: number,
  offset: number,
): ProductQuery {
  const base: ProductQuery = { sql: "repository = ?", params: [repository] };
  const extra = filterClauses(filters, "");
  const where =
    extra.sql.length > 0 ? `${base.sql} AND ${extra.sql}` : base.sql;
  return {
    sql: `SELECT * FROM memories WHERE ${where} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`,
    params: [...base.params, ...extra.params, limit, offset],
  };
}

export function listCountSelect(
  repository: string,
  filters: ProductFilters,
): ProductQuery {
  const extra = filterClauses(filters, "");
  const where =
    extra.sql.length > 0 ? `repository = ? AND ${extra.sql}` : "repository = ?";
  return {
    sql: `SELECT COUNT(*) AS total_count FROM memories WHERE ${where}`,
    params: [repository, ...extra.params],
  };
}

/** Searches leave expired status memories out unless they ask for status. */
function searchableSql(filters: ProductFilters): string {
  return filters.memory_type === "status"
    ? ""
    : ` AND NOT ${expiredStatusSql("m.")}`;
}

export function ftsSelect(
  ftsQuery: string,
  repository: string,
  filters: ProductFilters,
  limit: number,
  /** True for a search; writes look for their target among every memory. */
  hideExpiredStatus = false,
): ProductQuery {
  const extra = filterClauses(filters, "m.");
  const base = `memories_fts MATCH ? AND m.repository = ?${hideExpiredStatus ? searchableSql(filters) : ""}`;
  const where = extra.sql.length > 0 ? `${base} AND ${extra.sql}` : base;
  return {
    sql: `SELECT m.*, bm25(memories_fts) AS fts_rank FROM memories m JOIN memories_fts ON m.id = memories_fts.rowid WHERE ${where} ORDER BY bm25(memories_fts) LIMIT ?`,
    params: [ftsQuery, repository, ...extra.params, limit],
  };
}

export function rowByIdSelect(repository: string, id: number): ProductQuery {
  return {
    sql: `SELECT * FROM memories WHERE repository = ? AND id = ?`,
    params: [repository, id],
  };
}

export function historySelect(
  repository: string,
  memoryId: number,
  limit: number,
  offset: number,
): ProductQuery {
  return {
    sql: `SELECT * FROM memory_history WHERE repository = ? AND memory_id = ? ORDER BY revision_id DESC LIMIT ? OFFSET ?`,
    params: [repository, memoryId, limit, offset],
  };
}

export function historyCountSelect(
  repository: string,
  memoryId: number,
): ProductQuery {
  return {
    sql: `SELECT COUNT(*) AS total_count FROM memory_history WHERE repository = ? AND memory_id = ?`,
    params: [repository, memoryId],
  };
}

export function repositoryStatsSelect(
  limit: number,
  offset: number,
): ProductQuery {
  return {
    sql: `SELECT repository, COUNT(*) AS total, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active, SUM(CASE WHEN status = 'deprecated' THEN 1 ELSE 0 END) AS deprecated, SUM(CASE WHEN status = 'superseded_by' THEN 1 ELSE 0 END) AS superseded FROM memories GROUP BY repository ORDER BY repository LIMIT ? OFFSET ?`,
    params: [limit, offset],
  };
}

export const REPOSITORY_COUNT_SQL =
  "SELECT COUNT(DISTINCT repository) AS total_count FROM memories";

export type NeighborhoodInput = {
  readonly repository: string;
  readonly filters: ProductFilters;
  readonly tagHints: string[];
  readonly pathHints: string[];
};

export function neighborhoodSelect(
  input: NeighborhoodInput,
): ProductQuery | undefined {
  const orClauses: string[] = [];
  const orParams: (string | number)[] = [];
  for (const tagHint of input.tagHints.slice(0, 10)) {
    orClauses.push("INSTR(LOWER(m.tags), ?) > 0");
    orParams.push(tagHint.toLowerCase());
  }
  for (const pathHint of input.pathHints.slice(0, 10)) {
    const lowered = pathHint.toLowerCase();
    orClauses.push("INSTR(LOWER(m.content), ?) > 0");
    orParams.push(lowered);
    orClauses.push("INSTR(LOWER(m.context), ?) > 0");
    orParams.push(lowered);
    orClauses.push("INSTR(LOWER(m.refs), ?) > 0");
    orParams.push(lowered);
  }
  if (orClauses.length === 0) {
    return undefined;
  }
  return neighborhoodWhere(input, orClauses, orParams);
}

function neighborhoodWhere(
  input: NeighborhoodInput,
  orClauses: string[],
  orParams: (string | number)[],
): ProductQuery {
  const clauses = [
    `(${orClauses.join(" OR ")})`,
    `m.repository = ?${searchableSql(input.filters)}`,
  ];
  const params: (string | number)[] = [...orParams, input.repository];
  const extra = filterClauses(input.filters, "m.");
  const where =
    extra.sql.length > 0
      ? [...clauses, extra.sql].join(" AND ")
      : clauses.join(" AND ");
  return {
    sql: `SELECT m.*, 0 AS fts_rank FROM memories m WHERE ${where} ORDER BY m.updated_at DESC, m.id DESC LIMIT ${SUGGEST_NEIGHBORHOOD_LIMIT}`,
    params: [...params, ...extra.params],
  };
}

export type InsertInput = {
  readonly repository: string;
  readonly content: string;
  readonly tags: string;
  readonly context: string;
  readonly memory_type: MemoryType;
  readonly status: MemoryStatus;
  readonly certainty: Certainty;
  readonly evidence?: readonly EvidenceKind[];
  readonly validation_gaps?: readonly string[];
  readonly refs?: readonly string[];
  readonly expires_after_days: number | null;
  readonly source_agent?: string;
};

/** The writer recorded when a request names none. */
export function writerOf(sourceAgent: string | undefined): string {
  return sourceAgent?.trim() || "api";
}

export function insertParams(input: InsertInput): (string | number | null)[] {
  return [
    input.repository,
    input.content,
    input.tags,
    input.context,
    input.memory_type,
    input.status,
    writerOf(input.source_agent),
    writerOf(input.source_agent),
    input.certainty,
    JSON.stringify(normalizeRefs(input.refs ?? [])),
    input.expires_after_days,
    JSON.stringify(input.evidence ?? []),
    JSON.stringify(input.validation_gaps ?? []),
  ];
}

/** INSERT ... SELECT, so a caller can append a WHERE condition the insert must meet. */
export const INSERT_SQL = `INSERT INTO memories (repository, content, tags, context, memory_type, status, superseded_by, source_agent, last_updated_by, update_count, certainty, refs, expires_after_days, evidence, validation_gaps, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, ?, ?, ?, ?, ?, datetime('now'), datetime('now')`;

export type UpdateFields = {
  readonly content?: string;
  readonly tags?: string;
  readonly context?: string;
  readonly memory_type?: string;
  readonly certainty?: string;
  readonly evidence?: readonly EvidenceKind[];
  readonly validation_gaps?: readonly string[];
  readonly refs?: readonly string[];
  readonly status?: string;
  readonly expires_after_days?: number | null;
  readonly superseded_by?: number;
  /** Who is writing; stored as last_updated_by. */
  readonly source_agent?: string;
};

export function updateSets(fields: UpdateFields): ProductQuery | undefined {
  const sets: string[] = [];
  const params: (string | number | null)[] = [];
  if (fields.content !== undefined) {
    sets.push("content = ?");
    params.push(fields.content);
  }
  if (fields.tags !== undefined) {
    sets.push("tags = ?");
    params.push(fields.tags);
  }
  if (fields.context !== undefined) {
    sets.push("context = ?");
    params.push(fields.context);
  }
  if (fields.memory_type !== undefined) {
    sets.push("memory_type = ?");
    params.push(fields.memory_type);
  }
  if (fields.certainty !== undefined) {
    sets.push("certainty = ?");
    params.push(fields.certainty);
  }
  appendEvidenceSets(sets, params, fields);
  return finishUpdateSets(sets, params, fields);
}

function appendEvidenceSets(
  sets: string[],
  params: (string | number | null)[],
  fields: UpdateFields,
): void {
  if (fields.evidence !== undefined) {
    sets.push("evidence = ?");
    params.push(JSON.stringify(fields.evidence));
  }
  if (fields.validation_gaps !== undefined) {
    sets.push("validation_gaps = ?");
    params.push(JSON.stringify(fields.validation_gaps));
  }
  if (fields.refs !== undefined) {
    sets.push("refs = ?");
    params.push(JSON.stringify(normalizeRefs(fields.refs)));
  }
}

function finishUpdateSets(
  sets: string[],
  params: (string | number | null)[],
  fields: UpdateFields,
): { sql: string; params: (string | number | null)[] } | undefined {
  if (fields.status !== undefined) {
    sets.push("status = ?");
    params.push(fields.status);
  }
  if (fields.expires_after_days !== undefined) {
    sets.push("expires_after_days = ?");
    params.push(fields.expires_after_days);
  }
  if (fields.superseded_by !== undefined) {
    sets.push("superseded_by = ?");
    params.push(fields.superseded_by);
  }
  if (sets.length === 0) {
    return undefined;
  }
  sets.push("last_updated_by = ?");
  params.push(writerOf(fields.source_agent));
  sets.push(
    "updated_at = datetime('now')",
    "update_count = COALESCE(update_count, 0) + 1",
  );
  return { sql: sets.join(", "), params };
}
