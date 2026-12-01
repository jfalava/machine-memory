import {
  ErrorBodySchema,
  PRODUCT_ROUTES,
  productRoutePath,
} from "@machine-memory/contract";
import type { ProductRoute, JsonValue } from "@machine-memory/contract";
import { Effect, Predicate, Redacted } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";
import { describe, expect, test, vi } from "vitest";

import { classifyRestFailure, handleRestRequest } from "../src/rest-handlers";
import type { RestHandlers } from "../src/rest-handlers";

class TestFailure extends Schema.TaggedError<TestFailure>()("TestFailure", {
  message: Schema.String,
}) {}

const decodeErrorBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(ErrorBodySchema),
);

function responseErrorBody(response: HttpServerResponse.HttpServerResponse) {
  const body = response.body;
  if (!Predicate.isTagged(body, "Uint8Array")) {
    throw new Error(`Expected a JSON byte body, got ${body._tag}.`);
  }
  return decodeErrorBody(new TextDecoder().decode(body.body));
}

function setup(failingProduct?: RestHandlers<never>["handleProduct"]) {
  const ok = () => Effect.succeed(HttpServerResponse.jsonUnsafe({ ok: true }));
  const product = vi.fn<RestHandlers<never>["handleProduct"]>(
    failingProduct ?? ((_route: ProductRoute, _body: JsonValue) => ok()),
  );
  const vectorize = vi.fn<RestHandlers<never>["handleVectorizeSearch"]>(ok);
  const handlers: RestHandlers<never> = {
    expectedToken: Effect.succeed(Redacted.make("token")),
    handleQuery: ok,
    handleMigration: ok,
    handleMigrationLinks: ok,
    handleVectorizeSearch: vectorize,
    handleStatus: ok,
    handleProduct: product,
  };
  const call = (path: string, token = "token") =>
    Effect.runPromise(
      handleRestRequest(
        handlers,
        HttpServerRequest.fromWeb(
          new Request(`https://api.test${path}`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ repository: "o/r" }),
          }),
        ),
      ),
    );
  return { call, product, vectorize };
}

describe("REST product route catalog", () => {
  test.each(PRODUCT_ROUTES)(
    "dispatches %s using the shared route name",
    async (route) => {
      const { call, product, vectorize } = setup();
      expect((await call(productRoutePath(route))).status).toBe(200);
      expect(product).toHaveBeenCalledExactlyOnceWith(route, {
        repository: "o/r",
      });
      expect(vectorize).not.toHaveBeenCalled();
    },
  );
  test.each([
    "/product/unknown",
    "/product/toString",
    "/product/list_repositories",
    "/product/get/extra",
  ])("rejects unknown or obsolete route %s", async (path) => {
    const { call, product, vectorize } = setup();
    expect((await call(path)).status).toBe(404);
    expect(product).not.toHaveBeenCalled();
    expect(vectorize).not.toHaveBeenCalled();
  });
  test("auth still guards product dispatch", async () => {
    const { call, product } = setup();
    expect((await call("/product/get", "wrong")).status).toBe(401);
    expect(product).not.toHaveBeenCalled();
  });

  test("returns actionable guidance for correctable FTS failures", async () => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      const { call } = setup(() =>
        Effect.fail(
          new TestFailure({
            message: "SQLITE_ERROR: fts5: syntax error near '*'",
          }),
        ),
      );
      const response = await call("/product/query");
      expect(response.status).toBe(400);
      const body = responseErrorBody(response);
      expect(body.ok).toBe(false);
      expect(body.error).toContain("Use simpler words");
      expect(error).toHaveBeenCalledWith(
        "REST /product/query failed [fts-query].",
      );
    } finally {
      error.mockRestore();
    }
  });

  test("guides pattern failures without blaming input or leaking diagnostics", async () => {
    const failure = classifyRestFailure(
      new Error("SQLITE_ERROR: LIKE or GLOB pattern too complex"),
    );
    expect(failure).toMatchObject({
      status: 500,
      category: "pattern-complexity",
    });
    expect(failure.error).toContain("If machine-memory generated the pattern");

    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      const { call } = setup(() =>
        Effect.fail(
          new TestFailure({
            message: "unexpected secret=request-body-content",
          }),
        ),
      );
      const response = await call("/product/suggest");
      expect(response.status).toBe(500);
      expect(responseErrorBody(response)).toEqual({
        ok: false,
        error: "Internal server error.",
      });
      expect(error).not.toHaveBeenCalledWith(
        expect.stringContaining("request-body-content"),
      );
    } finally {
      error.mockRestore();
    }
  });
});
