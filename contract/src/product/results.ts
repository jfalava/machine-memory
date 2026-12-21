import { Schema } from "effect";

import { okResponseSchema } from "../api/responses";
import { EmbeddingSizeReportSchema } from "../embedding";
import {
  MemoryRowSchema,
  MemorySummarySchema,
  MemoryTypeSchema,
  MemoryStatusSchema,
} from "../entities";
import { IndexStatusSchema } from "../index-status";
import { PathTagMappingSchema, PathTagMatchSchema } from "../path-tags";
import { DroppedDetailsSchema } from "../reconcile";
import { MatchStrengthSchema } from "../search";

export const FactCheckResultSchema = Schema.Struct({
  similarity: Schema.Finite,
  conflict: Schema.Boolean,
  added_terms: Schema.Array(Schema.String),
  removed_terms: Schema.Array(Schema.String),
});
export type FactCheckResult = typeof FactCheckResultSchema.Type;

export const ScoredMemoryRowSchema = Schema.Struct({
  ...MemorySummarySchema.fields,
  score: Schema.Finite.annotateKey({
    description:
      "Ranks results within this response only; do not compare it across calls.",
  }),
  match_strength: MatchStrengthSchema.annotateKey({
    description:
      "Absolute relevance: strong, weak or none. Comparable across calls, unlike score.",
  }),
  term_coverage: Schema.Finite.annotateKey({
    description: "Share of the query terms the memory holds, 0 to 1.",
  }),
  exact_matches: Schema.Array(Schema.String).annotateKey({
    description:
      "Query identifiers, such as paths, that the memory names exactly.",
  }),
  matched_terms: Schema.Array(Schema.String),
  matched_in: Schema.Array(Schema.String).annotateKey({
    description: "Fields of the memory that hold the matched terms.",
  }),
});
export type ScoredMemoryRow = typeof ScoredMemoryRowSchema.Type;

/** An active record that may rely on a changed or retired memory. */
export const ReviewCandidateRowSchema = Schema.Struct({
  ...MemorySummarySchema.fields,
  shared_identifiers: Schema.Array(Schema.String).annotateKey({
    description:
      "Names of the changed text this record also mentions and few others do.",
  }),
  cites: Schema.Boolean.annotateKey({
    description: "True when the record refers to the changed memory by id.",
  }),
});
export type ReviewCandidateRow = typeof ReviewCandidateRowSchema.Type;

export const UpsertMatchInfoSchema = Schema.Struct({
  id: Schema.Int,
  rank_score: Schema.Finite.annotateKey({
    description: "Search rank of the record for the upsert query, 0 to 100.",
  }),
  text_overlap: Schema.Finite.annotateKey({
    description:
      "Share of terms the record and the new content have in common, 0 to 1.",
  }),
  memory_type: MemoryTypeSchema,
  status: MemoryStatusSchema,
  content_head: Schema.String,
  shared_identifiers: Schema.Array(Schema.String).annotateKey({
    description:
      "Paths, flags and symbols both the record and the new content mention.",
  }),
});
export type UpsertMatchInfo = typeof UpsertMatchInfoSchema.Type;

/** Echo of an update-by-match resolution (query that resolved + hit id/score). */
export const MatchedUpdateTargetSchema = Schema.Struct({
  query: Schema.String,
  id: Schema.Int,
  score: Schema.Finite,
});
export type MatchedUpdateTarget = typeof MatchedUpdateTargetSchema.Type;

