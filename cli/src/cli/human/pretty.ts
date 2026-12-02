import { retainedOutput } from "@jfalava/ui-effect-cli/sanitize";
import type { Ui } from "@jfalava/ui-effect-cli/style";
import {
  compact as compactCell,
  renderKeyValues as keyValueLines,
  renderTable as tableLines,
  titleCase,
  wrapText,
} from "@jfalava/ui-effect-cli/table";

import {
  isJsonArray,
  jsonBoolean,
  jsonNumber,
  jsonObject,
  jsonString,
} from "../../json";
import type { JsonObject, JsonValue } from "../../json";
import { usesAscii } from "./ui";

const MAX_CELL_WIDTH = 64;
const MAX_CONTENT_WIDTH = 96;
const MAX_TABLE_WIDTH = 160;

function isObject(value: JsonValue | undefined): value is JsonObject {
  return jsonObject(value) !== undefined;
}

/**
 * Memory content is written by agents and other people. Keep colour and OSC 8
 * links, drop every other control character, so stored text cannot retitle the
 * window, write the clipboard or clear the reader's screen.
 */
function sanitize(value: JsonValue): JsonValue {
  if (typeof value === "string") {
    return retainedOutput(value);
  }
  if (isJsonArray(value)) {
    return value.map(sanitize);
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, sanitize(item)]),
    );
  }
  return value;
}

function compactScalar(value: JsonValue | undefined, ui: Ui): string {
  const string = jsonString(value);
  if (string !== undefined) {
    return string;
  }
  const number = jsonNumber(value);
  if (number !== undefined) {
    return String(number);
  }
  const boolean = jsonBoolean(value);
  if (boolean !== undefined) {
    return String(boolean);
  }
  return ui.glyphs.none;
}

function terminalTextWidth(indentLength: number): number {
  return Math.max(24, (process.stdout.columns ?? 100) - indentLength - 2);
}

function renderHelpText(indent: string, value: string): string[] {
  return wrapText(value, terminalTextWidth(indent.length)).map(
    (line) => indent + line,
  );
}

function renderHelpUsage(indent: string, usage: string): string[] {
  const prefix = indent + "  Usage: ";
  const continuation = indent + "         ";
  return wrapText(usage, terminalTextWidth(prefix.length)).map((line, index) =>
    index === 0 ? prefix + line : continuation + line,
  );
}

function renderHelpChildren(name: string, value: JsonObject): string[] {
  const childLines: string[] = [];
  for (const [childName, childValue] of Object.entries(value)) {
    if (
      childName === "usage" ||
      childName === "description" ||
      childName === "notes"
    ) {
      continue;
    }
    if (childLines.length > 0) {
      childLines.push("");
    }
    childLines.push(...renderHelpCommand(name + " " + childName, childValue));
  }
  return childLines;
}

function renderHelpCommand(
  name: string,
  value: JsonValue,
  indent = "  ",
): string[] {
  const lines = [indent + name];
  const string = jsonString(value);
  if (string !== undefined) {
    return lines.concat(renderHelpText(indent + "  ", string));
  }
  if (!isObject(value)) {
    return lines;
  }

  const usage = jsonString(value.usage);
  const description = jsonString(value.description);
  const notes = jsonString(value.notes);
  if (usage) {
    lines.push(...renderHelpUsage(indent, usage));
  }
  for (const text of [description, notes]) {
    if (text) {
      lines.push(...renderHelpText(indent + "  ", text));
    }
  }
  if (!usage && !description) {
    const childLines = renderHelpChildren(name, value);
    return childLines.length > 0 ? childLines : lines;
  }
  return lines;
}

/** Memory tables keep fixed ID, type and certainty columns; tags and content share the rest. */
function columnWidths(headers: string[], maxWidth: number | undefined) {
  const terminalWidth = process.stdout.columns || 100;
  const width = Math.min(maxWidth ?? terminalWidth - 2, terminalWidth - 2);
  const available = Math.max(
    headers.length * 4,
    width - headers.length * 3 - 1,
  );
  if (headers.length !== 5) {
    return headers.map(() =>
      Math.max(8, Math.floor(available / headers.length)),
    );
  }
  const identityWidth = Math.min(6 + 12 + 12, available - headers.length * 4);
  const remaining = Math.max(8, available - identityWidth);
  const tagsWidth = Math.max(8, Math.min(26, Math.floor(remaining * 0.35)));
  return [6, 12, 12, tagsWidth, Math.max(8, remaining - tagsWidth)];
}

