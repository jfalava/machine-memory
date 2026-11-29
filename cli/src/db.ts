import { Database } from "bun:sqlite";
import type { SQLQueryBindings } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { Schema } from "effect";

import integritySql from "../../iac/migrations/0003_memory_integrity.sql" with { type: "text" };
import historySql from "../../iac/migrations/0004_memory_history.sql" with { type: "text" };
// 0005 only adds columns; ensureEvidenceColumns applies it idempotently here.
import evidenceTriggersSql from "../../iac/migrations/0006_memory_evidence_triggers.sql" with { type: "text" };
import embeddingBudgetSql from "../../iac/migrations/0007_embedding_budget.sql" with { type: "text" };
// 0008 and 0009 change the vector queue, which a local database does not have.
import pathTagMapSql from "../../iac/migrations/0010_path_tag_map.sql" with { type: "text" };
import { DB_PATH } from "./constants";
import { jsonObject, jsonString } from "./json";
import { repositoryForCurrentDirectory } from "./repository";

const SCHEMA_VERSION = 7;
const BUSY_TIMEOUT_MS = Number(
  process.env["MACHINE_MEMORY_BUSY_TIMEOUT_MS"] ?? 5000,
);
const BUSY_RETRIES = Number(process.env["MACHINE_MEMORY_BUSY_RETRIES"] ?? 6);
const BUSY_BACKOFF_MS = Number(
  process.env["MACHINE_MEMORY_BUSY_BACKOFF_MS"] ?? 25,
);

export type DbAccessMode = "read" | "write";
export type SqlQueryBinding = SQLQueryBindings;

export function ensureDb(mode: DbAccessMode = "write"): Database {
  const dir = dirname(DB_PATH);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  const instance = new Database(DB_PATH);
  runWithRetry(
    instance,
    `PRAGMA busy_timeout = ${Math.max(0, BUSY_TIMEOUT_MS)}`,
  );

  if (mode === "write") {
    migrateSchema(instance);
  } else {
    ensureSchemaReadable(instance);
    runWithRetry(instance, "PRAGMA query_only = ON");
  }

  return instance;
}

export function runWithRetry(
  database: Database,
  sql: string,
  params: SQLQueryBindings[] = [],
) {
  return withBusyRetry(() => database.run(sql, params));
}

export function getWithRetry(
  database: Database,
  sql: string,
  params: SQLQueryBindings[] = [],
) {
  return withBusyRetry(() => database.query(sql).get(...params));
}

export function allWithRetry(
  database: Database,
  sql: string,
  params: SQLQueryBindings[] = [],
) {
  return withBusyRetry(() => database.query(sql).all(...params));
}

function withBusyRetry<T>(operation: () => T): T {
  let attempts = 0;
  for (;;) {
    try {
      return operation();
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !isBusyError(error) ||
        attempts >= BUSY_RETRIES
      ) {
        throw error;
      }
      attempts += 1;
      const backoffMs = BUSY_BACKOFF_MS * 2 ** (attempts - 1);
      Bun.sleepSync(Math.min(1000, Math.max(1, backoffMs)));
    }
  }
}

function isBusyError(err: Error): boolean {
  if (
    ("code" in err && err.code === "SQLITE_BUSY") ||
    ("code" in err && err.code === "SQLITE_LOCKED")
  ) {
    return true;
  }
  return err.message.toLowerCase().includes("database is locked");
}

