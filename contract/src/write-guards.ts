import { Schema } from "effect";

import { NEAR_DUPLICATE_THRESHOLD, normalizeTags } from "./doctor";
import type { JsonValue } from "./json";
import {
  UPSERT_MIN_SIMILARITY,
  VALIDATION_GAP_MAX_CHARS,
  VALIDATION_GAPS_MAX,
} from "./literals";
import type { MemoryType } from "./literals";
import { compareMemoryFact, factTerms, jaccardSimilarity } from "./ranking";
import { reviewsDependents } from "./reconcile";
import { extractQueryIdentifiers } from "./search";

/**
 * Rules that decide whether a write goes through. The CLI and the API both
 * call them, so a refusal reads the same from either.
 */

/** The stored tags after adding and removing comma-separated tags. */
export function editTags(
  current: string,
  edits: { readonly add?: string; readonly remove?: string },
): string {
  const removed = new Set(normalizeTags(edits.remove ?? ""));
  return normalizeTags(`${current},${edits.add ?? ""}`)
    .filter((tag) => !removed.has(tag))
    .join(",");
}

export type ValidationGapEdit = {
  readonly gaps: string[];
  /** Why the edit cannot be applied; the gaps are then unchanged. */
  readonly error: string | undefined;
};

/**
 * The stored validation gaps after appending new ones and removing others by
 * their exact text. Removing a gap that is not stored is an error, because the
 * caller believes something about the record that is not true.
 */
export function editValidationGaps(
  current: readonly string[],
  edits: {
    readonly add?: readonly string[];
    readonly remove?: readonly string[];
  },
): ValidationGapEdit {
  const remove = (edits.remove ?? []).map((gap) => gap.trim());
  const missing = remove.filter((gap) => !current.includes(gap));
  if (missing.length > 0) {
    return {
      gaps: [...current],
      error: `No stored validation gap reads ${missing.map((gap) => JSON.stringify(gap)).join(", ")}. Stored gaps: ${JSON.stringify(current)}.`,
    };
  }
  const gaps = current.filter((gap) => !remove.includes(gap));
  for (const gap of (edits.add ?? []).map((value) => value.trim())) {
    if (!gaps.includes(gap)) {
      gaps.push(gap);
    }
  }
  const invalid =
    gaps.length > VALIDATION_GAPS_MAX ||
    gaps.some((gap) => gap === "" || gap.length > VALIDATION_GAP_MAX_CHARS);
  return {
    gaps: invalid ? [...current] : gaps,
    error: invalid
      ? `A memory holds at most ${VALIDATION_GAPS_MAX} nonblank validation gaps of at most ${VALIDATION_GAP_MAX_CHARS} characters.`
      : undefined,
  };
}

/** A replacement keeping fewer than this share of the stored terms is a different fact. */
export const REPLACEMENT_MIN_OVERLAP = 0.15;
/** Below this many stored terms the share is noise: "Use bun." to "Use pnpm." is a normal edit. */
const REPLACEMENT_MIN_STORED_TERMS = 6;
const GUARD_IDENTIFIERS_CHECKED = 12;
const HOLDER_IDS_SHOWN = 3;

/**
 * The name an identifier stands for, without a trailing value or version:
 * `MAX_BYTES=2000` and `bun@1.3.2` are still present when the number changes.
 * Versions, dates and other tokens without a name return undefined; they
 * change legitimately and must not block an update.
 */
function identifierName(identifier: string): string | undefined {
  const name = identifier.split(/[=@]/)[0] ?? "";
  return /^\d/.test(name) || (name.match(/[a-z]/g) ?? []).length < 3
    ? undefined
    : name;
}

/**
 * Named things (paths, flags, symbols) of the stored content that the new
 * content no longer mentions, lowercased, at most twelve.
 */
export function droppedNames(previous: string, next: string): string[] {
  const nextLower = next.toLowerCase();
  return namesOf(previous)
    .filter((name) => !nextLower.includes(name))
    .slice(0, GUARD_IDENTIFIERS_CHECKED);
}

/** The named things a text mentions, lowercased, each once. */
function namesOf(text: string): string[] {
  const names: string[] = [];
  for (const identifier of extractQueryIdentifiers(text)) {
    const name = identifierName(identifier);
    if (name !== undefined && !names.includes(name)) {
      names.push(name);
    }
  }
  return names;
}

/** For each dropped name, the other active records whose content still carries it. */
export type NameHolders = ReadonlyMap<string, readonly number[]>;

