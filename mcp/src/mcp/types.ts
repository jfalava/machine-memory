import type { ApiFetcher, ToolErrorCode } from "./product-client";

/**
 * API-only gateway bindings. The MCP worker holds no D1, Vectorize, or
 * Workers AI bindings of its own — every tool POSTs to the API worker's
 * `/product/*` routes over the `api` service binding, authorized with the
 * same bearer token the API enforces on all routes.
 */
export type McpBindings = {
  readonly api: ApiFetcher;
  readonly apiToken: string;
};

/** OAuth scopes guarding MCP tools: reads need `read`, mutations need `write`. */
export const MCP_SCOPES = { read: "mcp:read", write: "mcp:write" } as const;
export type McpScope = (typeof MCP_SCOPES)[keyof typeof MCP_SCOPES];

export type TextToolResult = {
  readonly content: Array<{ readonly type: "text"; readonly text: string }>;
};

export type StructuredToolResult<T> = TextToolResult & {
  readonly structuredContent: T;
};

export type ErrorToolResult = TextToolResult & {
  readonly isError: true;
  readonly _meta: {
    readonly "machine-memory/error": {
      readonly code: ToolErrorCode;
      readonly existing_id?: number;
    };
  };
};