function renderTable(
  ui: Ui,
  headers: string[],
  rows: string[][],
  options: { maxWidth?: number } = {},
): string[] {
  return tableLines(headers, rows, {
    ui,
    maxWidth: options.maxWidth,
    widths: columnWidths(headers, options.maxWidth),
    maxCellLength: MAX_CONTENT_WIDTH,
  });
}

function memoryRows(value: JsonValue | undefined): JsonObject[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(isObject);
}

function bulletLines(ui: Ui, items: readonly JsonValue[]): string[] {
  return items.map(
    (item) => `  ${ui.glyphs.bullet} ${compactCell(item, 160, ui)}`,
  );
}

function renderMemoryTable(
  ui: Ui,
  rows: JsonObject[],
  heading: string,
): string[] {
  const compact = (value: JsonValue | undefined, max = MAX_CELL_WIDTH) =>
    compactCell(value, max, ui);
  return [
    ui.heading(heading),
    ui.muted(`  ${rows.length} ${rows.length === 1 ? "memory" : "memories"}`),
    "",
    ...renderTable(
      ui,
      ["ID", "TYPE", "CERTAINTY", "TAGS", "CONTENT"],
      rows.map((row) => [
        compact(row.id),
        compact(row.memory_type),
        compact(row.certainty),
        compact(row.tags),
        compact(row.content, MAX_CONTENT_WIDTH),
      ]),
      { maxWidth: MAX_TABLE_WIDTH },
    ),
  ];
}

const DETAIL_KEYS = [
  "content",
  "memory_type",
  "certainty",
  "status",
  "tags",
  "context",
  "repository",
  "created_at",
  "updated_at",
  "source_agent",
  "last_updated_by",
  "update_count",
  "refs",
  "expires_after_days",
  "superseded_by",
];

function renderMemoryDetail(ui: Ui, row: JsonObject): string[] {
  const lines = [ui.heading(`Memory #${compactCell(row.id, 64, ui)}`), ""];
  const present = Object.fromEntries(
    DETAIL_KEYS.values()
      .filter((key) => Object.hasOwn(row, key))
      .map((key) => [key, row[key]]),
  );
  lines.push(...keyValueLines(present, ui));
  for (const [key, value] of Object.entries(present)) {
    if (!isJsonArray(value) && !isObject(value)) {
      continue;
    }
    lines.push("", ui.muted(titleCase(key)));
    if (isJsonArray(value)) {
      lines.push(
        ...(value.length === 0 ? [ui.muted("  None")] : bulletLines(ui, value)),
      );
    } else {
      lines.push(...keyValueLines(value, ui));
    }
  }
  return lines;
}

function quoted(ui: Ui, text: string): string {
  return usesAscii(ui) ? `"${text}"` : `“${text}”`;
}

function renderSearch(ui: Ui, command: string, value: JsonValue): string[] {
  const payload = isObject(value) ? value : undefined;
  const rows = payload ? memoryRows(payload.results) : memoryRows(value);
  const heading =
    command === "query"
      ? `Search results${payload?.search_term ? ` for ${quoted(ui, compactCell(payload.search_term, 80, ui))}` : ""}`
      : `${titleCase(command)} results`;
  const lines = renderMemoryTable(ui, rows, heading);
  const metadata = payload
    ? Object.fromEntries(
        Object.entries(payload).filter(
          ([key, item]) =>
            !["results", "score_weights", "neighborhood"].includes(key) &&
            !Array.isArray(item) &&
            !isObject(item),
        ),
      )
    : {};
  const metadataLines = keyValueLines(metadata, ui);
  if (metadataLines.length > 0) {
    lines.splice(1, 0, ...metadataLines, "");
  }
  if (payload?.score_weights && isObject(payload.score_weights)) {
    lines.push(
      "",
      ui.muted("Score weights"),
      ...keyValueLines(payload.score_weights, ui),
    );
  }
  return lines;
}

