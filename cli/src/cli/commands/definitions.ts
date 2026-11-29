import { Effect } from "effect";
import { Command } from "effect/cli";
import pc from "picocolors";

import { VERSION } from "../../constants";
import { jsonNumber, jsonString } from "../../json";
import type { JsonObject } from "../../json";
import { upgrade } from "../../upgrade";
import type { UpgradeProgress, UpgradeOptions } from "../../upgrade";
import { commandHelpPayload } from "../help";
import {
  booleanFlag,
  booleanSpec,
  effectCommand,
  outputConfig,
  outputSpecs,
  positionalArgs,
  stringFlag,
  stringSpec,
} from "../runtime/command";
import {
  outputModeForPretty,
  prettyOutput,
  printCommandOutput,
} from "../runtime/output";
import { handleCheckpointCommand } from "./checkpoint";
import { handleCoverageCommand } from "./coverage";
import { handleDeleteCommand } from "./delete";
import { handleDiffCommand } from "./diff";
import { handleDoctorCommand } from "./doctor";
import { handleExportCommand } from "./export";
import { handleGcCommand } from "./gc";
import { handleGetCommand } from "./get";
import { handleHistoryCommand, handleRestoreCommand } from "./history";
import { handleInitCommand } from "./init";
import { localCommand } from "./local";
import { handleImportCommand, handleStatsCommand } from "./maintenance";
import {
  handleListCommand,
  handleQueryCommand,
  handleSuggestCommand,
  handleSweepCommand,
} from "./memory-read";
import {
  handleAddCommand,
  handleDeprecateCommand,
  handleUpdateCommand,
  withCheckpointReminder,
} from "./memory-write";
import { handleMigrateCommand } from "./migrate";
import { handleIndexCommand, handleReindexCommand } from "./reindex";
import { remoteCommand } from "./remote";
import { repoCommand } from "./repo";
import { handleSizeCommand } from "./size";
import { handleTagMapCommand } from "./tag-map";
import { handleVerifyCommand } from "./verify";

const addCommand = effectCommand(
  "add",
  {
    args: positionalArgs(),
    "from-file": stringFlag("from-file"),
    "upsert-match": stringFlag("upsert-match"),
    "update-id": stringFlag("update-id"),
    "create-new": booleanFlag("create-new"),
    "allow-drop": booleanFlag("allow-drop"),
    "upsert-threshold": stringFlag("upsert-threshold"),
    "dry-run": booleanFlag("dry-run"),
    "emit-candidate": stringFlag("emit-candidate"),
    path: stringFlag("path"),
    tags: stringFlag("tags"),
    context: stringFlag("context"),
    type: stringFlag("type"),
    certainty: stringFlag("certainty"),
    evidence: stringFlag("evidence"),
    "validation-gaps": stringFlag("validation-gaps"),
    "source-agent": stringFlag("source-agent"),
    refs: stringFlag("refs"),
    "expires-after-days": stringFlag("expires-after-days"),
    ...outputConfig(),
  },
  [
    stringSpec("from-file"),
    stringSpec("upsert-match"),
    stringSpec("update-id"),
    booleanSpec("create-new"),
    booleanSpec("allow-drop"),
    stringSpec("upsert-threshold"),
    booleanSpec("dry-run"),
    stringSpec("emit-candidate"),
    stringSpec("path"),
    stringSpec("tags"),
    stringSpec("context"),
    stringSpec("type"),
    stringSpec("certainty"),
    stringSpec("evidence"),
    stringSpec("validation-gaps"),
    stringSpec("source-agent"),
    stringSpec("refs"),
    stringSpec("expires-after-days"),
    ...outputSpecs,
  ],
  "write",
  withCheckpointReminder(handleAddCommand),
);

const queryCommand = effectCommand(
  "query",
  {
    args: positionalArgs(),
    tags: stringFlag("tags"),
    type: stringFlag("type"),
    certainty: stringFlag("certainty"),
    "include-deprecated": booleanFlag("include-deprecated"),
    limit: stringFlag("limit"),
    "explain-score": booleanFlag("explain-score"),
    semantic: booleanFlag("semantic"),
    hybrid: booleanFlag("hybrid"),
    ...outputConfig(),
  },
  [
    stringSpec("tags"),
    stringSpec("type"),
    stringSpec("certainty"),
    booleanSpec("include-deprecated"),
    stringSpec("limit"),
    booleanSpec("explain-score"),
    booleanSpec("semantic"),
    booleanSpec("hybrid"),
    ...outputSpecs,
  ],
  "read",
  handleQueryCommand,
);

