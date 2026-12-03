import { Schema } from "effect";

import { normalizeTagMapPath } from "./path-tags";

/**
 * References name where a memory's fact comes from: repository paths
 * (optionally with a `#L10-L20` range), `commit:<sha>`, thread URLs,
 * `memory:<id>` or any URL. They are short pointers, never embedded.
 */
export const REFS_MAX = 16;
export const REF_MAX_CHARS = 300;

const REFS_LIMIT_MESSAGE = `A memory holds at most ${REFS_MAX} nonblank refs of at most ${REF_MAX_CHARS} characters.`;

/** Trimmed, nonblank and deduplicated, in first-seen order. */
export function normalizeRefs(refs: readonly string[]): string[] {
  return [
    ...new Set(
      refs.flatMap((ref) => {
        const trimmed = ref.trim();
        return trimmed === "" ? [] : [trimmed];
      }),
    ),
  ];
}

/** Why `refs` cannot be stored, or undefined when it can. */
export function refsError(refs: readonly string[]): string | undefined {
  return refs.length > REFS_MAX ||
    refs.some((ref) => ref.trim() === "" || ref.length > REF_MAX_CHARS)
    ? REFS_LIMIT_MESSAGE
    : undefined;
}

export const RefsSchema = Schema.Array(Schema.String).check(
  Schema.makeFilter(
    (refs: readonly string[]) => refsError(refs) === undefined,
    {
      expected: REFS_LIMIT_MESSAGE,
    },
  ),
);

/**
 * The refs an add writes: the given refs, or on an update the stored ones when
 * none are given, followed by the paths the memory is about. undefined when
 * the add names neither, so an update keeps the stored refs.
 */
export function refsForAdd(
  write: { readonly refs?: readonly string[]; readonly paths?: string },
  stored: readonly string[] = [],
): string[] | undefined {
  const paths = (write.paths ?? "").split(",").flatMap((path) => {
    const normalized = normalizeTagMapPath(path);
    return normalized === "" ? [] : [normalized];
  });
  if (write.refs === undefined && paths.length === 0) {
    return undefined;
  }
  return normalizeRefs([...(write.refs ?? stored), ...paths]);
}

export type RefsEdit = {
  readonly refs: string[];
  /** Why the edit cannot be applied; the refs are then unchanged. */
  readonly error: string | undefined;
};

/**
 * The stored refs after appending new ones and removing others by their exact
 * text. Removing a ref that is not stored is an error, as for validation gaps.
 */
export function editRefs(
  current: readonly string[],
  edits: {
    readonly add?: readonly string[];
    readonly remove?: readonly string[];
  },
): RefsEdit {
  const remove = normalizeRefs(edits.remove ?? []);
  const missing = remove.filter((ref) => !current.includes(ref));
  if (missing.length > 0) {
    return {
      refs: [...current],
      error: `No stored ref reads ${missing.map((ref) => JSON.stringify(ref)).join(", ")}. Stored refs: ${JSON.stringify(current)}.`,
    };
  }
  const refs = normalizeRefs([
    ...current.filter((ref) => !remove.includes(ref)),
    ...(edits.add ?? []),
  ]);
  const error = refsError(refs);
  return { refs: error === undefined ? refs : [...current], error };
}