function doctorFindingLines(ui: Ui, kind: string, items: readonly JsonValue[]) {
  return [
    "",
    ui.muted(titleCase(kind)),
    ...renderTable(
      ui,
      ["ID", "DETAIL", "SUGGESTED COMMAND"],
      items.flatMap((item) =>
        isObject(item)
          ? [
              [
                compactCell(item.id ?? item.keep_id ?? item.stale_id, 64, ui),
                compactCell(
                  item.content ?? item.kind ?? item.reason ?? item.thread_key,
                  64,
                  ui,
                ),
                compactCell(item.suggested_command, 120, ui),
              ],
            ]
          : [],
      ),
      { maxWidth: 120 },
    ),
  ];
}

function renderDoctor(ui: Ui, value: JsonObject): string[] {
  const summary = isObject(value.summary) ? value.summary : {};
  const findingEntries = isObject(value.findings)
    ? Object.entries(value.findings).filter(([, item]) => Array.isArray(item))
    : [];
  const total = findingEntries.reduce(
    (count, [, items]) => count + (Array.isArray(items) ? items.length : 0),
    0,
  );
  const lines = [
    ui.heading("Memory doctor"),
    "",
    `  ${total} finding${total === 1 ? "" : "s"}`,
  ];
  const summaryLines = keyValueLines(summary, ui);
  if (summaryLines.length > 0) {
    lines.push("", ...summaryLines);
  }
  for (const [kind, items] of findingEntries) {
    if (isJsonArray(items) && items.length > 0) {
      lines.push(...doctorFindingLines(ui, kind, items));
    }
  }
  const suggested = Array.isArray(value.suggested_commands)
    ? value.suggested_commands
    : [];
  if (suggested.length > 0) {
    lines.push(
      "",
      ui.muted("Suggested commands"),
      ...suggested.map((item) => `  ${ui.glyphs.bullet} ${String(item)}`),
    );
  }
  return lines;
}

function renderStats(ui: Ui, value: JsonObject): string[] {
  const lines = [
    ui.heading("Memory statistics"),
    "",
    ...keyValueLines(value, ui),
  ];
  for (const key of [
    "breakdown_by_memory_type",
    "breakdown_by_certainty",
    "tag_frequency_map",
  ]) {
    const item = value[key];
    if (!isObject(item)) {
      continue;
    }
    lines.push(
      "",
      ui.muted(titleCase(key)),
      ...renderTable(
        ui,
        ["VALUE", "COUNT"],
        Object.entries(item).map(([name, count]) => [
          name,
          compactCell(count, 64, ui),
        ]),
      ),
    );
  }
  return lines;
}

function isMemoryResultArray(
  value: readonly JsonValue[],
): value is JsonObject[] {
  const rows = memoryRows(value);
  return (
    rows.length === value.length &&
    rows.some((row) => Object.hasOwn(row, "content"))
  );
}

function renderGenericArray(
  ui: Ui,
  command: string,
  value: readonly JsonValue[],
): string[] {
  if (isMemoryResultArray(value)) {
    return renderMemoryTable(ui, value, `${titleCase(command)} results`);
  }
  return [
    ui.heading(titleCase(command)),
    "",
    ...(value.length === 0
      ? [ui.muted("  No results.")]
      : bulletLines(ui, value)),
  ];
}

function renderGenericObjectArray(
  ui: Ui,
  value: readonly JsonValue[],
): string[] {
  const rows = memoryRows(value);
  if (rows.length === value.length && rows.length > 0) {
    const fields = Object.keys(rows[0] ?? {}).slice(0, 5);
    return renderTable(
      ui,
      fields,
      rows.map((row) =>
        fields.map((field) => compactCell(row[field], MAX_CELL_WIDTH, ui)),
      ),
    );
  }
  return value.length === 0 ? [ui.muted("  None")] : bulletLines(ui, value);
}

function renderGenericObject(
  ui: Ui,
  command: string,
  value: JsonObject,
): string[] {
  const lines = [
    ui.heading(titleCase(command)),
    "",
    ...keyValueLines(value, ui),
  ];
  for (const [key, item] of Object.entries(value)) {
    if (!isJsonArray(item) && !isObject(item)) {
      continue;
    }
    lines.push(
      "",
      ui.muted(titleCase(key)),
      ...(isJsonArray(item)
        ? renderGenericObjectArray(ui, item)
        : keyValueLines(item, ui)),
    );
  }
  return lines;
}

