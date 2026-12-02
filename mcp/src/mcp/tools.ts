import { PRODUCT_OPERATIONS } from "@machine-memory/contract";
import type {
  ProductRequest,
  ProductResponse,
  ProductRoute,
} from "@machine-memory/contract";
import { McpServer } from "@modelcontextprotocol/server";

import pkg from "../../package.json";
import { serverInstructions } from "./instructions";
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
  query: "Search memories (call guide first)",
  get: "Get memories by id",
  history: "List a memory's revisions",
  list: "List memories",
  doctor: "Audit memories",
  stats: "Memory statistics",
  gc: "Preview expired status memories",
  suggest: "Suggest memories for files (call guide first)",
  verify: "Verify a fact against a memory",
  diff: "Diff content against a memory",
  size: "Measure memory size",
  add: "Add a memory (call guide first)",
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
  const server = new McpServer(
    {
      name: "machine-memory",
      version: MCP_SERVER_VERSION,
      description:
        "Durable project knowledge, one namespace per repository. Start with the guide tool: it returns the rules for using the others.",
    },
    { instructions: serverInstructions(authenticatedLogin) },
  );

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

  // Some clients never show initialize instructions to the model, so the same
  // text is also a tool. Amp's code mode lists only a server's first eight
  // tool names alphabetically and shows titles in search results, so the name
  // sorts first and the title says to start here.
  server.registerTool(
    "guide",
    {
      title: "Start here: how to use machine-memory",
      description:
        "Start here: call once before your first machine-memory operation in a task. Returns the guide to using machine-memory, its rules and conventions: choosing the repository slug, when and how to read, how to write records (types, tags, status, certainty, updates) and maintenance. Same text as this server's initialize instructions.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => ({
      content: [{ type: "text", text: serverInstructions(authenticatedLogin) }],
    }),
  );

  register(
    "list_repositories",
    "list-repositories",
    "Lists the repositories that hold memories, with each one's memory counts by status.",
  );

  register(
    "memory_query",
    "query",
    "Call guide first in a task. Searches one repository's memories by text: keyword (full-text), semantic (embeddings) or hybrid, the default. Results do not page; raise limit for more. A status memory past its expiry is left out unless memory_type is status.",
  );

  register(
    "memory_get",
    "get",
    "Reads one to 100 memories in full by id, in the order given. Ids the repository does not hold are reported, not an error.",
  );

  register(
    "memory_list",
    "list",
    "Lists one repository's memories that match the filters, without ranking. Page with offset.",
  );

  register(
    "memory_history",
    "history",
    "Lists a memory's previous snapshots, newest first, for undoing an accidental or suspicious update with memory_restore.",
  );

  register(
    "memory_doctor",
    "doctor",
    "Audits one repository's active memories: duplicates, status records that are stale, expired or missing an expiry, type and tag problems, malformed refs. Each finding names its kind and ids; changes nothing. canonical_thread_overlap and similar_tags describe the collection and need no fix on their own. verified_without_evidence marks legacy records to review one by one, not to bulk-fix. For gotcha_overlap, consolidate the shared workaround into one gotcha. The CLI command reindex --unindexed queues the records counted in unindexed.",
  );

  register(
    "memory_stats",
    "stats",
    "Summarizes one repository's memories: counts by status, type, certainty and tag, old and untagged records, and the semantic index.",
  );

  register(
    "memory_gc",
    "gc",
    "Lists one repository's active status memories past their expires_after_days. Changes nothing.",
  );

  register(
    "memory_suggest",
    "suggest",
    "Call guide first in a task. Finds memories about file paths, such as the files about to be edited: full-text search over the paths' terms plus memories about the same directories. A result is strong only when the memory names a given path or specific file name. Manifests and lockfiles, such as package.json, are searched by directory only; use memory_query to find a memory about one.",
  );

  register(
    "memory_verify",
    "verify",
    "Checks an inferred fact against a stored memory by term similarity and negation: consistent or conflict.",
  );

  register(
    "memory_diff",
    "diff",
    "Compares proposed content with a stored memory without writing: whether it conflicts, the terms added and removed, and what the stored content says that the proposal drops. Use it before a memory_update that rewords a record.",
  );

  register(
    "memory_add",
    "add",
    "Call guide first in a task for the writing conventions. Adds a memory. A plain add is refused, with error code duplicate and existing_id, when an active memory already states nearly the same thing. update_id replaces that memory's content instead, keeping the fields you omit. upsert_match finds the target by topic: a strong match is updated, a weak one is refused with candidates. Replacing content is refused when it drops a path, flag or symbol no other active memory mentions; carry it over, or pass allow_drop when it is obsolete. Content, tags and context together are limited to 2,000 UTF-8 bytes.",
    attributed,
  );

  register(
    "memory_update",
    "update",
    "Updates one memory, by id or by match (the best full-text match). Only the fields given change. content replaces the whole stored text, and is refused when it drops a path, flag or symbol no other active memory mentions or shares almost nothing with the stored text; the error names what would be lost. Content, tags and context together are limited to 2,000 UTF-8 bytes. Semantic search sees the change shortly after the write.",
    attributed,
  );

  register(
    "memory_deprecate",
    "deprecate",
    "Marks one to 100 memories deprecated, or superseded when superseded_by names their replacement. The records and their history stay.",
    attributed,
  );

  register(
    "memory_restore",
    "restore",
    "Restores a memory to a snapshot from memory_history in place, keeping its id. Refused when the memory changed after that memory_history call.",
  );

  register(
    "memory_size",
    "size",
    "Measures a memory against the 2,000-byte limit on content, tags and context together, without writing.",
  );

  register(
    "memory_delete",
    "delete",
    "Permanently deletes one memory with its history and vector.",
  );

  register(
    "memory_delete_many",
    "delete-many",
    "Permanently deletes one to 100 memories of one repository with their history and vectors.",
  );

  register(
    "tag_map_list",
    "tag-map-list",
    "Lists the repository's tag map: path prefixes and the tags memory_add gives a memory whose paths fall under them. With paths, also reports the tags those files would get.",
  );

  register(
    "tag_map_set",
    "tag-map-set",
    "Sets the tags of one path prefix in the tag map, replacing the tags it had. A prefix matches itself and everything under it, so src/cli covers src/cli/app.ts. Existing memories keep their tags.",
  );

  register(
    "tag_map_delete",
    "tag-map-delete",
    "Removes one path prefix from the tag map. Memories tagged through it keep their tags.",
  );

  register(
    "memory_coverage",
    "coverage",
    "Finds the directories no active memory is about. A memory is about a directory when its content, context or refs name a path in it (src/cli/app.ts covers src/ and src/cli/, not src/cli/commands/), or when it carries a tag the tag map gives to the directory or a prefix inside it. Many directories need no memory, so an uncovered one is a place to look, not a defect.",
  );

  return server;
}
