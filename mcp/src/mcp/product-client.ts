import {
  decodeResponse,
  PRODUCT_OPERATIONS,
  productRoutePath,
  ErrorBodySchema,
  SimpleErrorBodySchema,
} from "@machine-memory/contract";
import type {
  ProductRoute,
  ProductRequest,
  ProductResponse,
  JsonValue,
} from "@machine-memory/contract";

/** Minimal fetch surface over the API worker (service binding at runtime). */
export type ApiFetcher = {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
};

/**
 * Stable codes a script can branch on instead of matching message text.
 * Tool errors carry one in `_meta["machine-memory/error"].code`.
 */
export type ToolErrorCode =
  | "invalid_request"
  | "unauthorized"
  | "insufficient_scope"
  | "not_found"
  | "conflict"
  | "duplicate"
  | "upstream_error"
  | "internal_error";

function codeForStatus(status: number): ToolErrorCode {
  switch (status) {
    case 400:
      return "invalid_request";
    case 401:
      return "unauthorized";
    case 403:
      return "insufficient_scope";
    case 404:
      return "not_found";
    case 409:
      return "conflict";
    default:
      return "upstream_error";
  }
}

export class ProductApiError extends Error {
  readonly code: ToolErrorCode;
  /** With code duplicate: the active memory that already states the fact. */
  readonly existingId: number | undefined;
  constructor(code: ToolErrorCode, message: string, existingId?: number) {
    super(message);
    this.name = "ProductApiError";
    this.code = code;
    this.existingId = existingId;
  }
}

function failureError(status: number, body: JsonValue): ProductApiError {
  // SAFETY: failure bodies are small JSON objects; decode is total.
  const failure = decodeResponse(ErrorBodySchema, body, "mcp/product");
  if (failure !== undefined) {
    return failure.code === "duplicate"
      ? new ProductApiError("duplicate", failure.error, failure.existing_id)
      : new ProductApiError(codeForStatus(status), failure.error);
  }
  const simple = decodeResponse(SimpleErrorBodySchema, body, "mcp/product");
  return new ProductApiError(
    codeForStatus(status),
    simple?.error ?? `API product route returned HTTP ${status}.`,
  );
}

async function readProductBody(response: Response): Promise<JsonValue> {
  const text = await response.text();
  try {
    // SAFETY: parsed payload is validated against the contract success or
    // failure schema before any field is read.
    return JSON.parse(text) as JsonValue;
  } catch {
    throw new ProductApiError(
      "upstream_error",
      `API product route returned non-JSON HTTP ${response.status}.`,
    );
  }
}

/**
 * POST a wire-shaped body to an API product route and decode the success
 * envelope. Throws ProductApiError with the API's failure message and a code
 * for its HTTP status; tools return both as a tool error.
 */
export async function postProduct<R extends ProductRoute>(
  api: ApiFetcher,
  token: string,
  route: R,
  body: ProductRequest<NoInfer<R>>,
): Promise<ProductResponse<R>> {
  const label = `mcp/product/${route}`;
  const operation = PRODUCT_OPERATIONS[route];
  let response: Response;
  try {
    response = await api.fetch(
      `https://product.internal${productRoutePath(route)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      },
    );
  } catch (error) {
    throw new ProductApiError(
      "upstream_error",
      error instanceof Error
        ? `API product route unreachable: ${error.message}`
        : "API product route unreachable.",
    );
  }
  const json = await readProductBody(response);
  if (!response.ok) {
    throw failureError(response.status, json);
  }
  const success = decodeResponse(operation.response, json, label);
  if (success === undefined) {
    throw new ProductApiError(
      "upstream_error",
      "API product route returned an invalid response.",
    );
  }
  // SAFETY: TypeScript loses the indexed route/response correlation when decoding the union.
  // The schema selected above belongs to this exact route.
  return success;
}