const listCommand = effectCommand(
  "list",
  {
    args: positionalArgs(),
    tags: stringFlag("tags"),
    type: stringFlag("type"),
    certainty: stringFlag("certainty"),
    status: stringFlag("status"),
    "include-deprecated": booleanFlag("include-deprecated"),
    limit: stringFlag("limit"),
    offset: stringFlag("offset"),
    by: stringFlag("by"),
    mine: booleanFlag("mine"),
    ...outputConfig(),
  },
  [
    stringSpec("tags"),
    stringSpec("type"),
    stringSpec("certainty"),
    stringSpec("status"),
    booleanSpec("include-deprecated"),
    stringSpec("limit"),
    stringSpec("offset"),
    stringSpec("by"),
    booleanSpec("mine"),
    ...outputSpecs,
  ],
  "read",
  handleListCommand,
);

const getCommand = effectCommand(
  "get",
  { args: positionalArgs(), ...outputConfig() },
  outputSpecs,
  "read",
  handleGetCommand,
);
const historyCommand = effectCommand(
  "history",
  {
    args: positionalArgs(),
    limit: stringFlag("limit"),
    offset: stringFlag("offset"),
    ...outputConfig(),
  },
  [stringSpec("limit"), stringSpec("offset"), ...outputSpecs],
  "read",
  handleHistoryCommand,
);
const updateCommand = effectCommand(
  "update",
  {
    args: positionalArgs(),
    match: stringFlag("match"),
    "from-file": stringFlag("from-file"),
    "dry-run": booleanFlag("dry-run"),
    tags: stringFlag("tags"),
    context: stringFlag("context"),
    type: stringFlag("type"),
    certainty: stringFlag("certainty"),
    evidence: stringFlag("evidence"),
    "validation-gaps": stringFlag("validation-gaps"),
    "updated-by": stringFlag("updated-by"),
    refs: stringFlag("refs"),
    "expires-after-days": stringFlag("expires-after-days"),
    "expected-update-count": stringFlag("expected-update-count"),
    "allow-drop": booleanFlag("allow-drop"),
    "add-tags": stringFlag("add-tags"),
    "remove-tags": stringFlag("remove-tags"),
    "clear-context": booleanFlag("clear-context"),
    "add-gap": stringFlag("add-gap"),
    "remove-gap": stringFlag("remove-gap"),
    ...outputConfig(),
  },
  [
    stringSpec("match"),
    stringSpec("from-file"),
    booleanSpec("dry-run"),
    stringSpec("tags"),
    stringSpec("context"),
    stringSpec("type"),
    stringSpec("certainty"),
    stringSpec("evidence"),
    stringSpec("validation-gaps"),
    stringSpec("updated-by"),
    stringSpec("refs"),
    stringSpec("expires-after-days"),
    stringSpec("expected-update-count"),
    booleanSpec("allow-drop"),
    stringSpec("add-tags"),
    stringSpec("remove-tags"),
    booleanSpec("clear-context"),
    stringSpec("add-gap"),
    stringSpec("remove-gap"),
    ...outputSpecs,
  ],
  "write",
  withCheckpointReminder(handleUpdateCommand),
);
const restoreCommand = effectCommand(
  "restore",
  {
    args: positionalArgs(),
    revision: stringFlag("revision"),
    "expected-update-count": stringFlag("expected-update-count"),
    ...outputConfig(),
  },
  [stringSpec("revision"), stringSpec("expected-update-count"), ...outputSpecs],
  "write",
  handleRestoreCommand,
);
const deprecateCommand = effectCommand(
  "deprecate",
  {
    args: positionalArgs(),
    match: stringFlag("match"),
    "superseded-by": stringFlag("superseded-by"),
    "updated-by": stringFlag("updated-by"),
    ...outputConfig(),
  },
  [
    stringSpec("match"),
    stringSpec("superseded-by"),
    stringSpec("updated-by"),
    ...outputSpecs,
  ],
  "write",
  withCheckpointReminder(handleDeprecateCommand),
);
const deleteCommand = effectCommand(
  "delete",
  { args: positionalArgs(), ...outputConfig() },
  outputSpecs,
  "write",
  handleDeleteCommand,
);

