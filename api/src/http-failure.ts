import { encodeResponse, ErrorBodySchema } from "@machine-memory/contract";
import type { ErrorBody } from "@machine-memory/contract";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

/** An expected client error, rendered by `recoverHttpFailure` as `{ ok: false, error, ...}`. */
export class HttpFailure extends Schema.TaggedError<HttpFailure>()(
  "HttpFailure",
  {
    status: Schema.Literals([400, 404, 409]),
    error: Schema.String,
    code: Schema.optionalKey(Schema.Literal("duplicate")),
    existing_id: Schema.optionalKey(Schema.Int),
  },
) {}

export const badRequest = (error: string) =>
  Effect.fail(new HttpFailure({ status: 400, error }));

/** An add refused because the active memory `existingId` already states it. */
export const duplicate = (error: string, existingId: number) =>
  Effect.fail(
    new HttpFailure({
      status: 400,
      error,
      code: "duplicate",
      existing_id: existingId,
    }),
  );

export const notFound = (error: string) =>
  Effect.fail(new HttpFailure({ status: 404, error }));

export const conflict = (error: string) =>
  Effect.fail(new HttpFailure({ status: 409, error }));

export const recoverHttpFailure = <E, R>(
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  effect.pipe(
    Effect.catchIf(Schema.is(HttpFailure), (failure) => {
      const body: ErrorBody =
        failure.code === "duplicate" && failure.existing_id !== undefined
          ? {
              ok: false,
              error: failure.error,
              code: failure.code,
              existing_id: failure.existing_id,
            }
          : { ok: false, error: failure.error };
      return HttpServerResponse.json(encodeResponse(ErrorBodySchema, body), {
        status: failure.status,
      });
    }),
  );