export const MemoryWriteResultSchema = Schema.Struct({
  mode: Schema.optionalKey(Schema.String),
  written_to: Schema.String.annotateKey({
    description: "The repository the write went to.",
  }),
  id: Schema.Int,
  memory: MemoryRowSchema,
  size: Schema.optionalKey(EmbeddingSizeReportSchema),
  upsert_match: Schema.optionalKey(UpsertMatchInfoSchema),
  matched: Schema.optionalKey(MatchedUpdateTargetSchema).annotateKey({
    description:
      "For an update by match: the query, and the id and score it resolved to.",
  }),
  related: Schema.optionalKey(Schema.Array(ScoredMemoryRowSchema)).annotateKey({
    description:
      "Active records that strongly match the new content: neighbours, not contradictions.",
  }),
  path_tag_matches: Schema.optionalKey(
    Schema.Array(PathTagMatchSchema),
  ).annotateKey({
    description:
      "For an add with paths: each tag-map prefix that matched and its tags.",
  }),
  unmatched_paths: Schema.optionalKey(Schema.Array(Schema.String)).annotateKey({
    description:
      "For an add with paths: the paths no prefix matched, which added no tags.",
  }),
  dropped: Schema.optionalKey(DroppedDetailsSchema).annotateKey({
    description:
      "Paths, identifiers, and sentences the new content no longer carries. Restore any dropped by mistake.",
  }),
  review_candidates: Schema.optionalKey(
    Schema.Array(ReviewCandidateRowSchema),
  ).annotateKey({
    description:
      "Other active records that may rely on what the update removed or rewrote. Read each one; change it only when it relies on what changed.",
  }),
});
export type MemoryWriteResult = typeof MemoryWriteResultSchema.Type;

export const RepositoryStatsSchema = Schema.Struct({
  repository: Schema.String,
  total: Schema.Int,
  active: Schema.Int,
  deprecated: Schema.Int,
  superseded: Schema.Int,
});

export const ListRepositoriesResultSchema = Schema.Struct({
  repositories: Schema.Array(RepositoryStatsSchema),
  count: Schema.Int,
  total_count: Schema.Int,
  offset: Schema.Int,
  limit: Schema.Int,
  has_more: Schema.Boolean.annotateKey({
    description: "True when more rows match; call again with offset + count.",
  }),
});
export const ListRepositoriesSuccessSchema = okResponseSchema(
  ListRepositoriesResultSchema,
);

/**
 * Every read of memories answers in this order: `repository`, `count`, the
 * fields of that read, then `results`.
 */
export const MemoryGetResultSchema = Schema.Struct({
  repository: Schema.String,
  count: Schema.Int,
  missing_ids: Schema.optionalKey(Schema.Array(Schema.Int)).annotateKey({
    description: "Requested ids the repository does not hold.",
  }),
  found_elsewhere: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.Int, repository: Schema.String })),
  ).annotateKey({
    description:
      "Missing ids that another repository holds; ids are unique across repositories.",
  }),
  results: Schema.Array(MemoryRowSchema),
});
export type MemoryGetResult = typeof MemoryGetResultSchema.Type;
export const MemoryGetSuccessSchema = okResponseSchema(MemoryGetResultSchema);
export type MemoryGetSuccess = typeof MemoryGetSuccessSchema.Type;

export const MemoryHistoryEntrySchema = Schema.Struct({
  revision_id: Schema.Int,
  operation: Schema.String,
  snapshot_at: Schema.String,
  ...MemoryRowSchema.fields,
});
export type MemoryHistoryEntry = typeof MemoryHistoryEntrySchema.Type;

export const MemoryHistoryResultSchema = Schema.Struct({
  repository: Schema.String,
  id: Schema.Int,
  current_update_count: Schema.NullOr(Schema.Int).annotateKey({
    description:
      "The memory's update_count now; pass it to memory_restore as expected_update_count.",
  }),
  count: Schema.Int,
  total_count: Schema.Int,
  offset: Schema.Int,
  limit: Schema.Int,
  has_more: Schema.Boolean.annotateKey({
    description: "True when more rows match; call again with offset + count.",
  }),
  results: Schema.Array(MemoryHistoryEntrySchema),
});
export const MemoryHistorySuccessSchema = okResponseSchema(
  MemoryHistoryResultSchema,
);

export const MemoryListResultSchema = Schema.Struct({
  repository: Schema.String,
  count: Schema.Int,
  total_count: Schema.Int,
  offset: Schema.Int,
  limit: Schema.Int,
  has_more: Schema.Boolean.annotateKey({
    description: "True when more rows match; call again with offset + count.",
  }),
  results: Schema.Array(MemoryRowSchema),
});
export const MemoryListSuccessSchema = okResponseSchema(MemoryListResultSchema);

