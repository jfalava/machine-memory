import {
  decodeRequest,
  encodeResponse,
  PRODUCT_OPERATIONS,
  productRoutePath,
} from "@machine-memory/contract";
import type {
  JsonValue,
  MemoryRow,
  ProductRoute,
} from "@machine-memory/contract";
import { Client, fromJsonSchema } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import * as Schema from "effect/Schema";
import { describe, expect, test } from "vitest";

import { postProduct } from "../src/mcp/product-client";
import type { ApiFetcher } from "../src/mcp/product-client";
import { createMemoryServer } from "../src/mcp/tools";

type SeenCall = {
  url: string;
  authorization: string | undefined;
  body: JsonValue;
};

const decodeJsonBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Json),
);

type StubRoute = {
  status: number;
  body: unknown;
  raw?: string;
};

function stubApi(
  routes: Record<string, StubRoute>,
  seen: SeenCall[],
): ApiFetcher {
  return {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      const headers = new Headers(init?.headers);
      const text = await new Response(init?.body).text();
      const body = decodeJsonBody(text === "" ? "{}" : text);
      seen.push({
        url,
        authorization: headers.get("authorization") ?? undefined,
        body,
      });
      const path = new URL(url).pathname;
      const hit = routes[path];
      if (hit === undefined) {
        return new Response(JSON.stringify({ error: "Not found" }), {
          status: 404,
        });
      }
      if (hit.raw !== undefined) {
        return new Response(hit.raw, { status: hit.status });
      }
      return new Response(JSON.stringify(hit.body), { status: hit.status });
    },
  };
}

const ROW = {
  id: 7,
  repository: "o/r",
  content: "deploy with bun run deploy",
  tags: "area:docs",
  context: "",
  memory_type: "decision",
  status: "active",
  certainty: "verified",
  evidence: ["observed_implementation"],
  validation_gaps: [],
} as const;

const SCORED_ROW = {
  ...ROW,
  match_strength: "strong",
  term_coverage: 1,
  exact_matches: [],
  matched_terms: ["index"],
  matched_in: ["content"],
};

const FULL_ROW = {
  ...ROW,
  superseded_by: 12,
  source_agent: "codex",
  last_updated_by: "mcp",
  update_count: 3,
  refs: ["docs/deploy.md"],
  expires_after_days: 7,
  created_at: "2026-09-01T10:00:00Z",
  updated_at: "2026-09-05T12:00:00Z",
} satisfies MemoryRow;

const SIZE = {
  bytes: 100,
  max_bytes: 2000,
  within_budget: true,
  over_by_bytes: 0,
  remaining_bytes: 1900,
  parts: { content: 80, tags: 20, context: 0 },
};

const WRITE = { written_to: "o/r", id: 7, memory: FULL_ROW, size: SIZE };

/** [tool, route, MCP arguments, route result the tool returns as structuredContent]. */
const PASS_THROUGH_CASES: ReadonlyArray<
  readonly [string, ProductRoute, Readonly<Record<string, JsonValue>>, unknown]
