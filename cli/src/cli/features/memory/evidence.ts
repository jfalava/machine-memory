import {
  EVIDENCE_KINDS,
  VALIDATION_GAP_MAX_CHARS,
  VALIDATION_GAPS_MAX,
  evidenceWriteError,
} from "@machine-memory/contract";
import type { Certainty, EvidenceKind } from "@machine-memory/contract";

import { getFlagValue, usageError } from "../../../cli-utils";
import type { CommandFlags } from "../../../cli-utils";
import { jsonStringArray, parseJson, storedStringArray } from "../../../json";
import type { JsonValue } from "../../../json";

const CLEAR_VALUES = new Set(["", "[]", "none"]);

function isEvidenceKind(value: string): value is EvidenceKind {
  return EVIDENCE_KINDS.some((kind) => kind === value);
}

/** Rows from a pre-migration remote schema have no column: [] means unspecified. */
export function parseStoredEvidence(
  value: JsonValue | undefined,
): EvidenceKind[] {
  return [...new Set(storedStringArray(value).filter(isEvidenceKind))];
}

export function parseStoredValidationGaps(
  value: JsonValue | undefined,
): string[] {
  return storedStringArray(value).filter((gap) => gap.trim().length > 0);
}

function flagJsonArray(raw: string, flag: string): string[] {
  try {
    const parsed = jsonStringArray(parseJson(raw));
    if (parsed !== undefined) {
      return [...parsed];
    }
  } catch {
    // Malformed JSON gets the same usage error as a non-array value.
  }
  return usageError(`Invalid ${flag} value: expected a JSON string array.`);
}

/** `--evidence a,b` or a JSON array; `none` or `[]` clears it on update. */
export function parseEvidenceFlag(
  flags: CommandFlags,
): EvidenceKind[] | undefined {
  const raw = getFlagValue(flags, "--evidence");
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (CLEAR_VALUES.has(trimmed)) {
    return [];
  }
  const values = (
    trimmed.startsWith("[")
      ? flagJsonArray(trimmed, "--evidence")
      : trimmed.split(",")
  ).map((value) => value.trim());
  const invalid = values.filter((value) => !isEvidenceKind(value));
  if (invalid.length > 0) {
    usageError(
      `Invalid --evidence value ${invalid.map((value) => `'${value}'`).join(", ")}. Use a comma-separated list of: ${EVIDENCE_KINDS.join(", ")}.`,
    );
  }
  return [...new Set(values.filter(isEvidenceKind))];
}

/** One plain-text gap or a JSON array of gaps; undefined when the flag is absent. */
export function parseGapListFlag(
  flags: CommandFlags,
  flag: string,
): string[] | undefined {
  const raw = getFlagValue(flags, flag);
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  const gaps = (
    trimmed.startsWith("[") ? flagJsonArray(trimmed, flag) : [trimmed]
  ).map((gap) => gap.trim());
  if (
    gaps.length > VALIDATION_GAPS_MAX ||
    gaps.some((gap) => gap === "" || gap.length > VALIDATION_GAP_MAX_CHARS)
  ) {
    usageError(
      `Invalid ${flag}: give at most ${VALIDATION_GAPS_MAX} nonblank gaps of at most ${VALIDATION_GAP_MAX_CHARS} characters.`,
    );
  }
  return gaps;
}

/** `--validation-gaps <text|json_array>`; `none` or `[]` clears them on update. */
export function parseValidationGapsFlag(
  flags: CommandFlags,
): string[] | undefined {
  const raw = getFlagValue(flags, "--validation-gaps");
  return raw !== undefined && CLEAR_VALUES.has(raw.trim())
    ? []
    : parseGapListFlag(flags, "--validation-gaps");
}

/** Rejects a write that asserts `verified` without naming any evidence. */
export function assertEvidenceWrite(
  patch: {
    certainty?: Certainty;
    evidence?: EvidenceKind[];
    content?: string;
    expected_update_count?: number;
  },
  existing?: { certainty: Certainty; evidence: EvidenceKind[] },
): void {
  const error = evidenceWriteError(patch, existing);
  if (error !== undefined) {
    usageError(
      error.replace("expected_update_count", "--expected-update-count"),
    );
  }
}
