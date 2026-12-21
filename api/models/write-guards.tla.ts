/**
 * Model of the write guards that read other memories before a write, with two
 * requests racing. The API (src/product-writes.ts) and the CLI
 * (cli/src/cli/commands/memory-write.ts, and import --review in
 * maintenance.ts) follow the same steps. Each SQL statement is atomic; a
 * request can be overtaken between statements. Keep the actions in step with
 * those files.
 *
 * - add: read the newest memory id (NEWEST_MEMORY_ID_SQL), read the neighbours
 *   and refuse a near-duplicate (nearDuplicate), then INSERT only while no
 *   active memory joined the repository after that id
 *   (noMemoryAddedSinceCondition).
 * - update: read the row, refuse content that drops a name no other active
 *   memory holds (assessReplacement), then UPDATE only while update_count is
 *   the one read and every name it relied on is still held
 *   (namesStillHeldCondition).
 *
 * Bounds: two clients adding the same fact, and two memories that both hold
 * the name x, each updated once to drop it. Text is abstract: a near-duplicate
 * is the same fact, and a held name is a boolean per memory.
 *
 * Left out: create_new and allow_drop (both bypass the guards on purpose),
 * and deprecate, which retires a holder knowingly.
 */

type Client = "c1" | "c2";
type Memory = "a" | "b";
type Step = "idle" | "seen" | "checked" | "refused" | "done";

// add: how many active memories state the fact, the newest id, and each request
let factCopies = 0;
let newestId = 0;
let seenId: Record<Client, number> = { c1: 0, c2: 0 };
let add: Record<Client, Step> = { c1: "idle", c2: "idle" };

// update: which memories still hold x, their update_count, and each request
let holdsX: Record<Memory, boolean> = { a: true, b: true };
let updateCount: Record<Memory, number> = { a: 0, b: 0 };
let seenUpdateCount: Record<Memory, number> = { a: 0, b: 0 };
let update: Record<Memory, Step> = { a: "idle", b: "idle" };

/** newestMemoryId, read before the neighbours. */
export const addReadNewest = (client: Client) => {
  if (add[client] !== "idle") {
    return;
  }
  seenId = { ...seenId, [client]: newestId };
  add = { ...add, [client]: "seen" };
};

/** fetchNeighbours and nearDuplicate: refuse when an active memory states the fact. */
export const addCheck = (client: Client) => {
  if (add[client] !== "seen") {
    return;
  }
  add = { ...add, [client]: factCopies > 0 ? "refused" : "checked" };
};

/** INSERT ... WHERE NOT EXISTS (an active memory of the repository with id > seenId). */
export const addInsert = (client: Client) => {
  if (add[client] !== "checked") {
    return;
  }
  if (newestId > seenId[client]) {
    add = { ...add, [client]: "refused" };
    return;
  }
  factCopies += 1;
  newestId += 1;
  add = { ...add, [client]: "done" };
};

/** Read the row and assessReplacement: dropping x needs another active holder. */
export const updateCheck = (memory: Memory) => {
  if (update[memory] !== "idle") {
    return;
  }
  const other: Memory = memory === "a" ? "b" : "a";
  if (!holdsX[other]) {
    update = { ...update, [memory]: "refused" };
    return;
  }
  seenUpdateCount = { ...seenUpdateCount, [memory]: updateCount[memory] };
  update = { ...update, [memory]: "checked" };
};

/** UPDATE ... WHERE update_count = ? AND namesStillHeldCondition, in one statement. */
export const updateWrite = (memory: Memory) => {
  if (update[memory] !== "checked") {
    return;
  }
  const other: Memory = memory === "a" ? "b" : "a";
  if (updateCount[memory] !== seenUpdateCount[memory] || !holdsX[other]) {
    update = { ...update, [memory]: "refused" };
    return;
  }
  holdsX = { ...holdsX, [memory]: false };
  updateCount = { ...updateCount, [memory]: updateCount[memory] + 1 };
  update = { ...update, [memory]: "done" };
};

/** add without create_new never leaves two active memories stating one fact. */
export const noNearDuplicates = () => factCopies <= 1;

/** update without allow_drop never removes the last active holder of a name. */
export const droppedNameStaysHeld = () => holdsX.a || holdsX.b;

/** A race refuses one of the two writes; it never refuses both. */
export const oneAddLands = () =>
  add.c1 !== "refused" || add.c2 !== "refused" || factCopies > 0;