const suggestCommand = effectCommand(
  "suggest",
  {
    args: positionalArgs(),
    files: stringFlag("files"),
    "files-json": stringFlag("files-json"),
    tags: stringFlag("tags"),
    type: stringFlag("type"),
    certainty: stringFlag("certainty"),
    "include-deprecated": booleanFlag("include-deprecated"),
    limit: stringFlag("limit"),
    "explain-score": booleanFlag("explain-score"),
    ...outputConfig(),
  },
  [
    stringSpec("files"),
    stringSpec("files-json"),
    stringSpec("tags"),
    stringSpec("type"),
    stringSpec("certainty"),
    booleanSpec("include-deprecated"),
    stringSpec("limit"),
    booleanSpec("explain-score"),
    ...outputSpecs,
  ],
  "read",
  handleSuggestCommand,
);
const sweepCommand = effectCommand(
  "sweep",
  {
    args: positionalArgs(),
    files: stringFlag("files"),
    "files-json": stringFlag("files-json"),
    query: stringFlag("query"),
    tags: stringFlag("tags"),
    limit: stringFlag("limit"),
    ...outputConfig(),
  },
  [
    stringSpec("files"),
    stringSpec("files-json"),
    stringSpec("query"),
    stringSpec("tags"),
    stringSpec("limit"),
    ...outputSpecs,
  ],
  "read",
  handleSweepCommand,
);

const checkpointCommand = effectCommand(
  "checkpoint",
  {
    args: positionalArgs(),
    files: stringFlag("files"),
    "files-json": stringFlag("files-json"),
    query: stringFlag("query"),
    since: stringFlag("since"),
    limit: stringFlag("limit"),
    by: stringFlag("by"),
    mine: booleanFlag("mine"),
    "last-commit": booleanFlag("last-commit"),
    ...outputConfig(),
  },
  [
    stringSpec("files"),
    stringSpec("files-json"),
    stringSpec("query"),
    stringSpec("since"),
    stringSpec("limit"),
    stringSpec("by"),
    booleanSpec("mine"),
    booleanSpec("last-commit"),
    ...outputSpecs,
  ],
  "read",
  handleCheckpointCommand,
);

const doctorCommand = effectCommand(
  "doctor",
  {
    only: stringFlag("only"),
    since: stringFlag("since"),
    limit: stringFlag("limit"),
    offset: stringFlag("offset"),
    ...outputConfig(),
  },
  [
    stringSpec("only"),
    stringSpec("since"),
    stringSpec("limit"),
    stringSpec("offset"),
    ...outputSpecs,
  ],
  "read",
  handleDoctorCommand,
);
const verifyCommand = effectCommand(
  "verify",
  { args: positionalArgs(), ...outputConfig() },
  outputSpecs,
  "read",
  handleVerifyCommand,
);
const diffCommand = effectCommand(
  "diff",
  { args: positionalArgs(), ...outputConfig() },
  outputSpecs,
  "read",
  handleDiffCommand,
);
const coverageCommand = effectCommand(
  "coverage",
  { args: positionalArgs(), root: stringFlag("root"), ...outputConfig() },
  [stringSpec("root"), ...outputSpecs],
  "read",
  handleCoverageCommand,
);
const gcCommand = effectCommand(
  "gc",
  {
    args: positionalArgs(),
    "dry-run": booleanFlag("dry-run"),
    ...outputConfig(),
  },
  [booleanSpec("dry-run"), ...outputSpecs],
  "read",
  handleGcCommand,
);
const statsCommand = effectCommand(
  "stats",
  { ...outputConfig() },
  outputSpecs,
  "read",
  handleStatsCommand,
);
const sizeCommand = effectCommand(
  "size",
  {
    args: positionalArgs(),
    "from-file": stringFlag("from-file"),
    tags: stringFlag("tags"),
    context: stringFlag("context"),
    local: booleanFlag("local"),
    remote: booleanFlag("remote"),
    ...outputConfig(),
  },
  [
    stringSpec("from-file"),
    stringSpec("tags"),
    stringSpec("context"),
    booleanSpec("local"),
    booleanSpec("remote"),
    ...outputSpecs,
  ],
  undefined,
  handleSizeCommand,
);
const importCommand = effectCommand(
  "import",
  { args: positionalArgs(), review: booleanFlag("review"), ...outputConfig() },
  [booleanSpec("review"), ...outputSpecs],
  "write",
  handleImportCommand,
);
const reindexCommand = effectCommand(
  "reindex",
  {
    "failed-only": booleanFlag("failed-only"),
    unindexed: booleanFlag("unindexed"),
    id: stringFlag("id"),
    "all-repos": booleanFlag("all-repos"),
    ...outputConfig(),
  },
  [
    booleanSpec("failed-only"),
    booleanSpec("unindexed"),
    stringSpec("id"),
    booleanSpec("all-repos"),
    ...outputSpecs,
  ],
  "write",
  handleReindexCommand,
);
const indexCommand = effectCommand(
  "index",
  {
    args: positionalArgs(),
    "all-repos": booleanFlag("all-repos"),
    ...outputConfig(),
  },
  [booleanSpec("all-repos"), ...outputSpecs],
  "read",
  handleIndexCommand,
);
const exportCommand = effectCommand(
  "export",
  {
    args: positionalArgs(),
    tags: stringFlag("tags"),
    type: stringFlag("type"),
    certainty: stringFlag("certainty"),
    since: stringFlag("since"),
    by: stringFlag("by"),
    mine: booleanFlag("mine"),
    ...outputConfig(),
  },
  [
    stringSpec("tags"),
    stringSpec("type"),
    stringSpec("certainty"),
    stringSpec("since"),
    stringSpec("by"),
    booleanSpec("mine"),
    ...outputSpecs,
  ],
  "read",
  handleExportCommand,
);
const migrateCommand = effectCommand(
  "migrate",
  {},
  [],
  "write",
  handleMigrateCommand,
);
const tagMapCommand = effectCommand(
  "tag-map",
  { args: positionalArgs() },
  [],
  // list and suggest also need the table, which only a write connection adds
  // to an older local database.
  "write",
  handleTagMapCommand,
);
const initCommand = effectCommand(
  "init",
  {
    local: booleanFlag("local"),
    remote: booleanFlag("remote"),
    mcp: booleanFlag("mcp"),
  },
  [booleanSpec("local"), booleanSpec("remote"), booleanSpec("mcp")],
  undefined,
  handleInitCommand,
);

