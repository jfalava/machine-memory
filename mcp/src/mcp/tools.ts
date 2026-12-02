import { PRODUCT_OPERATIONS } from "@machine-memory/contract";
import type {
  ProductRequest,
  ProductResponse,
  ProductRoute,
} from "@machine-memory/contract";
import { McpServer } from "@modelcontextprotocol/server";

import pkg from "../../package.json";
import {
  postProduct as postProductRequest,
  ProductApiError,
} from "./product-client";
import { mcpSchema } from "./schema-bridge";
import { errorResult, structuredResult } from "./text";
import { MCP_SCOPES } from "./types";
import type { McpBindings, McpScope } from "./types";

/** Same version as the monorepo CLI / package.json (not a separate MCP protocol number). */
const MCP_SERVER_VERSION: string = pkg.version;

const { read, write } = MCP_SCOPES;

/** Exhaustive classification: new product operations must choose a scope. */
const REQUIRED_SCOPES = {
  "list-repositories": read,
  "tag-map-list": read,
  coverage: read,
  "tag-map-set": write,
  "tag-map-delete": write,
  query: read,
  get: read,
  history: read,
  list: read,
  doctor: read,
  stats: read,
  gc: read,
  suggest: read,
  verify: read,
  diff: read,
  size: read,
  add: write,
  update: write,
  restore: write,
  deprecate: write,
  delete: write,
  "delete-many": write,
} satisfies Record<ProductRoute, McpScope>;

type WriteRoute = {
  [R in ProductRoute]: (typeof REQUIRED_SCOPES)[R] extends typeof write
    ? R
    : never;
}[ProductRoute];

/**
 * Hints for clients that gate or retry writes. destructiveHint: the write can
 * remove or overwrite stored data (history keeps updated content). Idempotent:
 * repeating the same call has no further effect.
 */
const WRITE_HINTS = {
  add: { destructiveHint: false, idempotentHint: false },
  update: { destructiveHint: true, idempotentHint: false },
  // A repeat carries a stale expected_update_count and is refused.
  restore: { destructiveHint: true, idempotentHint: true },
  deprecate: { destructiveHint: false, idempotentHint: true },
  delete: { destructiveHint: true, idempotentHint: true },
  "delete-many": { destructiveHint: true, idempotentHint: true },
  "tag-map-set": { destructiveHint: true, idempotentHint: true },
  "tag-map-delete": { destructiveHint: true, idempotentHint: true },
} satisfies Record<
  WriteRoute,
  { readonly destructiveHint: boolean; readonly idempotentHint: boolean }
>;

function isWriteRoute(route: ProductRoute): route is WriteRoute {
  return REQUIRED_SCOPES[route] === write;
}

/** Every tool reaches only this server's own API, never the open world. */
function toolAnnotations(route: ProductRoute) {
  return isWriteRoute(route)
    ? { readOnlyHint: false, ...WRITE_HINTS[route], openWorldHint: false }
    : { readOnlyHint: true, openWorldHint: false };
}

const TITLES = {
  "list-repositories": "List repositories",
  query: "Search memories",
  get: "Get memories by id",
  history: "List a memory's revisions",
  list: "List memories",
  doctor: "Audit memories",
  stats: "Memory statistics",
  gc: "Preview expired status memories",
  suggest: "Suggest memories for files",
  verify: "Verify a fact against a memory",
  diff: "Diff content against a memory",
  size: "Measure memory size",
  add: "Add a memory",
  update: "Update a memory",
  restore: "Restore a memory revision",
  deprecate: "Deprecate memories",
  delete: "Delete a memory",
  "delete-many": "Delete memories",
  "tag-map-list": "List the tag map",
  "tag-map-set": "Set tag map prefix",
  "tag-map-delete": "Delete tag map prefix",
  coverage: "Find uncovered directories",
} satisfies Record<ProductRoute, string>;

/**
 * API-only gateway: every tool POSTs its (already MCP-validated) args to
 * the matching API `/product/*` route and returns the unwrapped contract
 * success result as structuredContent, described by the tool's outputSchema.
 * Every API failure, 404 included, is a tool error: the SDK rejects a
 * non-error result whose structuredContent does not match the outputSchema.
 * D1/Vectorize/AI live only in the API worker.
 * Direct internal callers are trusted by default. Public OAuth entrypoints
 * MUST supply the effective token scopes, including an empty array.
 */