/** The other active records of the repository whose content carries the name j.value. */
const NAME_HOLDERS_FROM = `FROM memories m
  WHERE m.repository = ? AND m.status = 'active' AND m.id != ?
    AND instr(lower(m.content), j.value) > 0`;

/** One row per name: the ids of the other active records that contain it. */
export function nameHoldersQuery(input: {
  readonly repository: string;
  readonly excludeId: number;
  readonly names: readonly string[];
}) {
  return {
    sql: `SELECT j.value AS name,
      (SELECT group_concat(m.id) ${NAME_HOLDERS_FROM}) AS ids
      FROM json_each(?) j`,
    params: [input.repository, input.excludeId, JSON.stringify(input.names)],
  };
}

/** Recheck the successor inside the write so two concurrent retirements cannot point at each other. */
export function successorClause(
  repository: string,
  id: number | null | undefined,
  revision?: number,
) {
  if (id === undefined || id === null) {
    return { sql: "", params: [] };
  }
  return {
    sql: ` AND EXISTS (SELECT 1 FROM memories successor WHERE successor.repository = ? AND successor.id = ? AND successor.status = 'active' AND successor.superseded_by IS NULL${revision === undefined ? "" : " AND successor.update_count = ?"})`,
    params:
      revision === undefined ? [repository, id] : [repository, id, revision],
  };
}

/**
 * A WHERE condition for the update itself: every name the replacement drops
 * because other records hold it (ReplacementAssessment.held_names) is still
 * held. Checking in the same statement as the write keeps a concurrent write
 * from removing the last holder between the guard's read and this update.
 * Undefined when the update relies on no holder.
 */
export function namesStillHeldCondition(input: {
  readonly repository: string;
  readonly excludeId: number;
  readonly names: readonly string[];
}) {
  return input.names.length === 0
    ? undefined
    : {
        sql: `NOT EXISTS (SELECT 1 FROM json_each(?) j
          WHERE NOT EXISTS (SELECT 1 ${NAME_HOLDERS_FROM}))`,
        params: [
          JSON.stringify(input.names),
          input.repository,
          input.excludeId,
        ],
      };
}

/**
 * The newest memory id in any repository. An add reads it with its
 * near-duplicate check; ids come from AUTOINCREMENT, so every memory added
 * after that has a greater id.
 */
export const NEWEST_MEMORY_ID_SQL =
  "SELECT COALESCE(MAX(id), 0) AS id FROM memories";

/**
 * Wraps a query for an add's neighbours, which must select `fts_rank`, so the
 * same statement reads the newest memory id. One statement sees one snapshot:
 * a memory is either among the rows searched or has an id above `newest_id`.
 * Always returns a row; without neighbours, its `id` is null.
 */
export function withNewestMemoryId(neighboursSql: string): string {
  return `SELECT newest.id AS newest_id, neighbours.*
    FROM (${NEWEST_MEMORY_ID_SQL}) AS newest
    LEFT JOIN (${neighboursSql}) AS neighbours ON TRUE
    ORDER BY neighbours.fts_rank`;
}

/**
 * A WHERE condition for the insert itself: no active memory joined the
 * repository after the add read `seenId`, so the near-duplicate check saw
 * every memory the new one could repeat. A memory added in between makes the
 * insert write nothing; the add is refused and can run again.
 */
export function noMemoryAddedSinceCondition(input: {
  readonly repository: string;
  readonly seenId: number;
}) {
  return {
    sql: `NOT EXISTS (SELECT 1 FROM memories
      WHERE id > ? AND repository = ? AND status = 'active')`,
    params: [input.seenId, input.repository],
  };
}

/** Why an add wrote nothing when noMemoryAddedSinceCondition failed. */
export const CONCURRENT_ADD_REFUSAL =
  "Another memory was added to this repository while this add checked for near-duplicates, so nothing was written. Run the add again; it checks against the new memory.";

const NameHolderRowSchema = Schema.Struct({
  name: Schema.String,
  ids: Schema.NullOr(Schema.String),
});

export function nameHoldersFromRows(rows: readonly JsonValue[]): NameHolders {
  const holders = new Map<string, number[]>();
  for (const raw of rows) {
    const row = Schema.decodeUnknownSync(NameHolderRowSchema)(raw);
    if (row.ids !== null && row.ids !== "") {
      holders.set(row.name, row.ids.split(",").map(Number));
    }
  }
  return holders;
}

