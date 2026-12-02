import { ProductApiError } from "./product-client";
import type { ErrorToolResult, StructuredToolResult } from "./types";

/**
 * `structuredContent` is the route result, matching the tool's outputSchema.
 * The text block keeps the older `[result]` JSON for clients that read text.
 */
export function structuredResult<T extends Record<string, unknown>>(
  result: T,
): StructuredToolResult<T> {
  return {
    content: [{ type: "text", text: JSON.stringify([result], null, 2) }],
    structuredContent: result,
  };
}

/**
 * The message as text; the code in `_meta` for scripts that branch on it, with
 * the memory a duplicate add names as `existing_id`.
 */
export function errorResult(cause: unknown): ErrorToolResult {
  const known = cause instanceof ProductApiError ? cause : undefined;
  const code = known?.code ?? "internal_error";
  const error =
    known?.existingId === undefined
      ? { code }
      : { code, existing_id: known.existingId };
  return {
    content: [
      {
        type: "text",
        text: cause instanceof Error ? cause.message : "Internal server error.",
      },
    ],
    _meta: {
      "machine-memory/error": error,
    },
    isError: true,
  };
}