// oxlint-disable-next-line max-statements -- register the complete product tool surface
export function createMemoryServer(
  { api, apiToken }: McpBindings,
  authenticatedLogin?: string,
  scopes: readonly string[] | "trusted-internal" = "trusted-internal",
): McpServer {
  const server = new McpServer({
    name: "machine-memory",
    version: MCP_SERVER_VERSION,
  });

  // Authorization lives at execution time, before any API call. Advertising
  // scopes or tool descriptions alone does not restrict tools/call requests.
  async function postProduct<R extends ProductRoute>(
    route: R,
    body: ProductRequest<NoInfer<R>>,
  ): Promise<ProductResponse<R>> {
    const required = REQUIRED_SCOPES[route];
    if (scopes !== "trusted-internal" && !scopes.includes(required)) {
      throw new ProductApiError(
        "insufficient_scope",
        `Insufficient scope: ${required} required.`,
      );
    }
    return postProductRequest(api, apiToken, route, body);
  }

  // The API cannot see who holds the token, so writes are attributed here.
  const writer = authenticatedLogin ? `mcp:${authenticatedLogin}` : "mcp";
  function attributed<T extends { readonly source_agent?: string }>(
    args: T,
  ): T {
    return { ...args, source_agent: args.source_agent?.trim() || writer };
  }

  /** Register a tool that returns the product route's result as structuredContent. */
  function register<R extends ProductRoute>(
    name: string,
    route: R,
    description: string,
    prepare: (args: ProductRequest<R>) => ProductRequest<R> = (args) => args,
  ): void {
    const operation = PRODUCT_OPERATIONS[route];
    server.registerTool(
      name,
      {
        title: TITLES[route],
        description,
        inputSchema: mcpSchema(operation.request),
        outputSchema: mcpSchema(operation.response.fields.result),
        annotations: toolAnnotations(route),
      },
      async (args: ProductRequest<R>) => {
        try {
          const { result } = await postProduct(route, prepare(args));
          return structuredResult(result);
        } catch (error) {
          return errorResult(error);
        }
      },
    );
  }

  const ownerHint = authenticatedLogin
    ? ` The authenticated GitHub user is '${authenticatedLogin}', so repositories under that owner (e.g. '${authenticatedLogin}/repo-name') are likely candidates. Call list_repositories first if unsure.`
    : " Call list_repositories first if you are unsure which repository slug to use.";

  register(
    "list_repositories",
    "list-repositories",
    "List repository slugs (owner/name) with their memory counts. Page with offset while has_more is true. Call this before any mutating tool when you are not certain which repository slug to use. Reads can proceed loosely — a wrong slug returns empty results and nothing is lost. Writes against a wrong slug corrupt data, so always confirm the slug first.",
  );

  register(
    "memory_query",
    "query",
    "Search project memories. Use this to recall facts, decisions, conventions, gotchas, and references recorded for a repository. Supports keyword (full-text), semantic (embedding-based), and hybrid search. Each result has an absolute match_strength; score only ranks within one response. When no_strong_match is true, treat the results as loosely related candidates. For more results raise limit (up to 50); results do not page. A status memory past its expiry is left out unless memory_type is status; memory_list and memory_get still return it. This is a read-only tool — a wrong repository slug returns empty results; nothing is lost.",
  );

  register(
    "memory_get",
    "get",
    "Fetch one to 100 memories in full by their numeric ids, such as ids [12, 40]. Results come in the order the ids were given. An id the repository does not hold is listed in missing_ids instead of failing the call, and found_elsewhere names the repository that does hold it, so a wrong repository slug shows up as count 0. This is a read-only tool.",
  );

  register(
    "memory_list",
    "list",
    "List memories for a repository, optionally filtered by status, memory type, certainty, or tags. Increase offset until has_more is false to see every match. This is a read-only tool — a wrong repository slug returns an empty list; nothing is lost.",
  );

  register(
    "memory_history",
    "history",
    "List complete previous snapshots for one memory, newest first. Use this after an accidental or suspicious update; the current_update_count in the response is required by memory_restore to prevent overwriting a newer change.",
  );

  register(
    "memory_doctor",
    "doctor",
    "Audit active memories in one repository for exact and near duplicates, a status superseded by a newer status on the same topic tag (stale_status_overlap), missing status expiry, status records past their expiry (expired_status: update or deprecate them), type-boundary problems, tag taxonomy issues, malformed refs, verified records without evidence (verified_without_evidence: legacy rows to review, not bulk-fix), and gotchas naming the same identifiers (gotcha_overlap: consolidate the shared workaround). Two kinds are informational and need no fix on their own: canonical_thread_overlap (several records on one topic) and similar_tags (tags such as topic:og and topic:og-image that may name one topic). The CLI command reindex --unindexed queues the records counted in unindexed. This is read-only. Review every finding semantically before applying memory_deprecate or memory_update.",
  );

  register(
    "memory_stats",
    "stats",
    "Summarize one repository's memory health and distribution: status, type, certainty, tags, oldest record, stale records, and untagged records. index reports the semantic index: pending (written, not indexed yet), retrying (will be tried again), parked (cannot be indexed until the record changes) and unindexed (vector predates the current index; the CLI command reindex --unindexed queues them). Semantic search can miss records until all four are 0. This is read-only; a wrong repository slug returns zero counts.",
  );

  register(
    "memory_gc",
    "gc",
    "Preview active status memories whose expires_after_days window has elapsed. This is always a read-only dry run: it returns expired rows and ids but never mutates them. Review the result, then explicitly deprecate or delete selected ids.",
  );

  register(
    "memory_suggest",
    "suggest",
    "Suggest memories relevant to file paths, e.g. the files about to be edited. Combines full-text search over path-derived terms with directory neighborhood matches (tags and content/context path hints), merged and scored. Results are strong only when a memory names a suggested file path or specific file name literally; no_strong_match is true otherwise. Manifests and lockfiles (package.json, bunfig.toml, *.lock) are searched by directory, not by name, and are listed in generic_files; use memory_query to find a memory about one. Use this for the pre-edit scan when touched paths are known.",
  );

  register(
    "memory_verify",
    "verify",
    "Verify an inferred fact against a stored memory using term similarity (Jaccard) plus a negation check: returns consistent or conflict with a similarity score. Re-read the memory with memory_get first when the inference may conflict.",
  );

  register(
    "memory_diff",
    "diff",
    "Diff proposed new content against a stored memory: returns whether the proposal conflicts plus similarity, added/removed terms, and dropped: identifiers and sentences of the stored content that the proposal no longer carries. Use this before memory_update when wording must change and the inference may conflict.",
  );

  register(
    "memory_add",
    "add",
    `⚠️ WRITE OPERATION — a wrong repository slug will write to the wrong namespace. There is no default: repository is always required and must be an exact owner/name slug. Call list_repositories first if you are not certain.${ownerHint} Use this to record facts, decisions, conventions, gotchas, preferences, constraints, references, or status snapshots so future agent sessions can recall them. A plain add is refused when an active memory already states nearly the same thing; the error names that memory. To restate an existing memory, pass update_id with its id: the content is replaced and the fields you omit keep their stored values. When you have read the existing memories and this is a different fact, pass create_new true. Pass paths with the files the memory is about to add the tags of the repository's tag map (tag_map_list shows it); the result lists them in path_tag_matches. upsert_match resolves the target by topic instead: a strong match is updated in place (echoes mode and upsert_match), and a weak match is refused with up to three candidates, each with rank_score, text_overlap and shared_identifiers. Replacing content is refused when it drops a path, flag or symbol that no other active memory mentions; carry the detail over, or pass allow_drop true when it is obsolete. A new memory echoes related, the active memories that strongly match it, when there are any. certainty verified requires a non-empty evidence array naming what was established (user_requirement, observed_implementation, verified_mechanism, tested_behavior); record remaining limits in validation_gaps. evidence and validation_gaps are not embedded. Refuses a memory whose content, tags and context together exceed 2,000 UTF-8 bytes; call memory_size to preflight.`,
    attributed,
  );

  register(
    "memory_update",
    "update",
    `⚠️ WRITE OPERATION — a wrong repository slug will return not-found rather than silently corrupt data (the WHERE clause scopes by repository AND id). There is no default: repository is always required. Call list_repositories first if unsure.${ownerHint} Target by id, or by match (resolves the best active full-text match first; echoes it as matched). Only provided fields change, so omit content to change only metadata. content replaces the whole stored content; the update is refused when it drops a path, flag or symbol that no other active memory mentions, or shares almost nothing with the stored content. The error names what would be lost: carry it over, add a new memory instead when this is a different fact, or pass allow_drop true when the detail is obsolete. A content or status change returns dropped (identifiers and sentences the new content lost) and review_candidates (other active records that cite this memory or share at least two of its changed names). Restore what was dropped by mistake, then read each candidate and update or deprecate it only when it relies on what changed. To change some tags or gaps, use add_tags, remove_tags, add_validation_gaps and remove_validation_gaps; tags, evidence and validation_gaps replace the stored values when given ([] clears). Setting certainty verified, or clearing evidence on a verified record, requires a non-empty evidence array. Commits the row and queues vector indexing together; semantic search catches up asynchronously. Refuses an active memory whose resulting content, tags and context together exceed 2,000 UTF-8 bytes; call memory_size to preflight.`,
    attributed,
  );

  register(
    "memory_deprecate",
    "deprecate",
    `⚠️ WRITE OPERATION — marks one to 100 explicit ids deprecated, or superseded_by when a canonical replacement id is supplied. There is no default: repository is always required. Call list_repositories first if unsure.${ownerHint} This preserves audit history and re-syncs each changed vector. Returns review_candidates when other active records cite a retired memory or share at least two of its names; read each one and update or deprecate it only when it relies on the retired premise. Prefer this over permanent deletion for obsolete or replaced memories.`,
    attributed,
  );

  register(
    "memory_restore",
    "restore",
    `⚠️ WRITE OPERATION — restores one complete historical snapshot in place, preserving the memory id and re-queueing its current vector. Call memory_history first, then pass its revision_id and the current_update_count. A stale count returns a conflict instead of overwriting a newer update.${ownerHint}`,
  );

  register(
    "memory_size",
    "size",
    "Measures a prospective memory against the 2,000-byte limit without writing. The limit counts the UTF-8 bytes of content, tags, and context together. within_budget is false when the memory is over the limit, and over_by_bytes says how many bytes to remove. memory_add and memory_update refuse a memory over the limit, so call this first when the content may be long.",
  );

  register(
    "memory_delete",
    "delete",
    `⚠️ WRITE OPERATION — deletion is permanent. There is no default: repository is always required and must be an exact owner/name slug. Call list_repositories first if unsure.${ownerHint} Also removes the vector embedding.`,
  );

  register(
    "memory_delete_many",
    "delete-many",
    `⚠️ WRITE OPERATION — bulk deletion is permanent. Deletes one to 100 explicit ids from exactly one repository; there is no default and repository is always required. Call list_repositories first if unsure.${ownerHint} Also removes vector embeddings. Prefer memory_deprecate when audit history should remain.`,
  );

  register(
    "tag_map_list",
    "tag-map-list",
    "List the repository's tag map: path prefixes and the tags that memory_add gives a memory when its paths fall under them. Pass paths to see the tags a set of files would get, the prefix each one matched (matches), and the paths no prefix matched (unmatched_paths). A repository without mappings returns an empty list. This is read-only.",
  );

  register(
    "tag_map_set",
    "tag-map-set",
    `⚠️ WRITE OPERATION — sets the tags of one path prefix in the repository's tag map, replacing the tags that prefix had. A prefix matches the path itself and everything under it, so src/cli covers src/cli/app.ts. Use it when memories about one directory should share tags, such as area:cli for src/cli; memory_add then adds them to every memory whose paths fall under the prefix. Memories that already exist keep their tags.${ownerHint}`,
  );

  register(
    "tag_map_delete",
    "tag-map-delete",
    "⚠️ WRITE OPERATION — removes one path prefix from the repository's tag map. Memories tagged through the prefix keep their tags.",
  );

  register(
    "memory_coverage",
    "coverage",
    "Find directories that no active memory is about. Pass the directory paths of the checkout, relative to the repository root. A memory is about a directory when its content, context or refs name a path in it (src/cli/app.ts covers src/ and src/cli/, not src/cli/commands/), or when it carries a tag the tag map gives to the directory or to a prefix inside it. A tag covers nothing without a tag map entry. An uncovered directory is a place to look, not a defect: many directories need no memory. This is read-only.",
  );

  return server;
}
