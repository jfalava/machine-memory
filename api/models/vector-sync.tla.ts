/**
 * Model of the semantic index sync: one memory, its memory_vector_sync row, the
 * Vectorize index, and the VectorCoordinator Durable Object whose alarm runs
 * drainVectorSync. Each action is one step between awaits in
 * src/vector-coordinator.ts and src/vector-sync.ts; keep them in step when
 * either file changes.
 *
 * Bounds: one memory, two writes after the insert, one transient AI or
 * Vectorize failure. Time is abstract: `tick` moves every timer past due.
 *
 * Left out: several memories in one batch, parked (unembeddable) rows, the
 * hourly cron and lost wake calls (wakes are always delivered), reindex, and
 * Vectorize applying mutations late (each index write lands at once).
 */

import { TLA } from "tla";

type Status = "active" | "inactive" | "deleted";
/** When memory_vector_sync.next_attempt_at falls: now, after a backoff, an hour after delivery, or never. */
type Wait = "none" | "backoff" | "repair" | "never";
/** Where the coordinator's alarm stands: unset, within one drain interval, or further out. */
type Alarm = "unset" | "near" | "far";
type Phase =
  | "idle"
  | "select"
  | "read"
  | "check"
  | "index"
  | "mark"
  | "fail"
  | "nextDue"
  | "end";

const MAX_WRITES = 2;
const MAX_FAILURES = 1;

// memories row
let status: Status = "active";
let revision = 0;
// memory_vector_sync row, as the insert trigger leaves it
let generation = 1;
let delivered = 0;
let wait: Wait = "none";
/** last_delivered_at is at least REPAIR_INTERVAL_MS old. */
let repairDue = false;
// Vectorize: the revision whose vector the index holds, or -1 for none
let indexed = -1;
// VectorCoordinator
let alarm: Alarm = "unset";
let wokenDuringDrain = false;
/**
 * wake() calls that have not reached the coordinator yet. A request sends its
 * wake in the background (waitUntil in src/worker.ts), so the response, other
 * writes and a drain can all come first.
 */
let wakesInFlight = 1;
// The running alarm handler
let phase: Phase = "idle";
let jobGeneration = 0;
let jobDelivered = 0;
/** The vector currentVector read: a revision, or -1 to delete. */
let jobVector = -1;
/** What drainVectorSync returned: near is now + DRAIN_INTERVAL_MS. */
let next: Alarm = "unset";
// Bounds
let writes = 0;
let failures = 0;

const expectedIndex = () => (status === "active" ? revision : -1);

/** The drain's SELECT: due now, and either undelivered or an hour past delivery. */
const selectable = () =>
  wait === "none" && (generation > delivered || repairDue);

/** A request writes the memory; the trigger bumps the generation and makes the row due now. */
export const write = (change: "edit" | "retire" | "delete") => {
  if (writes >= MAX_WRITES || status === "deleted") {
    return;
  }
  writes += 1;
  if (change === "edit") {
    status = "active";
    revision += 1;
  } else if (change === "retire") {
    status = "inactive";
  } else {
    status = "deleted";
  }
  generation += 1;
  wait = "none";
  wakesInFlight += 1;
};

/**
 * VectorCoordinator.wake: wakeAlarmAt moves an unset or distant alarm to now + WAKE_DELAY_MS.
 */
export const wake = () => {
  if (wakesInFlight === 0) {
    return;
  }
  wakesInFlight -= 1;
  wokenDuringDrain = true;
  if (alarm === "unset" || alarm === "far") {
    alarm = "near";
  }
};
TLA.fair(wake);

/**
 * Time passes: every next_attempt_at and last_delivered_at + REPAIR_INTERVAL_MS falls due.
 */
export const tick = () => {
  if (wait !== "backoff" && wait !== "repair") {
    return;
  }
  if (wait === "repair") {
    repairDue = true;
  }
  wait = "none";
};
TLA.fair(tick);