> = [
  [
    "list_repositories",
    "list-repositories",
    { limit: 1, offset: 1 },
    {
      repositories: [
        {
          repository: "o/r",
          total: 9,
          active: 5,
          deprecated: 2,
          superseded: 2,
        },
      ],
      count: 1,
      total_count: 3,
      offset: 1,
      limit: 1,
      has_more: true,
    },
  ],
  [
    "memory_query",
    "query",
    { repository: "o/r", query: "deploy" },
    {
      repository: "o/r",
      count: 1,
      no_strong_match: false,
      results: [{ ...SCORED_ROW, score: 12.5 }],
    },
  ],
  [
    "memory_get",
    "get",
    { repository: "o/r", ids: [7, 9] },
    { repository: "o/r", count: 1, missing_ids: [9], results: [FULL_ROW] },
  ],
  [
    "memory_list",
    "list",
    { repository: "o/r", limit: 1, offset: 50 },
    {
      repository: "o/r",
      count: 1,
      total_count: 53,
      offset: 50,
      limit: 1,
      has_more: true,
      results: [FULL_ROW],
    },
  ],
  [
    "memory_history",
    "history",
    { repository: "o/r", id: 7, limit: 1, offset: 2 },
    {
      repository: "o/r",
      id: 7,
      current_update_count: 3,
      count: 1,
      total_count: 3,
      offset: 2,
      limit: 1,
      has_more: false,
      results: [
        {
          ...FULL_ROW,
          revision_id: 11,
          snapshot_at: "2026-09-05T12:00:00Z",
          operation: "update",
        },
      ],
    },
  ],
  [
    "memory_doctor",
    "doctor",
    { repository: "o/r" },
    {
      repository: "o/r",
      checked: 2,
      count: 1,
      findings: [
        {
          kind: "exact_duplicate",
          ids: [7, 8],
          details: { keep_id: 7, duplicate_ids: [8] },
        },
      ],
      counts_by_kind: { exact_duplicate: 1 },
      unindexed: 4,
    },
  ],
  [
    "memory_stats",
    "stats",
    { repository: "o/r" },
    {
      repository: "o/r",
      total_memories: 2,
      active: 1,
      deprecated: 1,
      superseded: 0,
      breakdown_by_memory_type: { decision: 2 },
      breakdown_by_certainty: { verified: 2 },
      tag_frequency_map: { "area:docs": 2 },
      oldest_memory: { id: 7, created_at: FULL_ROW.created_at },
      memories_not_updated_over_90_days: 0,
      memories_with_no_tags: 0,
      index: {
        pending: 1,
        retrying: 0,
        parked: 0,
        oldest_pending_seconds: 12,
        unindexed: 3,
        failures: [],
      },
    },
  ],
  [
    "memory_gc",
    "gc",
    { repository: "o/r" },
    {
      repository: "o/r",
      dry_run: true,
      count: 1,
      ids: [7],
      expired: [FULL_ROW],
    },
  ],
  [
    "memory_suggest",
    "suggest",
    { repository: "o/r", files: "src/index.ts" },
    {
      repository: "o/r",
      count: 1,
      files: ["src/index.ts"],
      generic_files: [],
      normalized_path_terms: ["src", "index"],
      derived_terms: ["index"],
      neighborhood: { tags: ["area:src"], paths: ["src"] },
      no_strong_match: false,
      results: [{ ...SCORED_ROW, score: 3 }],
    },
  ],
  [
    "memory_verify",
    "verify",
    { repository: "o/r", id: 7, fact: "deploy with bun" },
    { id: 7, ok: true, result: "consistent", similarity: 0.8 },
  ],
  [
    "memory_diff",
    "diff",
    { repository: "o/r", id: 7, content: "deploy with npm" },
    {
      id: 7,
      conflict: false,
      similarity: 0.6,
      added_terms: ["npm"],
      removed_terms: ["bun"],
      dropped: { identifiers: [], sentences: [] },
    },
  ],
  ["memory_size", "size", { content: "fact" }, { size: SIZE }],
  ["memory_add", "add", { repository: "o/r", content: "new fact" }, WRITE],
  [
    "memory_update",
    "update",
    { repository: "o/r", match: "deploy", content: "deploy updated" },
    { ...WRITE, matched: { query: "deploy", id: 7, score: 42.5 } },
  ],
  [
    "memory_restore",
    "restore",
    { repository: "o/r", id: 7, revision_id: 11, expected_update_count: 3 },
    {
      written_to: "o/r",
      id: 7,
      restored_revision_id: 11,
      memory: FULL_ROW,
      size: SIZE,
    },
  ],
  [
    "memory_deprecate",
    "deprecate",
    { repository: "o/r", ids: [7, 99], superseded_by: 12 },
    {
      written_to: "o/r",
      status: "superseded_by",
      superseded_by: 12,
      requested_ids: [7, 99],
      deprecated: [{ ...FULL_ROW, status: "superseded_by", superseded_by: 12 }],
      not_found: [99],
      count: 1,
    },
  ],
  [
    "memory_delete",
    "delete",
    { repository: "o/r", id: 7 },
    { deleted_from: "o/r", id: 7, deleted: true, existed: true },
  ],
  [
    "memory_delete_many",
    "delete-many",
    { repository: "o/r", ids: [7, 99] },
    {
      deleted_from: "o/r",
      requested_ids: [7, 99],
      deleted_ids: [7],
      not_found: [99],
      count: 1,
    },
  ],
  [
    "tag_map_list",
    "tag-map-list",
    { repository: "o/r", paths: "src/cli/app.ts,docs/a.md" },
    {
      repository: "o/r",
      count: 1,
      mappings: [{ path_prefix: "src/cli", tags: ["area:cli"] }],
      tags: ["area:cli"],
      matches: [
        { path: "src/cli/app.ts", prefix: "src/cli", tags: ["area:cli"] },
      ],
      unmatched_paths: ["docs/a.md"],
    },
  ],
  [
    "tag_map_set",
    "tag-map-set",
    { repository: "o/r", path_prefix: "src/cli", tags: "area:cli" },
    { repository: "o/r", path_prefix: "src/cli", tags: ["area:cli"] },
  ],
  [
    "tag_map_delete",
    "tag-map-delete",
    { repository: "o/r", path_prefix: "src/cli" },
    { repository: "o/r", path_prefix: "src/cli", status: "deleted" },
  ],
  [
    "memory_coverage",
    "coverage",
    { repository: "o/r", directories: ["src/", "docs/"] },
    {
      repository: "o/r",
      checked: 2,
      uncovered_paths: ["docs/"],
      covered_paths: { "src/": 3 },
      tag_distribution: { "area:src": 3 },
    },
  ],
];