function getUserVersion(database: Database): number {
  // SAFETY: PRAGMA user_version yields one row with user_version, or no row when unset.
  const row = getWithRetry(database, "PRAGMA user_version") as
    | { user_version?: unknown }
    | undefined;
  const parsed = Number(row?.user_version ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function tableExists(database: Database, tableName: string): boolean {
  const row = getWithRetry(
    database,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [tableName],
  );
  return Boolean(row);
}

function listMemoryColumns(
  database: Database,
  table: "memories" | "memory_history" = "memories",
): Set<string> {
  const rows = Schema.decodeUnknownSync(Schema.Array(Schema.Json))(
    allWithRetry(database, `PRAGMA table_info(${table})`),
  );
  return new Set(
    rows
      .map((row) => jsonString(jsonObject(row)?.name) ?? "")
      .filter((columnName) => columnName.length > 0),
  );
}

function migrateSchema(database: Database) {
  const currentVersion = getUserVersion(database);
  if (currentVersion >= SCHEMA_VERSION && isSchemaReady(database)) {
    return;
  }

  // journal_mode cannot be changed while a transaction is active.
  runWithRetry(database, "PRAGMA journal_mode=WAL");
  runWithRetry(database, "BEGIN IMMEDIATE");
  try {
    runWithRetry(
      database,
      `
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repository TEXT NOT NULL,
        content TEXT NOT NULL,
        tags TEXT DEFAULT '',
        context TEXT DEFAULT '',
        memory_type TEXT NOT NULL DEFAULT 'convention',
        status TEXT NOT NULL DEFAULT 'active',
        superseded_by INTEGER,
        source_agent TEXT DEFAULT '',
        last_updated_by TEXT DEFAULT '',
        update_count INTEGER NOT NULL DEFAULT 0,
        certainty TEXT NOT NULL DEFAULT 'inferred',
        refs TEXT NOT NULL DEFAULT '[]',
        expires_after_days INTEGER,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      )
    `,
    );

    ensureMemoryTableColumns(database);

    const needsFtsRebuild = !tableExists(database, "memories_fts");
    runWithRetry(
      database,
      `
      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts
      USING fts5(content, tags, context, content='memories', content_rowid='id')
    `,
    );
    runWithRetry(
      database,
      `
      CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
        INSERT INTO memories_fts(rowid, content, tags, context)
        VALUES (new.id, new.content, new.tags, new.context);
      END
    `,
    );
    runWithRetry(
      database,
      `
      CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, content, tags, context)
        VALUES ('delete', old.id, old.content, old.tags, old.context);
      END
    `,
    );
    runWithRetry(
      database,
      `
      CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, content, tags, context)
        VALUES ('delete', old.id, old.content, old.tags, old.context);
        INSERT INTO memories_fts(rowid, content, tags, context)
        VALUES (new.id, new.content, new.tags, new.context);
      END
    `,
    );
    if (needsFtsRebuild) {
      runWithRetry(
        database,
        "INSERT INTO memories_fts(memories_fts) VALUES ('rebuild')",
      );
    }
    applyMigrationSql(database);
    runWithRetry(database, "COMMIT");
  } catch (error) {
    try {
      runWithRetry(database, "ROLLBACK");
    } catch {
      // A failed rollback must not hide the error that caused it.
    }
    throw error;
  }
}

/** SQLite and D1 enforce the same write invariants, including concurrent writes. */
function applyMigrationSql(database: Database) {
  database.exec(`${integritySql}\n${historySql}`);
  ensureEvidenceColumns(database, "memory_history");
  database.exec(
    `${evidenceTriggersSql}\n${embeddingBudgetSql}\n${pathTagMapSql}\nPRAGMA user_version = ${SCHEMA_VERSION};`,
  );
}

function ensureSchemaReadable(database: Database) {
  if (!tableExists(database, "memories")) {
    migrateSchema(database);
    return;
  }
  if (!isSchemaReady(database)) {
    throw new Error(
      "Database schema is outdated. Run 'machine-memory migrate' using a write-capable command.",
    );
  }
}

function isSchemaReady(database: Database): boolean {
  if (
    !tableExists(database, "memories_fts") ||
    !tableExists(database, "memory_history")
  ) {
    return false;
  }
  const columns = listMemoryColumns(database);
  const required = [
    "memory_type",
    "status",
    "superseded_by",
    "source_agent",
    "last_updated_by",
    "update_count",
    "certainty",
    "refs",
    "expires_after_days",
    "repository",
    ...EVIDENCE_COLUMNS,
  ];
  const historyColumns = listMemoryColumns(database, "memory_history");
  return (
    required.every((columnName) => columns.has(columnName)) &&
    EVIDENCE_COLUMNS.every((columnName) => historyColumns.has(columnName))
  );
}

function ensureMemoryTableColumns(database: Database) {
  const columns = listMemoryColumns(database);

  const migrations: { name: string; sql: string }[] = [
    {
      name: "memory_type",
      sql: "ALTER TABLE memories ADD COLUMN memory_type TEXT NOT NULL DEFAULT 'convention'",
    },
    {
      name: "status",
      sql: "ALTER TABLE memories ADD COLUMN status TEXT NOT NULL DEFAULT 'active'",
    },
    {
      name: "superseded_by",
      sql: "ALTER TABLE memories ADD COLUMN superseded_by INTEGER",
    },
    {
      name: "source_agent",
      sql: "ALTER TABLE memories ADD COLUMN source_agent TEXT DEFAULT ''",
    },
    {
      name: "last_updated_by",
      sql: "ALTER TABLE memories ADD COLUMN last_updated_by TEXT DEFAULT ''",
    },
    {
      name: "update_count",
      sql: "ALTER TABLE memories ADD COLUMN update_count INTEGER NOT NULL DEFAULT 0",
    },
    {
      name: "certainty",
      sql: "ALTER TABLE memories ADD COLUMN certainty TEXT NOT NULL DEFAULT 'inferred'",
    },
    {
      name: "refs",
      sql: "ALTER TABLE memories ADD COLUMN refs TEXT NOT NULL DEFAULT '[]'",
    },
    {
      name: "expires_after_days",
      sql: "ALTER TABLE memories ADD COLUMN expires_after_days INTEGER",
    },
    {
      name: "repository",
      sql: "ALTER TABLE memories ADD COLUMN repository TEXT",
    },
  ];

  for (const migration of migrations) {
    if (!columns.has(migration.name)) {
      runWithRetry(database, migration.sql);
    }
  }
  ensureEvidenceColumns(database, "memories");

  ensureRepository(database);

  // Migrate legacy certainty values to the current vocabulary.
  runWithRetry(
    database,
    `UPDATE memories
       SET certainty = CASE certainty
         WHEN 'hard' THEN 'verified'
         WHEN 'soft' THEN 'inferred'
         WHEN 'uncertain' THEN 'speculative'
         ELSE certainty
       END
     WHERE certainty IN ('hard', 'soft', 'uncertain')`,
  );
}

const EVIDENCE_COLUMNS = ["evidence", "validation_gaps"] as const;

/** Mirrors iac/migrations/0005_memory_evidence.sql without failing on rerun. */
function ensureEvidenceColumns(
  database: Database,
  table: "memories" | "memory_history",
) {
  const columns = listMemoryColumns(database, table);
  for (const column of EVIDENCE_COLUMNS) {
    if (!columns.has(column)) {
      runWithRetry(
        database,
        `ALTER TABLE ${table} ADD COLUMN ${column} TEXT NOT NULL DEFAULT '[]'`,
      );
    }
  }
}

function ensureRepository(database: Database) {
  runWithRetry(
    database,
    "UPDATE memories SET repository = ? WHERE repository IS NULL",
    [repositoryForCurrentDirectory()],
  );
  runWithRetry(
    database,
    `
    CREATE TRIGGER IF NOT EXISTS memories_repository_required
    BEFORE INSERT ON memories
    WHEN NEW.repository IS NULL OR trim(NEW.repository) = ''
    BEGIN
      SELECT RAISE(ABORT, 'repository is required');
    END
  `,
  );
  runWithRetry(
    database,
    `
    CREATE TRIGGER IF NOT EXISTS memories_repository_update_required
    BEFORE UPDATE OF repository ON memories
    WHEN NEW.repository IS NULL OR trim(NEW.repository) = ''
    BEGIN
      SELECT RAISE(ABORT, 'repository is required');
    END
  `,
  );
}
