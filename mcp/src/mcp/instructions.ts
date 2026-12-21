/**
 * The workflow and writing conventions, sent once on initialize so every MCP
 * client gets them. Per-tool contracts live in the tool descriptions, and
 * result fields in the output schemas.
 */
export function serverInstructions(authenticatedLogin?: string): string {
  const owner = authenticatedLogin
    ? ` You are signed in as the GitHub user ${authenticatedLogin}, so ${authenticatedLogin}/<name> is a likely slug.`
    : "";
  return `machine-memory keeps durable project knowledge, one namespace per repository.

Every tool except list_repositories and memory_size takes repository: the exact slug in the checkout's .agents/machine-memory.json, or without that file the origin remote's path, such as owner/name.${owner} A wrong slug reads as empty and writes to a new repository, so check it with list_repositories before the first write.

Reading
- Before changing code, scan once: memory_suggest with the files you will touch, or memory_query with the topic when no files are known. Judge results by match_strength; "nothing relevant" is a valid outcome.
- memory_get reads records by id. memory_list pages through records by filter, without ranking.
- When the user contradicts a stored record, follow the user and update the record.

Writing
- One fact per record, starting with the path, command or identifier it is about. Store decisions, conventions, constraints, preferences, references and gotchas: how the system works and why, not what you did.
- Set memory_type; it defaults to convention. Tag each record with an area: tag (the part of the system), a topic: tag (its subject) and kind:<memory_type>, such as area:api,topic:auth,kind:gotcha. Reuse the tags memory_stats lists; paths adds the repository's tag-map tags.
- Work state (in progress, blocked, fixed, deployed, "currently", "for now") is memory_type status with expires_after_days: one status record per topic, updated rather than added again.
- Changed text needs fresh evidence and certainty to stay verified. For a phrase edit or verification without full content, pass id and expected_update_count from memory_get. Reading code establishes only observed_implementation. Put what is still unconfirmed in validation_gaps.
- Before adding, look for a record on the same topic. Same fact: memory_update it and carry over the details that still hold, because content replaces the whole text. Changed fact: add the new record, then memory_deprecate the old one with superseded_by. Pass create_new only after reading the records memory_add names and confirming yours is a different fact.
- When a write returns dropped or review_candidates, restore what was dropped by mistake and fix the candidates that rely on what changed.
- When delegating, the parent writes memory; child agents return findings with their evidence.
- Before the final response, add, update or deprecate records for what the task established.

Maintenance
- memory_doctor audits a repository and memory_gc lists expired status records; neither changes anything. Review each finding, then update or deprecate.
- Prefer memory_deprecate to memory_delete and memory_delete_many, which are permanent and erase history.`;
}