function renderGeneric(ui: Ui, command: string, value: JsonValue): string[] {
  if (isJsonArray(value)) {
    return renderGenericArray(ui, command, value);
  }
  if (isObject(value)) {
    return renderGenericObject(ui, command, value);
  }
  return [
    ui.heading(titleCase(command)),
    "",
    `  ${compactCell(value, 160, ui)}`,
  ];
}

function renderHelpCommands(ui: Ui, commands: JsonObject): string[] {
  const lines = [ui.muted("Commands")];
  Object.entries(commands).forEach(([command, item], index) => {
    if (index > 0) {
      lines.push("");
    }
    lines.push(...renderHelpCommand(command, item));
  });
  return lines;
}

function renderHelpOptions(ui: Ui, globalOptions: JsonObject): string[] {
  const lines = [ui.muted("Global options")];
  for (const [option, description] of Object.entries(globalOptions)) {
    lines.push(
      "  --" + option,
      ...renderHelpText("    ", compactScalar(description, ui)),
    );
  }
  return lines;
}

function renderHelp(ui: Ui, value: JsonObject): string[] {
  const commands = isObject(value.commands) ? value.commands : {};
  const globalOptions = isObject(value.global_options)
    ? value.global_options
    : {};
  const name = jsonString(value.name) ?? "machine-memory";
  const description = jsonString(value.description);
  const database = jsonString(value.database);
  const lines = [ui.heading(name)];
  if (description) {
    lines.push("", ...renderHelpText("  ", description));
  }
  if (database) {
    lines.push("", ui.muted("Database"), ...renderHelpText("  ", database));
  }
  if (Object.keys(commands).length > 0) {
    lines.push("", ...renderHelpCommands(ui, commands));
  }
  if (Object.keys(globalOptions).length > 0) {
    lines.push("", ...renderHelpOptions(ui, globalOptions));
  }
  lines.push(
    "",
    ui.muted("Use --pretty for human-readable machine-command output."),
  );
  return lines;
}

function renderGet(ui: Ui, value: JsonValue): string[] {
  if (!isObject(value)) {
    return renderGeneric(ui, "get", value);
  }
  const rows = memoryRows(value.results);
  const [only] = rows;
  // One memory is read in full; several are compared in a table.
  const lines =
    rows.length === 1 && only
      ? renderMemoryDetail(ui, only)
      : renderMemoryTable(ui, rows, "Memories");
  if (Array.isArray(value.missing_ids) && value.missing_ids.length > 0) {
    lines.push("", `  Missing IDs  ${value.missing_ids.join(", ")}`);
  }
  return lines;
}

function renderVersion(ui: Ui, value: JsonValue): string[] | undefined {
  return isObject(value) && Object.hasOwn(value, "version")
    ? [
        ui.heading("machine-memory"),
        `  Version  ${compactCell(value.version, 64, ui)}`,
      ]
    : undefined;
}

type Renderer = (ui: Ui, value: JsonValue) => string[] | undefined;

function objectRenderer(
  renderer: (ui: Ui, value: JsonObject) => string[],
): Renderer {
  return (ui, value) => (isObject(value) ? renderer(ui, value) : undefined);
}

function searchRenderer(command: string): Renderer {
  return (ui, value) => renderSearch(ui, command, value);
}

const specializedRenderers = new Map<string, Renderer>([
  ["version", renderVersion],
  ["help", objectRenderer(renderHelp)],
  ["query", searchRenderer("query")],
  ["list", searchRenderer("list")],
  ["suggest", searchRenderer("suggest")],
  ["sweep", searchRenderer("sweep")],
  ["get", renderGet],
  [
    "export",
    (ui, value) =>
      renderMemoryTable(
        ui,
        memoryRows(isObject(value) ? value.results : value),
        "Exported memories",
      ),
  ],
  ["doctor", objectRenderer(renderDoctor)],
  ["stats", objectRenderer(renderStats)],
]);

/** A machine command's JSON result as terminal text for --pretty. */
export function renderPretty(
  command: string,
  value: JsonValue,
  ui: Ui,
): string {
  const safe = sanitize(value);
  return (
    specializedRenderers.get(command)?.(ui, safe) ??
    renderGeneric(ui, command, safe)
  ).join("\n");
}