const REVIEW_NAMES_CHECKED = 24;
/**
 * A shared name points at a dependent only while few records carry it: a name
 * half the repository mentions says nothing about which record relies on this one.
 */
const REVIEW_NAME_MAX_HOLDERS = 3;
/**
 * One shared name, usually a file path or a flag, says the record is about the
 * same place, not that it relies on the premise. Two names do: measured on the
 * updates of this repository, one-name candidates were 44 of 56 and mostly unrelated.
 */
const REVIEW_MIN_SHARED_NAMES = 2;
const REVIEW_CANDIDATES_LIMIT = 5;

/** The names of a changed or retired premise to look up in other records. */
export function reviewNames(text: string): string[] {
  return namesOf(text).slice(0, REVIEW_NAMES_CHECKED);
}

/**
 * Whether content refers to memory `id`: `#12`, `record 12`, `memory 12`, or
 * `(12)` and `(11, 12)`. Ids under ten are not read from a bare `(1)`, which
 * is usually a list marker.
 */
function citesMemory(content: string, id: number): boolean {
  const forms = [`#${id}(?!\\d)`, `\\b(?:record|memory)\\s+${id}(?![\\d.])`];
  if (id >= 10) {
    forms.push(`\\((?:#?\\d+,\\s*)*${id}(?:,\\s*#?\\d+)*\\)`);
  }
  return new RegExp(forms.join("|"), "i").test(content);
}

/**
 * The rows to judge as review candidates: the holders of a specific name, and
 * every other active record whose content may cite the premise by id.
 */
export function reviewCandidateRowsQuery(input: {
  readonly repository: string;
  readonly premiseId: number;
  readonly holders: NameHolders;
}) {
  const id = input.premiseId;
  return {
    sql: `SELECT m.* FROM memories m
      WHERE m.repository = ? AND m.status = 'active' AND m.id != ?
        AND (m.id IN (SELECT value FROM json_each(?))
          OR instr(m.content, ?) > 0 OR instr(m.content, ?) > 0
          OR instr(m.content, ?) > 0 OR instr(lower(m.content), ?) > 0
          OR instr(lower(m.content), ?) > 0)`,
    params: [
      input.repository,
      id,
      JSON.stringify([...specificHolders(input.holders).keys()]),
      `#${id}`,
      `(${id}`,
      `, ${id}`,
      `record ${id}`,
      `memory ${id}`,
    ],
  };
}

/** For each record that holds a specific name: those names, rarest first. */
function specificHolders(holders: NameHolders): Map<number, string[]> {
  const byRecord = new Map<number, string[]>();
  const specific = [...holders.entries()]
    .filter(([, ids]) => ids.length <= REVIEW_NAME_MAX_HOLDERS)
    .sort(([, left], [, right]) => left.length - right.length);
  for (const [name, ids] of specific) {
    for (const id of ids) {
      byRecord.set(id, [...(byRecord.get(id) ?? []), name]);
    }
  }
  return byRecord;
}

export type ReviewCandidate<Row> = {
  readonly row: Row;
  /** Names of the premise this record also mentions and few others do. */
  readonly shared_identifiers: string[];
  /** The record refers to the premise by id. */
  readonly cites: boolean;
};

/**
 * Other active records that may rely on a changed or retired premise: those
 * that cite it by id, then those that share at least two specific names with
 * it, most specific first.
 * `rows` come from reviewCandidateRowsQuery, one group per premise.
 */
export function selectReviewCandidates<
  Row extends { readonly id: number; readonly content: string },
>(
  premises: readonly {
    readonly id: number;
    readonly holders: NameHolders;
    readonly rows: readonly Row[];
  }[],
  exclude: ReadonlySet<number>,
): ReviewCandidate<Row>[] {
  const found = new Map<number, ReviewCandidate<Row> & { weight: number }>();
  for (const premise of premises) {
    const shared = specificHolders(premise.holders);
    for (const row of premise.rows) {
      const names = shared.get(row.id) ?? [];
      const cites = citesMemory(row.content, premise.id);
      if (
        exclude.has(row.id) ||
        found.has(row.id) ||
        !(cites || names.length >= REVIEW_MIN_SHARED_NAMES)
      ) {
        continue;
      }
      // A name one other record carries weighs 1, a name three carry 1/3.
      const weight = names.reduce(
        (sum, name) => sum + 1 / (premise.holders.get(name)?.length ?? 1),
        0,
      );
      found.set(row.id, { row, shared_identifiers: names, cites, weight });
    }
  }
  return [...found.values()]
    .sort(
      (left, right) =>
        Number(right.cites) - Number(left.cites) || right.weight - left.weight,
    )
    .slice(0, REVIEW_CANDIDATES_LIMIT)
    .map(({ row, shared_identifiers, cites }) => ({
      row,
      shared_identifiers,
      cites,
    }));
}