/**
 * The alarm fires. Before any I/O the handler sets the fallback alarm and clears the flag.
 */
export const fire = () => {
  if (phase !== "idle" || alarm === "unset") {
    return;
  }
  alarm = "near";
  wokenDuringDrain = false;
  phase = "select";
};
TLA.fair(fire);

export const select = () => {
  if (phase !== "select") {
    return;
  }
  if (!selectable()) {
    phase = "nextDue";
    return;
  }
  jobGeneration = generation;
  jobDelivered = delivered;
  phase = "read";
};
TLA.fair(select);

/**
 * currentVector reads the row: no vector for a deleted or inactive memory, else it embeds.
 */
export const readVector = (aiFails: boolean) => {
  if (phase !== "read") {
    return;
  }
  const vector = status === "active" ? revision : -1;
  if (aiFails) {
    if (vector === -1 || failures >= MAX_FAILURES) {
      return;
    }
    failures += 1;
    phase = "fail";
    return;
  }
  jobVector = vector;
  phase = "check";
};
TLA.fair(readVector);

export const checkGeneration = () => {
  if (phase !== "check") {
    return;
  }
  if (generation !== jobGeneration) {
    next = "near";
    phase = "end";
    return;
  }
  phase = "index";
};
TLA.fair(checkGeneration);

/**
 * index.upsert or index.deleteByIds.
 */
export const writeIndex = (vectorizeFails: boolean) => {
  if (phase !== "index") {
    return;
  }
  if (vectorizeFails) {
    if (failures >= MAX_FAILURES) {
      return;
    }
    failures += 1;
    phase = "fail";
    return;
  }
  indexed = jobVector;
  phase = "mark";
};
TLA.fair(writeIndex);

/**
 * UPDATE ... SET delivered_generation WHERE generation = job.generation.
 */
export const markDelivered = () => {
  if (phase !== "mark") {
    return;
  }
  if (generation === jobGeneration) {
    delivered = jobGeneration;
    repairDue = false;
    wait = jobDelivered === jobGeneration ? "never" : "repair";
  }
  next = "near";
  phase = "end";
};
TLA.fair(markDelivered);

/**
 * recordFailure: UPDATE ... next_attempt_at = backoff WHERE generation = job.generation.
 */
export const recordFailure = () => {
  if (phase !== "fail") {
    return;
  }
  if (generation === jobGeneration) {
    wait = "backoff";
  }
  next = "near";
  phase = "end";
};
TLA.fair(recordFailure);

/**
 * nextDueAt after a drain that found nothing due: undefined when nothing is queued.
 */
export const nextDue = () => {
  if (phase !== "nextDue") {
    return;
  }
  if (wait === "never") {
    next = "unset";
  } else if (selectable()) {
    next = "near";
  } else {
    next = "far";
  }
  phase = "end";
};
TLA.fair(nextDue);

/**
 * The handler's tail: a wake during the drain keeps the fallback alarm.
 */
export const finish = () => {
  if (phase !== "end") {
    return;
  }
  phase = "idle";
  if (wokenDuringDrain) {
    return;
  }
  if (next === "unset") {
    alarm = "unset";
  } else if (next === "far") {
    alarm = "far";
  }
};
TLA.fair(finish);

/** The row never claims a generation it has not reached. */
export const deliveredNotAhead = () => delivered <= generation;

/** A row marked delivered at its current generation has the index matching the memory. */
export const deliveredMeansIndexed = () =>
  delivered !== generation || indexed === expectedIndex();

/** Queued work always has a way to run: an alarm, a running drain, or a wake on its way. */
export const queuedWorkIsScheduled = () =>
  (wait === "never" && generation === delivered) ||
  alarm !== "unset" ||
  phase !== "idle" ||
  wakesInFlight > 0;

/** Once writes and failures stop, the index ends up matching the memory and stays that way. */
export const indexConverges = TLA.eventually(
  TLA.always(() => delivered === generation && indexed === expectedIndex()),
);