export const MemoryQueryResultSchema = Schema.Struct({
  repository: Schema.String,
  count: Schema.Int,
  no_strong_match: Schema.Boolean.annotateKey({
    description:
      "True when no result is strong; treat the results as loosely related candidates.",
  }),
  results: Schema.Array(ScoredMemoryRowSchema),
});
export const MemoryQuerySuccessSchema = okResponseSchema(
  MemoryQueryResultSchema,
);

export const MemorySuggestResultSchema = Schema.Struct({
  repository: Schema.String,
  count: Schema.Int,
  files: Schema.Array(Schema.String),
  generic_files: Schema.Array(Schema.String).annotateKey({
    description:
      "Manifests and lockfiles among the files; their names are not searched.",
  }),
  normalized_path_terms: Schema.Array(Schema.String),
  derived_terms: Schema.Array(Schema.String),
  neighborhood: Schema.Struct({
    tags: Schema.Array(Schema.String),
    paths: Schema.Array(Schema.String),
  }),
  no_strong_match: Schema.Boolean.annotateKey({
    description:
      "True when no result is strong; treat the results as loosely related candidates.",
  }),
  results: Schema.Array(ScoredMemoryRowSchema),
});
export const MemorySuggestSuccessSchema = okResponseSchema(
  MemorySuggestResultSchema,
);

export const MemoryVerifyResultSchema = Schema.Struct({
  id: Schema.Int,
  ok: Schema.Boolean,
  result: Schema.Literals(["consistent", "conflict"]),
  similarity: Schema.Finite,
  warning: Schema.optionalKey(Schema.String),
});
export const MemoryVerifySuccessSchema = okResponseSchema(
  MemoryVerifyResultSchema,
);

export const MemoryDiffResultSchema = Schema.Struct({
  id: Schema.Int,
  conflict: Schema.Boolean,
  similarity: Schema.Finite,
  added_terms: Schema.Array(Schema.String),
  removed_terms: Schema.Array(Schema.String),
  dropped: DroppedDetailsSchema,
});
export const MemoryDiffSuccessSchema = okResponseSchema(MemoryDiffResultSchema);

export const MemorySizeResultSchema = Schema.Struct({
  size: EmbeddingSizeReportSchema,
});
export const MemorySizeSuccessSchema = okResponseSchema(MemorySizeResultSchema);

export const MemoryDeleteResultSchema = Schema.Struct({
  deleted_from: Schema.String,
  id: Schema.Int,
  deleted: Schema.Boolean,
  existed: Schema.Boolean,
});
export const MemoryDeleteSuccessSchema = okResponseSchema(
  MemoryDeleteResultSchema,
);

export const MemoryDeleteManyResultSchema = Schema.Struct({
  deleted_from: Schema.String,
  requested_ids: Schema.Array(Schema.Int),
  deleted_ids: Schema.Array(Schema.Int),
  not_found: Schema.Array(Schema.Int),
  count: Schema.Int,
});
export const MemoryDeleteManySuccessSchema = okResponseSchema(
  MemoryDeleteManyResultSchema,
);

export const MemoryDeprecateResultSchema = Schema.Struct({
  written_to: Schema.String,
  status: MemoryStatusSchema,
  superseded_by: Schema.NullOr(Schema.Int),
  requested_ids: Schema.Array(Schema.Int),
  deprecated: Schema.Array(MemoryRowSchema),
  dropped: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ id: Schema.Int, ...DroppedDetailsSchema.fields }),
    ),
  ).annotateKey({
    description:
      "Details missing from the replacement, grouped by retired memory id.",
  }),
  not_found: Schema.Array(Schema.Int),
  count: Schema.Int,
  review_candidates: Schema.optionalKey(
    Schema.Array(ReviewCandidateRowSchema),
  ).annotateKey({
    description: "Active records that may rely on a retired premise.",
  }),
});
export type MemoryDeprecateResult = typeof MemoryDeprecateResultSchema.Type;
export const MemoryDeprecateSuccessSchema = okResponseSchema(
  MemoryDeprecateResultSchema,
);
export type MemoryDeprecateSuccess = typeof MemoryDeprecateSuccessSchema.Type;