async function linkedClient(
  bindings: { api: ApiFetcher; apiToken: string },
  scopes: readonly string[] | "trusted-internal" = "trusted-internal",
  login?: string,
) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const server = createMemoryServer(bindings, login, scopes);
  await server.connect(serverTransport);
  const client = new Client({ name: "gateway-test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

function firstText(result: {
  content: Array<{ type: string; text?: string }>;
}): string {
  const block = result.content[0];
  if (block?.type !== "text" || block.text === undefined) {
    throw new Error("expected a text content block");
  }
  return block.text;
}

const ErrorMetaSchema = Schema.Struct({
  "machine-memory/error": Schema.Struct({
    code: Schema.String,
    existing_id: Schema.optionalKey(Schema.Int),
  }),
});

function errorMeta(result: { _meta?: object }) {
  return Schema.decodeUnknownSync(ErrorMetaSchema)(result._meta)[
    "machine-memory/error"
  ];
}

function errorCode(result: { _meta?: object }): string {
  return errorMeta(result).code;
}

describe("mcp gateway to api product routes", () => {
  test("pass-through cases cover every product route", () => {
    expect(new Set(PASS_THROUGH_CASES.map(([, route]) => route))).toEqual(
      new Set(Object.keys(PRODUCT_OPERATIONS)),
    );
  });

  test.each(PASS_THROUGH_CASES)(
    "%s posts to /product/%s with the bearer token and returns the result as structuredContent and [result] as text",
    async (name, route, args, routeResult) => {
      const seen: SeenCall[] = [];
      const client = await linkedClient({
        api: stubApi(
          {
            [productRoutePath(route)]: {
              status: 200,
              body: { ok: true, result: routeResult },
            },
          },
          seen,
        ),
        apiToken: "test-token",
      });
      try {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toEqual(routeResult);
        expect(JSON.parse(firstText(result))).toEqual([routeResult]);
        // The advertised JSON Schema, which code-mode clients type results
        // from, accepts the result and is not an empty object schema.
        const { tools } = await client.listTools();
        const outputSchema = tools.find(
          (tool) => tool.name === name,
        )?.outputSchema;
        expect(outputSchema?.type).toBe("object");
        const { validate } = fromJsonSchema(outputSchema ?? {})["~standard"];
        expect(await validate(routeResult)).not.toHaveProperty("issues");
        expect(await validate({})).toHaveProperty("issues");
        expect(seen).toHaveLength(1);
        expect(seen[0]?.url).toBe(
          `https://product.internal${productRoutePath(route)}`,
        );
        expect(seen[0]?.authorization).toBe("Bearer test-token");
        // Writes gain the gateway's writer; everything else passes unchanged.
        expect(seen[0]?.body).toEqual(
          ["memory_add", "memory_update", "memory_deprecate"].includes(name)
            ? { ...args, source_agent: "mcp" }
            : args,
        );
      } finally {
        await client.close();
      }
    },
  );

  test.each([
    ["memory_add", { repository: "o/r", content: "new fact" }],
    ["memory_update", { repository: "o/r", id: 7, content: "updated fact" }],
    [
      "memory_restore",
      { repository: "o/r", id: 7, revision_id: 11, expected_update_count: 3 },
    ],
    ["memory_deprecate", { repository: "o/r", ids: [7] }],
    ["memory_delete", { repository: "o/r", id: 7 }],
    ["memory_delete_many", { repository: "o/r", ids: [7] }],
    [
      "tag_map_set",
      { repository: "o/r", path_prefix: "src/cli", tags: "area:cli" },
    ],
    ["tag_map_delete", { repository: "o/r", path_prefix: "src/cli" }],
  ])("read scope denies %s without an API call", async (name, args) => {
    const seen: SeenCall[] = [];
    const client = await linkedClient(
      { api: stubApi({}, seen), apiToken: "test-token" },
      ["mcp:read"],
    );
    try {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(firstText(result)).toContain("mcp:write required");
      expect(errorCode(result)).toBe("insufficient_scope");
      expect(seen).toEqual([]);
    } finally {
      await client.close();
    }
  });

  test.each([
    ["list_repositories", {}],
    ["memory_query", { repository: "o/r", query: "fact" }],
    ["memory_get", { repository: "o/r", ids: [7] }],
    ["memory_history", { repository: "o/r", id: 7 }],
    ["memory_list", { repository: "o/r" }],
    ["memory_doctor", { repository: "o/r" }],
    ["memory_stats", { repository: "o/r" }],
    ["memory_gc", { repository: "o/r" }],
    ["memory_suggest", { repository: "o/r", files: "src/index.ts" }],
    ["memory_verify", { repository: "o/r", id: 7, fact: "fact" }],
    ["memory_diff", { repository: "o/r", id: 7, content: "fact" }],
    ["memory_size", { repository: "o/r", content: "fact" }],
    ["tag_map_list", { repository: "o/r" }],
    ["memory_coverage", { repository: "o/r", directories: ["src/"] }],
  ])("%s requires read scope even with write scope", async (name, args) => {
    for (const scopes of [[], ["mcp:write"]]) {
      const seen: SeenCall[] = [];
      const client = await linkedClient(
        { api: stubApi({}, seen), apiToken: "test-token" },
        scopes,
      );
      try {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError).toBe(true);
        expect(firstText(result)).toContain("mcp:read required");
        expect(errorCode(result)).toBe("insufficient_scope");
        expect(seen).toEqual([]);
      } finally {
        await client.close();
      }
    }
  });

  test("writes are attributed to the authenticated login unless the agent names itself", async () => {
    const seen: SeenCall[] = [];
    const client = await linkedClient(
      { api: stubApi({}, seen), apiToken: "test-token" },
      "trusted-internal",
      "alice",
    );
    try {
      await client.callTool({
        name: "memory_add",
        arguments: { repository: "o/r", content: "fact" },
      });
      await client.callTool({
        name: "memory_update",
        arguments: { repository: "o/r", id: 7, tags: "area:cli" },
      });
      await client.callTool({
        name: "memory_deprecate",
        arguments: { repository: "o/r", ids: [7], source_agent: "amp:T-1" },
      });
      // Reads carry no writer.
      await client.callTool({
        name: "memory_list",
        arguments: { repository: "o/r" },
      });
    } finally {
      await client.close();
    }
    expect(
      seen.map((call) => [
        new URL(call.url).pathname,
        Schema.decodeUnknownSync(
          Schema.Struct({ source_agent: Schema.optionalKey(Schema.String) }),
        )(call.body).source_agent,
      ]),
    ).toEqual([
      ["/product/add", "mcp:alice"],
      ["/product/update", "mcp:alice"],
      ["/product/deprecate", "amp:T-1"],
      ["/product/list", undefined],
    ]);
  });

  test("initialize sends the workflow as instructions, with the signed-in owner", async () => {
    const bindings = { api: stubApi({}, []), apiToken: "test-token" };
    const signedIn = await linkedClient(bindings, "trusted-internal", "alice");
    const internal = await linkedClient(bindings);
    try {
      expect(signedIn.getInstructions()).toContain("list_repositories");
      expect(signedIn.getInstructions()).toContain("alice/<name>");
      expect(internal.getInstructions()).toContain("list_repositories");
      expect(internal.getInstructions()).not.toContain("signed in");
    } finally {
      await signedIn.close();
      await internal.close();
    }
  });

  test("guide returns the initialize instructions, without scopes or an API call", async () => {
    const seen: SeenCall[] = [];
    const client = await linkedClient(
      { api: stubApi({}, seen), apiToken: "test-token" },
      [],
      "alice",
    );
    try {
      expect(client.getServerVersion()?.description).toContain("guide");
      const result = await client.callTool({ name: "guide" });
      expect(result.isError).toBeFalsy();
      expect(firstText(result)).toBe(client.getInstructions());
      expect(firstText(result)).toContain("alice/<name>");
      expect(seen).toHaveLength(0);
    } finally {
      await client.close();
    }
  });

  test("memory_get carries all metadata through the encoded API response", async () => {
    const client = await linkedClient({
      api: stubApi(
        {
          "/product/get": {
            status: 200,
            body: encodeResponse(PRODUCT_OPERATIONS.get.response, {
              ok: true,
              result: { repository: "o/r", count: 1, results: [FULL_ROW] },
            }),
          },
        },
        [],
      ),
      apiToken: "test-token",
    });
    const result = await client.callTool({
      name: "memory_get",
      arguments: { repository: "o/r", ids: [7] },
    });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(firstText(result))).toEqual([
      { repository: "o/r", count: 1, results: [FULL_ROW] },
    ]);
  });

  test("memory_restore surfaces a stale revision conflict instead of reporting success", async () => {
    const client = await linkedClient({
      api: stubApi(
        {
          "/product/restore": {
            status: 409,
            body: { ok: false, error: "Memory changed concurrently; retry." },
          },
        },
        [],
      ),
      apiToken: "test-token",
    });
    try {
      const result = await client.callTool({
        name: "memory_restore",
        arguments: {
          repository: "o/r",
          id: 7,
          revision_id: 11,
          expected_update_count: 3,
        },
      });
      expect(result.isError).toBe(true);
      expect(firstText(result)).toContain("Memory changed concurrently");
      expect(errorCode(result)).toBe("conflict");
    } finally {
      await client.close();
    }
  });

  test.each(["x".repeat(65), "é".repeat(33)])(
    "MCP and API reject oversized namespaces before fetching: %s",
    async (repository) => {
      const seen: SeenCall[] = [];
      const args = { repository, ids: [7] };
      expect(decodeRequest(PRODUCT_OPERATIONS.get.request, args).ok).toBe(
        false,
      );
      const client = await linkedClient({
        api: stubApi({}, seen),
        apiToken: "test-token",
      });
      const result = await client.callTool({
        name: "memory_get",
        arguments: args,
      });
      expect(result.isError).toBe(true);
      expect(firstText(result)).toContain("64 UTF-8 bytes");
      expect(seen).toHaveLength(0);
    },
  );

  test("tool discovery preserves shared field descriptions and constraints", async () => {
    const client = await linkedClient({
      api: stubApi({}, []),
      apiToken: "test-token",
    });
    const { tools } = await client.listTools();
    // Every product route, plus guide.
    expect(tools).toHaveLength(Object.keys(PRODUCT_OPERATIONS).length + 1);
    // Amp's code mode names only a server's first eight tools, alphabetically.
    expect(tools.map((tool) => tool.name).toSorted()[0]).toBe("guide");
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "memory_doctor",
        "memory_stats",
        "memory_gc",
        "memory_deprecate",
        "memory_delete_many",
      ]),
    );
    expect(tools.map((tool) => tool.name)).not.toEqual(
      expect.arrayContaining(["memory_migrate", "memory_import"]),
    );
    const get = tools.find((tool) => tool.name === "memory_get");
    expect(JSON.stringify(get?.inputSchema)).toContain("64 UTF-8 bytes");
    const add = tools.find((tool) => tool.name === "memory_add");
    expect(JSON.stringify(add?.inputSchema)).toContain("weak match refuses");
    const deleteMany = tools.find((tool) => tool.name === "memory_delete_many");
    expect(deleteMany?.description).toContain("Permanently deletes");
    expect(tools.filter((tool) => !tool.title)).toEqual([]);
    const hints = Object.fromEntries(
      tools.map((tool) => [
        tool.name,
        [
          tool.annotations?.readOnlyHint,
          tool.annotations?.destructiveHint,
          tool.annotations?.idempotentHint,
          tool.annotations?.openWorldHint,
        ],
      ]),
    );
    // Reads: read-only. Writes: whether they destroy data and whether a
    // repeat changes anything. No tool reaches outside this server.
    expect(hints).toMatchObject({
      memory_query: [true, undefined, undefined, false],
      memory_size: [true, undefined, undefined, false],
      tag_map_list: [true, undefined, undefined, false],
      memory_add: [false, false, false, false],
      memory_update: [false, true, false, false],
      memory_deprecate: [false, false, true, false],
      memory_delete: [false, true, true, false],
      memory_delete_many: [false, true, true, false],
      tag_map_set: [false, true, true, false],
    });
    const readOnly = tools
      .filter((tool) => tool.annotations?.readOnlyHint)
      .map((tool) => tool.name)
      .toSorted();
    expect(readOnly).toHaveLength(15);
    expect(readOnly).not.toEqual(
      expect.arrayContaining([
        "memory_add",
        "memory_restore",
        "tag_map_delete",
      ]),
    );
  });

  test("list inputs accept arrays and reach the API as comma-separated strings", async () => {
    const seen: SeenCall[] = [];
    const client = await linkedClient({
      api: stubApi({}, seen),
      apiToken: "test-token",
    });
    try {
      await client.callTool({
        name: "memory_suggest",
        arguments: { repository: "o/r", files: ["src/a.ts", "src/b.ts"] },
      });
      await client.callTool({
        name: "memory_update",
        arguments: {
          repository: "o/r",
          id: 7,
          add_tags: ["area:cli", "kind:x"],
        },
      });
      const empty = await client.callTool({
        name: "tag_map_set",
        arguments: { repository: "o/r", path_prefix: "src", tags: [] },
      });
      expect(empty.isError).toBe(true);
    } finally {
      await client.close();
    }
    expect(seen.map((call) => call.body)).toEqual([
      { repository: "o/r", files: "src/a.ts,src/b.ts" },
      {
        repository: "o/r",
        id: 7,
        add_tags: "area:cli,kind:x",
        source_agent: "mcp",
      },
    ]);
  });

  test("the route selects its response schema and rejects a different operation result", async () => {
    const api = stubApi(
      {
        "/product/get": {
          status: 200,
          body: {
            ok: true,
            result: {
              deleted_from: "o/r",
              id: 7,
              deleted: true,
              existed: true,
            },
          },
        },
      },
      [],
    );
    await expect(
      postProduct(api, "token", "get", { repository: "o/r", ids: [7] }),
    ).rejects.toThrow("invalid response");
  });

  test("memory_query preserves actionable API query guidance for the agent", async () => {
    const guidance =
      "Full-text query could not be parsed. Use simpler words and remove FTS punctuation or operators.";
    const client = await linkedClient({
      api: stubApi(
        {
          "/product/query": {
            status: 400,
            body: { ok: false, error: guidance },
          },
        },
        [],
      ),
      apiToken: "test-token",
    });
    const result = await client.callTool({
      name: "memory_query",
      arguments: { repository: "o/r", query: "botched*query" },
    });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toBe(guidance);
    expect(errorCode(result)).toBe("invalid_request");
  });

  test("memory_verify maps 404 to a not-found tool error", async () => {
    const seen: SeenCall[] = [];
    const client = await linkedClient({
      api: stubApi(
        {
          "/product/verify": {
            status: 404,
            body: {
              ok: false,
              error: "No memory found with id 9 in repository 'o/r'.",
            },
          },
        },
        seen,
      ),
      apiToken: "test-token",
    });
    const result = await client.callTool({
      name: "memory_verify",
      arguments: { repository: "o/r", id: 9, fact: "fact" },
    });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toBe(
      "No memory found with id 9 in repository 'o/r'.",
    );
    expect(errorCode(result)).toBe("not_found");
  });

  test("memory_add maps 400 upsert refusal to a tool error", async () => {
    const seen: SeenCall[] = [];
    const client = await linkedClient({
      api: stubApi(
        {
          "/product/add": {
            status: 400,
            body: {
              ok: false,
              error:
                "No record matches the upsert query strongly enough to update",
            },
          },
        },
        seen,
      ),
      apiToken: "test-token",
    });
    const result = await client.callTool({
      name: "memory_add",
      arguments: {
        repository: "o/r",
        content: "something new",
        upsert_match: "something",
      },
    });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain("strongly enough to update");
    expect(errorMeta(result)).toEqual({ code: "invalid_request" });
  });

  test("memory_add passes a duplicate refusal on with the existing memory's id", async () => {
    const message =
      "Memory #7 already states nearly the same thing (text_overlap 0.875, at or above 0.78). Nothing was written.";
    const client = await linkedClient({
      api: stubApi(
        {
          "/product/add": {
            status: 400,
            body: {
              ok: false,
              error: message,
              code: "duplicate",
              existing_id: 7,
            },
          },
        },
        [],
      ),
      apiToken: "test-token",
    });
    try {
      const result = await client.callTool({
        name: "memory_add",
        arguments: { repository: "o/r", content: "deploy with bun" },
      });
      expect(result.isError).toBe(true);
      expect(firstText(result)).toBe(message);
      expect(errorMeta(result)).toEqual({ code: "duplicate", existing_id: 7 });
    } finally {
      await client.close();
    }
  });

  test("memory_size returns an over-budget report as a result, not an error", async () => {
    const size = {
      ...SIZE,
      bytes: 2088,
      within_budget: false,
      over_by_bytes: 88,
      remaining_bytes: -88,
      parts: { content: 2068, tags: 20, context: 0 },
    };
    const seen: SeenCall[] = [];
    const client = await linkedClient({
      api: stubApi(
        {
          "/product/size": {
            status: 200,
            body: { ok: true, result: { size } },
          },
        },
        seen,
      ),
      apiToken: "test-token",
    });
    const result = await client.callTool({
      name: "memory_size",
      arguments: { repository: "o/r", content: "x".repeat(600) },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ size });
    expect(JSON.parse(firstText(result))).toEqual([{ size }]);
  });

  test("bearer-shaped 401 without ok flag maps to a tool error", async () => {
    const seen: SeenCall[] = [];
    const client = await linkedClient({
      api: stubApi(
        { "/product/delete": { status: 401, body: { error: "Unauthorized" } } },
        seen,
      ),
      apiToken: "bad-token",
    });
    const result = await client.callTool({
      name: "memory_delete",
      arguments: { repository: "o/r", id: 7 },
    });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain("Unauthorized");
    expect(errorCode(result)).toBe("unauthorized");
  });

  test("non-JSON api body maps to a tool error", async () => {
    const seen: SeenCall[] = [];
    const client = await linkedClient({
      api: stubApi(
        {
          "/product/list": {
            status: 500,
            body: null,
            raw: "<html>boom</html>",
          },
        },
        seen,
      ),
      apiToken: "test-token",
    });
    const result = await client.callTool({
      name: "memory_list",
      arguments: { repository: "o/r" },
    });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain("non-JSON");
    expect(errorCode(result)).toBe("upstream_error");
  });
});