export const featureCommands = [
  addCommand,
  queryCommand,
  listCommand,
  getCommand,
  historyCommand,
  updateCommand,
  restoreCommand,
  deprecateCommand,
  deleteCommand,
  suggestCommand,
  sweepCommand,
  checkpointCommand,
  doctorCommand,
  verifyCommand,
  diffCommand,
  coverageCommand,
  gcCommand,
  statsCommand,
  sizeCommand,
  importCommand,
  reindexCommand,
  indexCommand,
  exportCommand,
  migrateCommand,
  tagMapCommand,
  initCommand,
  localCommand,
  remoteCommand,
  repoCommand,
] as const;

function printUpgradeProgress(progress: UpgradeProgress): void {
  switch (progress.phase) {
    case "checking":
      console.info(`  ${pc.cyan("…")} Checking for the latest release`);
      return;
    case "found":
      if (progress.updateAvailable) {
        console.info(
          `  ${pc.green("✓")} Found ${pc.cyan(`v${progress.latestVersion}`)} ${pc.dim(`(current v${progress.currentVersion})`)}`,
        );
      } else {
        console.info(
          `  ${pc.green("✓")} Already on the latest version ${pc.cyan(`v${progress.currentVersion}`)}`,
        );
      }
      return;
    case "downloading":
      console.info(
        `  ${pc.cyan("…")} Downloading ${pc.dim(progress.assetName)}`,
      );
      return;
    case "installing":
      console.info(`  ${pc.cyan("…")} Installing the new version`);
      return;
  }
}

function printUpgradeResult(result: JsonObject): void {
  if (result.message === "Already up to date") {
    console.info();
    console.info(pc.green(pc.bold("✓ machine-memory is up to date")));
    console.info();
    return;
  }

  console.info();
  console.info(pc.green(pc.bold("✓ machine-memory upgraded successfully")));
  console.info(
    `  ${pc.dim("Version")}  ${pc.cyan(`v${jsonString(result.from) ?? jsonNumber(result.from)?.toString() ?? "?"}`)} ${pc.dim("→")} ${pc.green(`v${jsonString(result.to) ?? jsonNumber(result.to)?.toString() ?? "?"}`)}`,
  );
  console.info();
}

function startUpgradeOutput(): UpgradeOptions {
  console.info();
  console.info(pc.bold("machine-memory upgrade"));
  console.info(`${pc.dim("Current")}  ${pc.cyan(`v${VERSION}`)}`);
  console.info();
  return { onProgress: printUpgradeProgress };
}

export function builtinCommands() {
  const helpCommand = Command.make(
    "help",
    { args: positionalArgs() },
    ({ args }) =>
      Effect.gen(function* () {
        const pretty = yield* prettyOutput;
        yield* Effect.sync(() =>
          printCommandOutput(
            { command: "help", outputMode: outputModeForPretty(pretty) },
            commandHelpPayload(args[0]),
          ),
        );
      }),
  );
  const versionCommand = Command.make("version", {}, () =>
    Effect.gen(function* () {
      const pretty = yield* prettyOutput;
      yield* Effect.sync(() =>
        printCommandOutput(
          { command: "version", outputMode: outputModeForPretty(pretty) },
          { version: VERSION },
        ),
      );
    }),
  );
  const upgradeCommand = Command.make("upgrade", {}, () =>
    Effect.sync(startUpgradeOutput).pipe(
      Effect.flatMap((options) => upgrade(options)),
      Effect.tap((result) => Effect.sync(() => printUpgradeResult(result))),
    ),
  );
  return [helpCommand, versionCommand, upgradeCommand] as const;
}