export const MemoryGcResultSchema = Schema.Struct({
  repository: Schema.String,
  dry_run: Schema.Literal(true),
  count: Schema.Int,
  ids: Schema.Array(Schema.Int),
  expired: Schema.Array(MemoryRowSchema),
});
export const MemoryGcSuccessSchema = okResponseSchema(MemoryGcResultSchema);

export const MemoryStatsResultSchema = Schema.Struct({
  repository: Schema.String,
  total_memories: Schema.Int,
  active: Schema.Int,
  deprecated: Schema.Int,
  superseded: Schema.Int,
  breakdown_by_memory_type: Schema.Record(Schema.String, Schema.Int),
  breakdown_by_certainty: Schema.Record(Schema.String, Schema.Int),
  tag_frequency_map: Schema.Record(Schema.String, Schema.Int),
  oldest_memory: Schema.NullOr(
    Schema.Struct({
      id: Schema.Int,
      created_at: Schema.NullOr(Schema.String),
    }),
  ),
  memories_not_updated_over_90_days: Schema.Int,
  memories_with_no_tags: Schema.Int,
  index: IndexStatusSchema.annotateKey({
    description:
      "Where this repository's records stand in the semantic index; semantic search can miss records until pending, retrying, parked and unindexed are all 0.",
  }),
});
export type MemoryStatsResult = typeof MemoryStatsResultSchema.Type;
export const MemoryStatsSuccessSchema = okResponseSchema(
  MemoryStatsResultSchema,
);
export type MemoryStatsSuccess = typeof MemoryStatsSuccessSchema.Type;

const ids = Schema.Array(Schema.Int).annotateKey({
  description: "Every memory the finding involves.",
});
const stringList = Schema.Array(Schema.String);
const typeBoundaryDetails = Schema.Struct({
  memory_type: Schema.String,
  matched_terms: stringList,
  suggested_type: Schema.String,
});
const tagDetails = {
  tags: Schema.String,
  normalized_tags: Schema.String,
};

