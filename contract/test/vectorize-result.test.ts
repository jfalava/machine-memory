import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { VectorizeSearchResultSchema } from "../src/index";

describe("Vectorize result contract", () => {
  it("accepts absent metadata and preserves supplied JSON metadata", () => {
    const result = {
      count: 2,
      matches: [
        { id: "7", score: 0.8 },
        {
          id: "8",
          score: 0.7,
          metadata: { status: "active", custom: [1, true] },
        },
      ],
    };
    expect(Schema.decodeSync(VectorizeSearchResultSchema)(result)).toEqual(
      result,
    );
  });
  it.each([
    [{ count: 1, matches: [{ id: "7", score: "0.8" }] }, "Expected number"],
    [{ count: 1, matches: [{ id: "", score: 0.8 }] }, "length of at least 1"],
    [{ count: -1, matches: [] }, "greater than or equal to 0"],
    [
      { count: 1, matches: [{ id: "7", score: Infinity }] },
      "Expected a finite number",
    ],
    [
      { count: 1, matches: [{ id: "7", score: 0.8, metadata: [] }] },
      "Expected object",
    ],
    [{ arbitrary: "json" }, "Missing key"],
  ])("rejects malformed results: %j", (body, message) => {
    expect(() =>
      Schema.decodeUnknownSync(VectorizeSearchResultSchema)(body),
    ).toThrow(message);
  });
});
