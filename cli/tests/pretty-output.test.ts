import { stripVTControlCharacters } from "node:util";

import { makeUi } from "@jfalava/ui-effect-cli/style";
import { describe, expect, it } from "vitest";

import { renderPretty } from "@/cli/human/pretty";

const unicode = makeUi({ glyphs: "unicode", color: false });
const ascii = makeUi({ glyphs: "ascii", color: false });

describe("pretty output", () => {
  it("renders memory results as a readable table", () => {
    const output = renderPretty(
      "query",
      [
        {
          id: 7,
          memory_type: "decision",
          certainty: "verified",
          tags: "cli,output",
          content: "Use a human renderer for terminal users",
        },
      ],
      unicode,
    );

    expect(output).toContain("Search results");
    expect(output).toContain("CERTAINTY");
    expect(output).toContain("Use a human renderer for terminal");
    expect(output).toContain("users");
    expect(output).not.toContain('"memory_type"');
  });

  it("wraps wide memory rows to a consistent table width", () => {
    const output = renderPretty(
      "list",
      [
        {
          id: 7,
          memory_type: "decision",
          certainty: "verified",
          tags: "area:cli,topic:output,kind:decision,terminal,rendering",
          content:
            "This is deliberately long content that should wrap across multiple lines without breaking the table layout for a human terminal reader.",
        },
      ],
      unicode,
    );
    const tableLines = output
      .split("\n")
      .filter((line) => /[┌│└]/u.test(line))
      .map((line) => stripVTControlCharacters(line));
    const rowSeparators = output
      .split("\n")
      .filter((line) => line.includes("├"));

    expect(tableLines.length).toBeGreaterThan(4);
    expect(new Set(tableLines.map((line) => line.length)).size).toBe(1);
    expect(rowSeparators.length).toBe(1);
    expect(output).not.toMatch(/[╔╤╟╚╧]/u);
    expect(output).toContain("This is deliberately long content");
  });

  it("renders help as conventional command sections", () => {
    const output = renderPretty(
      "help",
      {
        name: "machine-memory",
        description: "Persistent project-scoped memory for LLM agents.",
        database: "Use exactly one of --local or --remote.",
        global_options: {
          pretty: "Render human-readable output for machine commands.",
        },
        commands: {
          help: "Show this help message",
          query: {
            usage: "query <search_term> [--remote]",
          },
          remote: {
            setup: {
              usage: "remote setup",
              description: "Store remote credentials.",
            },
          },
        },
      },
      unicode,
    );

    expect(output).toContain("Commands");
    expect(output).toContain("  help");
    expect(output).toContain("    Show this help message");
    expect(output).toContain("  query");
    expect(output).toContain("    Usage: query <search_term> [--remote]");
    expect(output).toContain("  remote setup");
    expect(output).toContain("Global options");
    expect(output).toContain("  --pretty");
    expect(output).not.toContain("COMMAND");
    expect(output).not.toContain("┌");
  });

  it("renders a memory detail as labeled fields", () => {
    const output = renderPretty(
      "get",
      {
        repository: "owner/name",
        count: 1,
        results: [
          {
            id: 3,
            content: "Keep output stable",
            memory_type: "decision",
            certainty: "verified",
            tags: "cli",
            refs: ["docs/output"],
          },
        ],
      },
      unicode,
    );

    expect(output).toContain("Memory #3");
    expect(output).toContain("Content");
    expect(output).toContain("Keep output stable");
    expect(output).toContain("• docs/output");
  });

  it("draws only ASCII with the ascii glyph set", () => {
    const output = renderPretty(
      "query",
      {
        search_term: "backend",
        results: [
          {
            id: 7,
            memory_type: "decision",
            certainty: "verified",
            tags: null,
            content:
              "This deliberately long content runs past the cell limit so the renderer has to cut it short and mark the cut with an ellipsis at the end of the cell.",
          },
        ],
      },
      ascii,
    );

    expect(output).toContain('Search results for "backend"');
    expect(output).toMatch(/^ {2}\+-+\+/m);
    expect(output).toContain("...");
    expect(output).not.toMatch(/[^\n -~]/u);
  });

  it("drops terminal control sequences from stored memory text", () => {
    const escape = String.fromCharCode(27);
    const bell = String.fromCharCode(7);
    const output = renderPretty(
      "list",
      [
        {
          id: 1,
          memory_type: "gotcha",
          certainty: "verified",
          tags: `cli,${escape}]0;retitled${bell}`,
          content: `before ${escape}]52;c;ZXZpbA==${bell} ${escape}[2J after`,
        },
      ],
      unicode,
    );

    expect(output).toContain("before");
    expect(output).toContain("after");
    expect(output).not.toContain(escape);
    expect(output).not.toContain(bell);
  });
});