/** One doctor finding; `kind` selects the shape of `details`. */
export const MemoryDoctorFindingSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("exact_duplicate"),
    ids,
    details: Schema.Struct({
      keep_id: Schema.Int,
      duplicate_ids: Schema.Array(Schema.Int),
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("near_duplicate"),
    ids,
    details: Schema.Struct({
      keep_id: Schema.Int,
      duplicate_id: Schema.Int,
      similarity: Schema.Finite,
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("stale_status_overlap"),
    ids,
    details: Schema.Struct({
      stale_id: Schema.Int,
      superseded_by: Schema.Int,
      shared_tags: stringList,
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("status_missing_expiry"),
    ids,
    details: Schema.Struct({ suggested_days: Schema.Int }),
  }),
  Schema.Struct({
    kind: Schema.Literal("expired_status"),
    ids,
    details: Schema.Struct({
      expires_after_days: Schema.Int,
      days_overdue: Schema.Int,
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("similar_tags"),
    ids,
    details: Schema.Struct({
      tags: stringList,
      counts: Schema.Array(Schema.Int),
      rarer_tag: Schema.String,
      common_tag: Schema.String,
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("canonical_thread_overlap"),
    ids,
    details: Schema.Struct({
      stale_id: Schema.Int,
      canonical_id: Schema.Int,
      thread_key: Schema.String,
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("transient_non_status"),
    ids,
    details: typeBoundaryDetails,
  }),
  Schema.Struct({
    kind: Schema.Literal("status_looks_decision"),
    ids,
    details: typeBoundaryDetails,
  }),
  Schema.Struct({
    kind: Schema.Literal("empty_tags"),
    ids,
    details: Schema.Struct(tagDetails),
  }),
  Schema.Struct({
    kind: Schema.Literal("invalid_tags"),
    ids,
    details: Schema.Struct(tagDetails),
  }),
  Schema.Struct({
    kind: Schema.Literal("taxonomy_mismatch"),
    ids,
    details: Schema.Struct({
      ...tagDetails,
      taxonomy_issues: stringList,
      suggested_tags: Schema.String,
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("malformed_refs"),
    ids,
    details: Schema.Struct({
      refs: Schema.Json,
      suggested_refs: stringList,
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("verified_without_evidence"),
    ids,
    details: Schema.Struct({ hint: Schema.String }),
  }),
  Schema.Struct({
    kind: Schema.Literal("gotcha_overlap"),
    ids,
    details: Schema.Struct({
      shared_identifiers: stringList,
      hint: Schema.String,
    }),
  }),
]);
export type MemoryDoctorFinding = typeof MemoryDoctorFindingSchema.Type;
export type MemoryDoctorFindingKind = MemoryDoctorFinding["kind"];

export const MemoryDoctorResultSchema = Schema.Struct({
  repository: Schema.String,
  checked: Schema.Int,
  count: Schema.Int,
  findings: Schema.Array(MemoryDoctorFindingSchema),
  counts_by_kind: Schema.Record(Schema.String, Schema.Int),
  unindexed: Schema.Int.annotateKey({
    description:
      "Active memories semantic search cannot find, because their vector predates the current index. 0 on a local database, which has no index.",
  }),
});
export type MemoryDoctorResult = typeof MemoryDoctorResultSchema.Type;
export const MemoryDoctorSuccessSchema = okResponseSchema(
  MemoryDoctorResultSchema,
);

export const MemoryWriteSuccessSchema = okResponseSchema(
  MemoryWriteResultSchema,
);

export const TagMapListResultSchema = Schema.Struct({
  repository: Schema.String,
  count: Schema.Int,
  mappings: Schema.Array(PathTagMappingSchema),
  tags: Schema.optionalKey(Schema.Array(Schema.String)).annotateKey({
    description:
      "With paths: the tags the map assigns to them, longest prefix first.",
  }),
  matches: Schema.optionalKey(Schema.Array(PathTagMatchSchema)),
  unmatched_paths: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type TagMapListResult = typeof TagMapListResultSchema.Type;
export const TagMapListSuccessSchema = okResponseSchema(TagMapListResultSchema);

export const TagMapSetResultSchema = Schema.Struct({
  repository: Schema.String,
  path_prefix: Schema.String,
  tags: Schema.Array(Schema.String),
});
export const TagMapSetSuccessSchema = okResponseSchema(TagMapSetResultSchema);

export const TagMapDeleteResultSchema = Schema.Struct({
  repository: Schema.String,
  path_prefix: Schema.String,
  status: Schema.Literals(["deleted", "not_found"]),
});
export const TagMapDeleteSuccessSchema = okResponseSchema(
  TagMapDeleteResultSchema,
);

export const MemoryCoverageResultSchema = Schema.Struct({
  repository: Schema.String,
  checked: Schema.Int.annotateKey({
    description: "How many directories were compared.",
  }),
  uncovered_paths: Schema.Array(Schema.String).annotateKey({
    description: "Directories no active memory is about.",
  }),
  covered_paths: Schema.Record(Schema.String, Schema.Int).annotateKey({
    description:
      "For each other directory, how many active memories are about something in it.",
  }),
  tag_distribution: Schema.Record(Schema.String, Schema.Int).annotateKey({
    description: "How many active memories carry each tag.",
  }),
});
export const MemoryCoverageSuccessSchema = okResponseSchema(
  MemoryCoverageResultSchema,
);

export const MemoryRestoreResultSchema = Schema.Struct({
  written_to: Schema.String,
  id: Schema.Int,
  restored_revision_id: Schema.Int,
  memory: MemoryRowSchema,
  size: EmbeddingSizeReportSchema,
});
export const MemoryRestoreSuccessSchema = okResponseSchema(
  MemoryRestoreResultSchema,
);