/** The name as the stored content spells it; names are compared in lower case. */
function storedSpelling(stored: string, name: string): string {
  const at = stored.toLowerCase().indexOf(name);
  const spelled = at < 0 ? name : stored.slice(at, at + name.length);
  return spelled.toLowerCase() === name ? spelled : name;
}

export type ReplacementAssessment = {
  readonly action: "update" | "refuse";
  /** Share of terms the stored and the new content have in common, 0 to 1. */
  readonly text_overlap: number;
  /** Dropped names that no other active record carries, as the stored content spells them. */
  readonly orphaned_identifiers: string[];
  /** Dropped names other records still carry, with up to three of their ids. */
  readonly held_elsewhere: { identifier: string; ids: number[] }[];
  /** Why the update is refused and how to proceed; undefined when it goes through. */
  readonly refusal: string | undefined;
  /**
   * Lower-case dropped names the update goes through on only because other
   * records hold them; the write rechecks them with namesStillHeldCondition.
   * Empty when the update is refused or allow_drop is set.
   */
  readonly held_names: string[];
};

function replacementRefusal(
  input: { readonly id: number; readonly allowDropHint: string },
  facts: {
    readonly orphaned: readonly string[];
    readonly held: ReplacementAssessment["held_elsewhere"];
    readonly differentFact: boolean;
    readonly overlap: number;
  },
): string {
  const reasons: string[] = [];
  if (facts.orphaned.length > 0) {
    reasons.push(
      `it drops ${facts.orphaned.map((name) => `\`${name}\``).join(", ")}, which no other active record mentions`,
    );
  }
  if (facts.differentFact) {
    reasons.push(
      `the new content shares ${facts.overlap} of its terms with the stored content (a rewrite of the same fact shares at least ${REPLACEMENT_MIN_OVERLAP})`,
    );
  }
  const held =
    facts.held.length > 0
      ? ` Also dropped, but still held elsewhere: ${facts.held.map((entry) => `\`${entry.identifier}\` (${entry.ids.map((id) => `#${id}`).join(", ")})`).join(", ")}.`
      : "";
  return `Update of memory ${input.id} refused: ${reasons.join(", and ")}.${held} Nothing was written. If the stored details still hold, carry them over. If this is a different fact, add it as a new record and deprecate ${input.id} when it is obsolete. If the dropped details are obsolete, repeat the write with ${input.allowDropHint}.`;
}

/** A pinned edit naming one identifier on each side acknowledges only that rename. */
function renamedIdentifier(
  edit: { old_str: string; new_str: string } | undefined,
) {
  if (!edit || /[\s,|]/.test(edit.old_str + edit.new_str)) {
    return undefined;
  }
  const [before] = namesOf(edit.old_str);
  const [after] = namesOf(edit.new_str);
  return before && after && before !== after ? before : undefined;
}

/**
 * Whether new content may replace the stored content of a durable record. It
 * is refused when it drops a name no other active record carries, or when it
 * shares almost nothing with what it replaces. Status records are snapshots
 * and are always replaced.
 */
export function assessReplacement(input: {
  readonly id: number;
  readonly previous: string;
  readonly next: string;
  readonly memoryType: MemoryType;
  readonly holders: NameHolders;
  readonly replace?: { old_str: string; new_str: string } | undefined;
  readonly allowDrop: boolean;
  /** How the caller overrides the refusal, such as `--allow-drop`. */
  readonly allowDropHint: string;
}): ReplacementAssessment {
  const overlap = compareMemoryFact(input.previous, input.next).similarity;
  const guarded =
    input.previous !== input.next && reviewsDependents(input.memoryType);
  const differentFact =
    overlap < REPLACEMENT_MIN_OVERLAP &&
    factTerms(input.previous).size >= REPLACEMENT_MIN_STORED_TERMS;
  const dropped = guarded ? droppedNames(input.previous, input.next) : [];
  const orphaned = dropped
    .filter((name) => !input.holders.has(name))
    .map((name) => storedSpelling(input.previous, name));
  const held = dropped
    .filter((name) => input.holders.has(name))
    .map((name) => ({
      identifier: storedSpelling(input.previous, name),
      ids: (input.holders.get(name) ?? []).slice(0, HOLDER_IDS_SHOWN),
    }));
  const renamed = renamedIdentifier(input.replace);
  const unacknowledged = orphaned.filter(
    (name) => name.toLowerCase() !== renamed,
  );
  const refuse =
    guarded && !input.allowDrop && (unacknowledged.length > 0 || differentFact);
  return {
    action: refuse ? "refuse" : "update",
    text_overlap: overlap,
    orphaned_identifiers: orphaned,
    held_elsewhere: held,
    refusal: refuse
      ? replacementRefusal(input, {
          orphaned: unacknowledged,
          held,
          differentFact,
          overlap,
        })
      : undefined,
    held_names:
      refuse || input.allowDrop
        ? []
        : dropped.filter((name) => input.holders.has(name)),
  };
}

export type DuplicateMatch = {
  readonly id: number;
  readonly text_overlap: number;
};

/**
 * The active record that already states nearly the same thing as a new one,
 * by the doctor's near-duplicate measure, or undefined.
 */
export function nearDuplicate(
  text: string,
  neighbours: ReadonlyArray<{ readonly id: number; readonly text: string }>,
): DuplicateMatch | undefined {
  const terms = factTerms(text);
  let best: DuplicateMatch | undefined;
  for (const neighbour of neighbours) {
    const overlap = jaccardSimilarity(terms, factTerms(neighbour.text));
    if (
      overlap >= NEAR_DUPLICATE_THRESHOLD &&
      (best === undefined || overlap > best.text_overlap)
    ) {
      best = { id: neighbour.id, text_overlap: overlap };
    }
  }
  return best;
}

/** How a caller names the two ways past a refused add, such as CLI flags. */
export type AddIntentHints = {
  readonly updateId: (id: number) => string;
  readonly createNew: string;
};

export function duplicateRefusal(
  duplicate: DuplicateMatch,
  hints: AddIntentHints,
): string {
  return `Memory #${duplicate.id} already states nearly the same thing (text_overlap ${duplicate.text_overlap}, at or above ${NEAR_DUPLICATE_THRESHOLD}). Nothing was written. To change that record, repeat the add with ${hints.updateId(duplicate.id)}. If this is a different fact, repeat it with ${hints.createNew}.`;
}

export type UpsertCandidate = {
  readonly id: number;
  readonly rank_score: number;
  readonly text_overlap: number;
  readonly memory_type: string;
  readonly content_head: string;
  readonly shared_identifiers: readonly string[];
};

/** Status snapshots can change every word while still tracking the same work. */
export function unrelatedUpsertCandidates(
  candidates: readonly UpsertCandidate[],
  requestedType: string | undefined,
): boolean {
  return (
    requestedType !== undefined &&
    requestedType !== "status" &&
    candidates.every(
      (candidate) =>
        candidate.text_overlap < REPLACEMENT_MIN_OVERLAP &&
        candidate.shared_identifiers.length === 0,
    )
  );
}

/** Names the stored content and the new content both mention. */
export function sharedIdentifiers(stored: string, next: string): string[] {
  const nextLower = next.toLowerCase();
  return extractQueryIdentifiers(stored)
    .filter((identifier) => nextLower.includes(identifier))
    .slice(0, 6);
}

function candidateLine(candidate: UpsertCandidate): string {
  const shared =
    candidate.shared_identifiers.length > 0
      ? `, shares ${candidate.shared_identifiers.join(", ")}`
      : "";
  return `#${candidate.id} ${candidate.memory_type} ${JSON.stringify(candidate.content_head)} (rank_score ${candidate.rank_score}, text_overlap ${candidate.text_overlap}${shared})`;
}

/** Why a weak upsert match is refused: the bar, the candidates, and both ways forward. */
export function upsertRefusal(
  candidates: readonly UpsertCandidate[],
  minScore: number,
  hints: AddIntentHints,
): string {
  const best = candidates[0];
  if (best === undefined) {
    return "No candidate matched the upsert query.";
  }
  return `No record matches the upsert query strongly enough to update: the best candidate #${best.id} has rank_score ${best.rank_score} (needs ${minScore}) and text_overlap ${best.text_overlap} (needs ${UPSERT_MIN_SIMILARITY}). Candidates: ${candidates.map(candidateLine).join("; ")}. Nothing was written. If one of them states the same fact, repeat the add with ${hints.updateId(best.id)} (or that candidate's id). If this is a different fact, repeat it with ${hints.createNew}.`;
}
